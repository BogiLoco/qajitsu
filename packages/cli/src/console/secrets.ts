import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants as fsConstants, existsSync } from "node:fs";
import { lstat, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { listProjects, qajitsuHome } from "@qajitsu/core";
import { parseDotenv } from "@qajitsu/adapter-secrets-env";
import { parse } from "yaml";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET_REF = /^secret:\/\/([a-z0-9-]+)\/(.+)$/;
/**
 * Variables that change how processes behave: never written from the console, even when a project's configuration
 * names one as a secret (`.env.local` also reaches the stack container through Compose's `env_file`).
 */
const PROTECTED =
  /^(PATH|HOME|SHELL|USER|TMPDIR|NODE_.*|LD_.*|DYLD_.*|QAJITSU_.*|GIT_.*|PLAYWRIGHT_.*|NPM_CONFIG_.*|HTTPS?_PROXY|NO_PROXY|SSL_CERT_.*)$/i;
/** The longest value the console writes into `.env.local`. */
const MAX_VALUE = 8192;

/**
 * Where a secret reference is, as the console can tell without reading any secret manager (REQ-WEB-13/AC4):
 * `environment` and `env-file` resolve (the console's environment wins over `.env.local`, as for the env provider);
 * `missing` does not; `elsewhere` lives in another provider, which only a job resolves; `invalid` is not a reference.
 */
export type SecretState = "environment" | "env-file" | "missing" | "elsewhere" | "invalid";

/** One `secret://` reference of a project, where it is used, and whether it resolves. Never its value. */
export interface ConsoleSecret {
  readonly ref: string;
  readonly provider: string;
  /** Files under `.qa/` and the keys in them that use it, e.g. `envs/local.yaml: accounts.user:standard.password`. */
  readonly uses: readonly string[];
  readonly state: SecretState;
  /** Whether the console may write it: an `env` reference not set in the console's environment. */
  readonly replaceable: boolean;
}

/** Every `secret://` string in a parsed YAML value, with its key path. */
const refsIn = (value: unknown, path: string, out: [string, string][]): void => {
  if (typeof value === "string") {
    if (value.startsWith("secret://")) out.push([value, path]);
  } else if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) refsIn(v, `${path}[${String(i)}]`, out);
  } else if (value !== null && typeof value === "object")
    for (const [k, v] of Object.entries(value)) refsIn(v, path === "" ? k : `${path}.${k}`, out);
};

const yamlFiles = async (dir: string): Promise<string[]> =>
  (await readdir(dir).catch(() => [] as string[])).filter((f) => /\.ya?ml$/.test(f)).sort();

/** The project's folder and `.qa/` folder from its registration, or undefined for an unknown project. */
async function projectDirs(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  slug: string,
): Promise<{ readonly projectDir: string; readonly qaDir: string } | undefined> {
  const record = (await listProjects(qajitsuHome(env, userHome))).find((p) => p.slug === slug);
  return record === undefined ? undefined : { projectDir: dirname(record.qa_dir), qaDir: record.qa_dir };
}

/** The variables of `.env.local`; a file that cannot be read gives none. */
const envFileVars = async (projectDir: string): Promise<Record<string, string>> =>
  parseDotenv(await readFile(join(projectDir, ".env.local"), "utf8").catch(() => ""));

/**
 * The project's `secret://` references (REQ-WEB-13/AC4): read from the YAML files of its `.qa/` folder and
 * `.qa/envs/`, so a configuration that does not load still shows them. Only `env` references are resolved, from the
 * console's environment and `.env.local`; the console never calls a secret manager. No value leaves this function.
 *
 * @param env - The console's environment.
 * @param userHome - The user's home.
 * @param slug - The project.
 * @returns the references sorted, or undefined for an unknown project
 */
export async function projectSecrets(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  slug: string,
): Promise<readonly ConsoleSecret[] | undefined> {
  const dirs = await projectDirs(env, userHome, slug);
  if (dirs === undefined) return undefined;
  const found = new Map<string, string[]>();
  for (const [folder, prefix] of [
    [dirs.qaDir, ""],
    [join(dirs.qaDir, "envs"), "envs/"],
  ] as const)
    for (const file of await yamlFiles(folder)) {
      let parsed: unknown;
      try {
        parsed = parse(await readFile(join(folder, file), "utf8"));
      } catch {
        continue;
      }
      const refs: [string, string][] = [];
      refsIn(parsed, "", refs);
      for (const [ref, at] of refs) found.set(ref, [...(found.get(ref) ?? []), `${prefix}${file}: ${at}`]);
    }
  const fileVars = await envFileVars(dirs.projectDir);
  return [...found.keys()].sort().map((ref) => {
    const match = SECRET_REF.exec(ref);
    const provider = match?.[1] ?? "";
    const name = match?.[2] ?? "";
    const uses = found.get(ref) ?? [];
    if (match === null || (provider === "env" && !NAME.test(name)))
      return { ref, provider, uses, state: "invalid", replaceable: false };
    if (provider !== "env") return { ref, provider, uses, state: "elsewhere", replaceable: false };
    const inEnv = (env[name] ?? "") !== "";
    const state: SecretState = inEnv ? "environment" : (fileVars[name] ?? "") !== "" ? "env-file" : "missing";
    return { ref, provider, uses, state, replaceable: !inEnv && !PROTECTED.test(name) };
  });
}

/**
 * `git check-ignore`: true ignored, false tracked or not ignored, undefined git could not tell. Run without the
 * project's fsmonitor and hooks.
 */
