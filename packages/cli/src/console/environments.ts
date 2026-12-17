import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkHealth, compareDeployedSha, readDeployedSha } from "@qajitsu/adapter-env-remote";
import {
  EnvProfileSchema,
  listProjects,
  projectPaths,
  qajitsuHome,
  resolveEnvironment,
  type ProjectConfig,
  RunRecordSchema,
  TicketKeySchema,
  readRunIndex,
} from "@qajitsu/core";
import { parse } from "yaml";
import type { z } from "zod";
import { loadProject } from "../project.js";
import { readSettings } from "./settings.js";

const PROFILE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** One environment profile as the console shows it (REQ-WEB-06/AC1). Never a secret's value. */
export interface ConsoleEnvironment {
  readonly name: string;
  /** `.qa/envs/<name>.yaml` as written. */
  readonly text: string;
  /** `built locally` for the profile `build` uses (`--build`), `provided` for the others. */
  readonly mode: "built locally" | "provided";
  readonly isDefault: boolean;
  readonly baseUrl?: string;
  readonly production: boolean;
  /** Whether runs may reach it (allowlist, production ban), or why not. */
  readonly reachable: { readonly ok: true } | { readonly ok: false; readonly reason: string };
  readonly accounts: readonly string[];
  readonly login?: string;
  /** The profile's problems with the schema, when it does not load. */
  readonly problem?: string;
}

/** A project's environments and its setup/teardown hooks. */
export interface ConsoleEnvironments {
  readonly qaDir: string;
  readonly environments: readonly ConsoleEnvironment[];
  readonly hooks: { readonly setup?: string; readonly teardown?: string };
}

/** The project's loaded configuration and `.qa/` folder, or undefined for an unknown project. */
export async function projectOf(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  slug: string,
): Promise<{ readonly config: ProjectConfig; readonly qaDir: string } | undefined> {
  const home = qajitsuHome(env, userHome);
  const record = (await listProjects(home)).find((p) => p.slug === slug);
  if (record === undefined) return undefined;
  const project = await loadProject(dirname(record.qa_dir), {
    slug: record.slug,
    record,
    paths: projectPaths(home, record.slug),
    via: "console",
  });
  return { config: project.config, qaDir: project.qaDir };
}

/** How a profile logs in, in a few words. */
const loginText = (login: NonNullable<z.infer<typeof EnvProfileSchema>["login"]>): string =>
  "browser" in login
    ? `browser from ${login.browser.start}`
    : "script" in login
      ? `script ${login.script}`
      : `${login.method} ${login.path}`;

/** The path of a profile's file, or undefined for a name that is not a profile name. */
export const profileFile = (qaDir: string, name: string): string | undefined =>
  PROFILE.test(name) ? join(qaDir, "envs", `${name}.yaml`) : undefined;

/**
 * The project's environment profiles (REQ-WEB-06/AC1): mode, address, whether runs may reach it, test account aliases,
 * login and the project's setup/teardown hooks. Reads files only; calls nothing.
 *
 * @param env - The console's environment.
 * @param userHome - The user's home.
 * @param slug - The project.
 * @returns undefined for an unknown project or one whose configuration does not load
 */
export async function projectEnvironments(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  slug: string,
): Promise<ConsoleEnvironments | undefined> {
  const project = await projectOf(env, userHome, slug).catch(() => undefined);
  if (project === undefined) return undefined;
  const { config, qaDir } = project;
  const files = (await readdir(join(qaDir, "envs")).catch(() => [] as string[]))
    .filter((f) => f.endsWith(".yaml") && PROFILE.test(f.slice(0, -5)))
    .sort();
  const environments: ConsoleEnvironment[] = [];
  for (const f of files) {
    const name = f.slice(0, -5);
    const read = await readSettings(join(qaDir, "envs", f));
    if (read === undefined) continue;
    const base = {
      name,
      text: read.text,
      mode: config.build?.profile === name ? ("built locally" as const) : ("provided" as const),
      isDefault: config.environments.default === name,
    };
    let raw: unknown;
    try {
      raw = parse(read.text) as unknown;
    } catch {
      raw = undefined;
    }
    const profile = EnvProfileSchema.safeParse(raw);
    if (!profile.success) {
      environments.push({
        ...base,
        production: false,
        reachable: { ok: false, reason: "the profile does not load" },
        accounts: [],
        problem: profile.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      });
      continue;
    }
    const reachable = await resolveEnvironment({ config, qaDir, env: name }).then(
      () => ({ ok: true }) as const,
      (error: unknown) =>
        ({ ok: false, reason: error instanceof Error ? error.message : String(error) }) as const,
    );
    environments.push({
      ...base,
      baseUrl: profile.data.base_url,
      production: profile.data.production,
      reachable,
      accounts: Object.keys(profile.data.accounts),
      ...(profile.data.login ? { login: loginText(profile.data.login) } : {}),
    });
  }
  return {
    qaDir,
    environments,
    hooks: {
      ...(config.hooks.setup ? { setup: config.hooks.setup } : {}),
      ...(config.hooks.teardown ? { teardown: config.hooks.teardown } : {}),
    },
  };
}

/** The result of "Check now": health and the deployed version, with the time of the check. */
export interface EnvironmentCheck {
  readonly ok: boolean;
  readonly detail: string;
  readonly version?: string;
  readonly at: string;
}

/**
 * Checks an environment now (REQ-WEB-06/AC2): resolved as a run resolves it, so the allowlist and the production ban
 * apply (invariant 10), then its health path and, when it has one, its version path. Nothing else is called.
 *
 * @param input - The console's environment and home, the project, the profile, the fetch to use and the clock.
 */
export async function checkEnvironment(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly userHome: string;
  readonly slug: string;
  readonly name: string;
  readonly fetch: typeof globalThis.fetch;
  readonly now: () => Date;
}): Promise<EnvironmentCheck | undefined> {
  const project = await projectOf(input.env, input.userHome, input.slug).catch(() => undefined);
  if (project === undefined || !PROFILE.test(input.name)) return undefined;
  const at = input.now().toISOString();
  let resolved;
  try {
    resolved = await resolveEnvironment({ config: project.config, qaDir: project.qaDir, env: input.name });
  } catch (error) {
    return {
      ok: false,
      detail: `not checked: ${error instanceof Error ? error.message : String(error)}`,
      at,
    };
  }
  const health = await checkHealth(resolved, input.fetch);
  const version = health.ok ? await readDeployedSha(resolved, input.fetch).catch(() => undefined) : undefined;
  return { ...health, ...(version === undefined ? {} : { version }), at };
}

/** The change a ticket's latest run analysed (REQ-WEB-06/AC2): its run and the SHAs of its repositories. */
export interface TicketChange {
  readonly ticket: string;
  readonly runId: string;
  readonly shas: readonly string[];
}

/**
 * The change of a ticket's latest run, as a run compares it with the deployed version (REQ-ENV-02): the SHAs of its
 * repositories except the tests repository. Undefined when the ticket has no readable run.
 *
 * @param runsRoot - The project's runs folder.
 * @param ticket - The ticket key (checked).
 */
export async function ticketChange(runsRoot: string, ticket: string): Promise<TicketChange | undefined> {
  const key = TicketKeySchema.safeParse(ticket);
  if (!key.success) return undefined;
  const runId = (await readRunIndex(runsRoot, key.data).catch(() => undefined))?.latest;
  if (runId === undefined) return undefined;
  const raw = await readFile(join(runsRoot, key.data, runId, "run.json"), "utf8").catch(() => undefined);
  const record = RunRecordSchema.safeParse(
    raw === undefined
      ? undefined
      : (() => {
          try {
            return JSON.parse(raw) as unknown;
          } catch {
            return undefined;
          }
        })(),
  );
  if (!record.success) return undefined;
  const shas = Object.values(record.data.repos)
    .filter((r) => r.role !== "tests")
    .map((r) => r.sha);
  return { ticket: key.data, runId, shas };
}

/**
 * Whether a deployed version runs a ticket's change (REQ-WEB-06/AC2, REQ-ENV-02): the same comparison a run makes.
 *
 * @param version - The deployed SHA from the version path, if any.
 * @param change - The ticket's change.
 */
export const versionMatch = (
  version: string | undefined,
  change: TicketChange,
): "match" | "mismatch" | "unknown" =>
  change.shas.length === 0 ? "unknown" : compareDeployedSha(version, change.shas);

/** The origin of a URL, or undefined. */
export const originOf = (url: string | undefined): string | undefined => {
  try {
    return url === undefined ? undefined : new URL(url).origin;
  } catch {
    return undefined;
  }
};

/** Every string in a parsed YAML value. */
const strings = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === "string") out.push(value);
  else if (value !== null && typeof value === "object") for (const v of Object.values(value)) strings(v, out);
  return out;
};

const parsed = (text: string): unknown => {
  try {
    return parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/**
 * What stops an edited profile from being saved (REQ-WEB-06/AC1): the schema `qj` uses, a production profile made
 * non-production (that one is changed in the file, never from the console: it would make production reachable), a
 * non-production profile pointed at a production profile's address, and a new value that looks like a secret (credentials are `secret://` references, invariant 8).
 *
 * @param before - The profile as written.
 * @param after - The edited text.
 * @param mask - The project's masker.
 * @param productionOrigins - The origins of the project's production profiles: only a production profile points there.
 * @returns the problems; none when it may be saved after a confirmation
 */
export function profileProblems(
  before: string,
  after: string,
  mask: (text: string) => string,
  productionOrigins: readonly string[] = [],
): string[] {
  const problems: string[] = [];
  let next: unknown;
  try {
    next = parse(after) as unknown;
  } catch (error) {
    return [`not valid YAML (${error instanceof Error ? (error.message.split("\n")[0] ?? "") : ""})`];
  }
  const result = EnvProfileSchema.safeParse(next);
  if (!result.success)
    problems.push(...result.error.issues.map((i) => `${i.path.join(".") || "profile"}: ${i.message}`));
  const old = EnvProfileSchema.safeParse(parsed(before));
  if (old.success && old.data.production && result.success && !result.data.production)
    problems.push("A production profile stays production from the console; change that in the file.");
  if (result.success && !result.data.production) {
    const origin = originOf(result.data.base_url);
    if (origin !== undefined && productionOrigins.includes(origin))
      problems.push(
        `base_url ${origin} is the address of a production profile; only a production profile points there.`,
      );
  }
  const known = new Set(strings(parsed(before)));
  // The whole text too: a password is masked by its key, which a value alone does not carry.
  if (
    mask(after) !== after ||
    strings(next).some((v) => !known.has(v) && (mask(v) !== v || v.includes("***")))
  )
    problems.push("The change holds a value that looks like a secret; write it as a secret:// reference.");
  return problems;
}