const gitIgnored = (projectDir: string): Promise<boolean | undefined> =>
  new Promise((resolve) => {
    const args = ["-c", "core.fsmonitor=", "-c", "core.hooksPath=/dev/null", "-C", projectDir];
    execFile("git", [...args, "check-ignore", "-q", ".env.local"], { timeout: 5_000 }, (error) => {
      if (error === null) resolve(true);
      else resolve((error as { code?: unknown }).code === 1 ? false : undefined);
    });
  });

/** Whether a folder is inside a git work tree (a `.git` in it or above). */
const inWorkTree = (dir: string): boolean => {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return true;
    if (dirname(d) === d) return false;
  }
};

/** One replacement per project at a time, so two at once never lose one. */
const writing = new Map<string, Promise<unknown>>();

/**
 * The line a value is written as: single quotes, read back as written by the env provider and by Compose's dotenv
 * (values with a `'` are refused, as Compose ends the value there).
 */
const lineOf = (name: string, value: string): string => `${name}='${value}'`;

/** The name of a `.env` line, as the env provider reads it, or undefined for comments and other lines. */
const nameOf = (line: string): string | undefined => {
  const trimmed = line.trim();
  if (trimmed === "" || trimmed.startsWith("#")) return undefined;
  const body = trimmed.startsWith("export ") ? trimmed.slice(7).trimStart() : trimmed;
  const eq = body.indexOf("=");
  return eq <= 0 ? undefined : body.slice(0, eq).trim();
};

/**
 * Replaces the value of an `env` secret of a project in its `.env.local` (REQ-WEB-13/AC4, invariant 8): only a
 * reference the project uses, never one set in the console's environment (that one wins, so the file would change
 * nothing); the file must not be a link and, in a git repository, must be ignored by git. The file is written
 * atomically with mode 0600, its other lines kept as they were. The value is never returned, logged or echoed.
 *
 * @param input - The console's environment and home, the project, the reference and the new value.
 * @returns ok, or why nothing was written
 */
export async function replaceEnvSecret(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly userHome: string;
  readonly slug: string;
  readonly ref: string;
  readonly value: string;
  /** Replaced in tests. */
  readonly gitIgnored?: (projectDir: string) => Promise<boolean | undefined>;
}): Promise<{ readonly ok: true; readonly name: string } | { readonly ok: false; readonly reason: string }> {
  const previous = writing.get(input.slug) ?? Promise.resolve();
  const next = previous.then(
    () => replaceNow(input),
    () => replaceNow(input),
  );
  writing.set(input.slug, next);
  return next;
}

async function replaceNow(
  input: Parameters<typeof replaceEnvSecret>[0],
): Promise<{ readonly ok: true; readonly name: string } | { readonly ok: false; readonly reason: string }> {
  const secrets = await projectSecrets(input.env, input.userHome, input.slug);
  const dirs = await projectDirs(input.env, input.userHome, input.slug);
  if (secrets === undefined || dirs === undefined) return { ok: false, reason: "No such project." };
  const secret = secrets.find((s) => s.ref === input.ref);
  if (secret === undefined) return { ok: false, reason: "The project does not use this reference." };
  if (secret.provider !== "env" || secret.state === "invalid")
    return {
      ok: false,
      reason: `A secret of the ${secret.provider} provider is replaced in that provider, not from the console.`,
    };
  const name = input.ref.slice("secret://env/".length);
  if (PROTECTED.test(name))
    return { ok: false, reason: `${name} changes how programs run; it is not written from the console.` };
  if (!secret.replaceable)
    return {
      ok: false,
      reason: `${name} is set in the console's environment, which wins over .env.local; change it there.`,
    };
  if (input.value === "" || input.value.length > MAX_VALUE || /[\r\n\0']/.test(input.value))
    return {
      ok: false,
      reason: `The value must be one line of 1 to ${String(MAX_VALUE)} characters without a single quote (').`,
    };
  const file = join(dirs.projectDir, ".env.local");
  const info = await lstat(file).catch(() => undefined);
  if (info !== undefined && !info.isFile())
    return { ok: false, reason: ".env.local is not a regular file (a link?); nothing was written." };
  const ignored = await (input.gitIgnored ?? gitIgnored)(dirs.projectDir);
  if (ignored === false || (ignored === undefined && inWorkTree(dirs.projectDir)))
    return {
      ok: false,
      reason:
        ignored === false
          ? "git does not ignore .env.local: add it to .gitignore first; nothing was written."
          : "git could not tell whether it ignores .env.local; nothing was written.",
    };
  // Read without following a link that took the file's place since it was checked.
  let before = "";
  if (info !== undefined) {
    const handle = await open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW).catch(() => undefined);
    if (handle === undefined || !(await handle.stat()).isFile()) {
      await handle?.close();
      return { ok: false, reason: ".env.local is not a regular file (a link?); nothing was written." };
    }
    try {
      before = await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  }
  const lines = before === "" ? [] : before.replace(/\r?\n$/, "").split(/\r?\n/);
  const at = lines.findIndex((l) => nameOf(l) === name);
  const kept = lines.filter((l) => nameOf(l) !== name);
  if (at === -1) kept.push(lineOf(name, input.value));
  else kept.splice(lines.slice(0, at).filter((l) => nameOf(l) !== name).length, 0, lineOf(name, input.value));
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, `${kept.join("\n")}\n`, { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  } catch {
    await rm(temp, { force: true });
    return { ok: false, reason: ".env.local could not be written; nothing was changed." };
  }
  return { ok: true, name };
}
