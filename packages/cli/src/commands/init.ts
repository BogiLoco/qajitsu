import { execFile } from "node:child_process";
import { access, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ConfigError, QajitsuError, parseProjectConfig } from "@qajitsu/core";
import { parse, stringify } from "yaml";
import type { CommandIO } from "./fetch.js";

/** What `init` found in the repository (REQ-GEN-03/AC3). */
export interface DetectedProject {
  readonly name: string;
  readonly codeHost:
    | { readonly type: "github" | "gitlab"; readonly baseUrl?: string; readonly path: string }
    | { readonly type: "local"; readonly root: string; readonly path: string };
  readonly composeFile?: string;
  /** Compose services with their first container port. */
  readonly composeServices: readonly { readonly name: string; readonly port?: number }[];
  readonly openapi?: string;
  readonly testTypes: readonly ("api" | "web" | "mobile")[];
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * A small file of the repository, or undefined: only a regular file (not a link, pipe or device) under 1 MB is read,
 * so a hostile repository cannot hang or exhaust the process that looks at it.
 */
const readSmall = async (path: string): Promise<string | undefined> => {
  const info = await lstat(path).catch(() => undefined);
  if (info === undefined || !info.isFile() || info.size > 1024 * 1024) return undefined;
  return readFile(path, "utf8").catch(() => undefined);
};

/**
 * REQ-GEN-03/AC6: whether git would pick up `.env.local` in `cwd`: true when it is not ignored, false when it is or
 * when `cwd` is not in a git repository (or git cannot answer).
 */
const envFileTracked = (cwd: string): Promise<boolean> =>
  new Promise((resolve) => {
    execFile("git", ["-C", cwd, "check-ignore", "-q", ".env.local"], { timeout: 10_000 }, (e) => {
      // 0: ignored; 1: not ignored; 128 and anything else: no repository or no answer.
      resolve(e !== null && (e as { code?: unknown }).code === 1);
    });
  });

const gitRemote = (cwd: string): Promise<string | undefined> =>
  new Promise((resolve) => {
    execFile("git", ["-C", cwd, "config", "--get", "remote.origin.url"], { timeout: 10_000 }, (e, out) => {
      resolve(e ? undefined : out.trim() || undefined);
    });
  });

/**
 * Parses a git remote into a code host: github.com and gitlab.* (self-managed included); anything else
 * or no remote becomes a local host over the repository's parent folders.
 *
 * @param remote - `remote.origin.url`, SSH or HTTPS.
 * @param repoDir - The repository folder, for the local fallback.
 */
export function codeHostFromRemote(remote: string | undefined, repoDir: string): DetectedProject["codeHost"] {
  const m = remote
    ? /^(?:https:\/\/(?:[^@/]+@)?|git@|ssh:\/\/git@)([^/:]+)[/:](.+?)(?:\.git)?\/?$/.exec(remote)
    : null;
  const host = m?.[1];
  const path = m?.[2];
  if (host && path && /^[\w.-]+(?:\/[\w.-]+)+$/.test(path)) {
    if (host === "github.com") return { type: "github", path };
    if (host.includes("gitlab"))
      return { type: "gitlab", path, ...(host === "gitlab.com" ? {} : { baseUrl: `https://${host}` }) };
  }
  return {
    type: "local",
    root: dirname(dirname(repoDir)),
    path: `${basename(dirname(repoDir))}/${basename(repoDir)}`,
  };
}

/**
 * Looks at a repository: git remote, compose file and its services, an OpenAPI document and which
 * kinds of tests make sense (web frameworks, Android or iOS projects).
 *
 * @param cwd - Repository folder.
 */
export async function detectProject(cwd: string): Promise<DetectedProject> {
  const entries = new Set(await readdir(cwd).catch(() => [] as string[]));
  const composeFile = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"].find((f) =>
    entries.has(f),
  );
  const composeServices: { name: string; port?: number }[] = [];
  if (composeFile) {
    type Compose = { services?: Record<string, { ports?: unknown; expose?: unknown } | null> } | null;
    const doc = await readSmall(join(cwd, composeFile)).then((text): Compose => {
      try {
        return parse(text ?? "") as Compose;
      } catch {
        return null;
      }
    });
    for (const [name, svc] of Object.entries(doc?.services ?? {})) {
      const raw: unknown = [
        ...(Array.isArray(svc?.ports) ? (svc.ports as unknown[]) : []),
        ...(Array.isArray(svc?.expose) ? (svc.expose as unknown[]) : []),
      ][0];
      const spec =
        typeof raw === "object" && raw !== null && "target" in raw
          ? JSON.stringify(raw.target)
          : typeof raw === "string" || typeof raw === "number"
            ? String(raw)
            : "";
      const port = Number(spec.split(":").at(-1)?.split("/")[0]);
      composeServices.push({ name, ...(Number.isInteger(port) && port > 0 ? { port } : {}) });
    }
  }
  const openapiCandidates = [
    "openapi.yaml",
    "openapi.yml",
    "openapi.json",
    "swagger.yaml",
    "swagger.json",
    "api/openapi.yaml",
    "docs/openapi.yaml",
  ];
  let openapi: string | undefined;
  for (const c of openapiCandidates) if (openapi === undefined && (await exists(join(cwd, c)))) openapi = c;
  const pkg = JSON.parse((await readSmall(join(cwd, "package.json"))) ?? "{}") as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  const web =
    deps.some((d) => /^(react|react-dom|vue|svelte|next|nuxt|@angular\/core|solid-js|astro)$/.test(d)) ||
    entries.has("index.html");
  const mobile =
    entries.has("android") ||
    entries.has("ios") ||
    entries.has("build.gradle") ||
    entries.has("build.gradle.kts") ||
    deps.includes("react-native");
  const testTypes: ("api" | "web" | "mobile")[] = [
    "api",
    ...(web ? ["web" as const] : []),
    ...(mobile ? ["mobile" as const] : []),
  ];
  const name =
    basename(cwd)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^[^a-z]+/, "") || "project";
  return {
    name,
    codeHost: codeHostFromRemote(await gitRemote(cwd), cwd),
    ...(composeFile ? { composeFile } : {}),
    composeServices,
    ...(openapi ? { openapi } : {}),
    testTypes,
  };
}

/** Answers `init` asks for (or takes from flags). */
export interface InitAnswers {
  readonly jiraType: "cloud" | "datacenter" | "file";
  readonly jiraUrl?: string | undefined;
  readonly projectKey: string;
  readonly envUrl: string;
  /** Models of a cloud provider whose key was found and accepted (REQ-LLM-09/AC1). */
  readonly models?: ProposedModels | undefined;
  /** `budget.max_cost_usd` (REQ-LLM-09/AC4). */
  readonly maxCostUsd?: number | undefined;
}

/** A provider key found by its variable name (REQ-LLM-09/AC1); the value is never read into the result. */
export interface FoundKey {
  readonly provider: "anthropic" | "openai" | "google" | "openrouter" | "litellm";
  readonly variable: string;
  readonly where: "environment" | ".env.local";
  /** A LiteLLM gateway's address from `LITELLM_BASE_URL` or `LITELLM_API_BASE` in the environment (REQ-LLM-10). */
  readonly baseUrl?: string;
}

/** The `models` section proposed for a found key. */
export interface ProposedModels {
  readonly providers: Readonly<Record<string, unknown>>;
  readonly roles: Readonly<Record<string, string>>;
  readonly summary: string;
}

const KEY_VARIABLES: readonly [FoundKey["provider"], string][] = [
  ["anthropic", "ANTHROPIC_API_KEY"],
  ["openai", "OPENAI_API_KEY"],
  ["google", "GOOGLE_GENERATIVE_AI_API_KEY"],
  ["google", "GEMINI_API_KEY"],
  ["openrouter", "OPENROUTER_API_KEY"],
  ["litellm", "LITELLM_API_KEY"],
];

/** Default spending limit per run proposed with a paid provider (REQ-LLM-09/AC4). */
export const DEFAULT_MAX_COST_USD = 5;

/**
 * Provider keys present in the environment or in the project's `.env.local`, by variable name only (REQ-LLM-09/AC1).
 * Values are neither returned nor printed.
 *
 * @param env - The process environment.
 * @param envFile - Text of `.env.local`, if any.
 */
export function findApiKeys(
  env: Readonly<Record<string, string | undefined>>,
  envFile: string | undefined,
): FoundKey[] {
  const inFile = new Set(
    (envFile ?? "")
      .split("\n")
      .flatMap((line) => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1] ?? []),
  );
  // A gateway's address is not a secret; it is read from the environment only, like the key's presence.
  const base = env["LITELLM_BASE_URL"] ?? env["LITELLM_API_BASE"];
  const gateway = (provider: FoundKey["provider"]) =>
    provider === "litellm" && base !== undefined && /^https?:\/\/[^\s]+$/.test(base) ? { baseUrl: base } : {};
  return KEY_VARIABLES.flatMap(([provider, variable]): FoundKey[] =>
    env[variable] !== undefined && env[variable] !== ""
      ? [{ provider, variable, where: "environment", ...gateway(provider) }]
      : inFile.has(variable)
        ? [{ provider, variable, where: ".env.local", ...gateway(provider) }]
        : [],
  );
}

/**
 * The models proposed for a found key, for providers whose models have built-in profiles and prices
 * (REQ-LLM-09/AC1+AC2); undefined for the others, which are set up by hand.
 */
export function proposeModels(key: FoundKey): ProposedModels | undefined {
  // A capable model for every role and another, cheaper one with vision as the auditor (REQ-VER-06), from the models
  // with built-in prices (REQ-LLM-09/AC2+AC6). OpenRouter has none: its models are set by hand (REQ-LLM-10).
  const pairs: Partial<Record<FoundKey["provider"], { type: string; main: string; auditor: string }>> = {
    anthropic: { type: "anthropic", main: "claude-sonnet-5-5", auditor: "claude-haiku-5-5" },
    openai: { type: "openai", main: "gpt-6.1-sol", auditor: "gpt-6-luna" },
    google: { type: "google", main: "gemini-4-argon", auditor: "gemini-3.8-flash" },
  };
  // REQ-LLM-10: gateways tell QAJitsu what their models can do and cost.
  if (key.provider === "openrouter")
    return {
      providers: {
        openrouter: {
          type: "openai-compatible",
          base_url: "https://openrouter.ai/api/v1",
          api_key: `secret://env/${key.variable}`,
          gateway: "openrouter",
          models: {},
        },
      },
      roles: { default: "openrouter/anthropic/claude-sonnet-4.5", auditor: "openrouter/openai/gpt-4o-mini" },
      summary:
        "openrouter/anthropic/claude-sonnet-4.5 for every role, openrouter/openai/gpt-4o-mini as the auditor",
    };
  if (key.provider === "litellm") {
    if (key.baseUrl === undefined) return undefined;
    const url = `${key.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1`;
    return {
      providers: {
        litellm: {
          type: "openai-compatible",
          base_url: url,
          api_key: `secret://env/${key.variable}`,
          gateway: "litellm",
          models: {},
        },
      },
      roles: {},
      summary: `the LiteLLM gateway at ${url}; its model names go in models.roles (qj doctor --models shows what each can do)`,
    };
  }
  const pair = pairs[key.provider];
  if (!pair) return undefined;
  const alias = key.provider;
  return {
    providers: { [alias]: { type: pair.type, api_key: `secret://env/${key.variable}`, models: {} } },
    roles: { default: `${alias}/${pair.main}`, auditor: `${alias}/${pair.auditor}` },
    summary: `${alias}/${pair.main} for every role, ${alias}/${pair.auditor} as the auditor`,
  };
}

const PROVIDER_NAMES: Readonly<Record<FoundKey["provider"], string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  openrouter: "OpenRouter",
  litellm: "LiteLLM",
};

/**
 * Builds `.qa/qa.project.yaml` and `.qa/envs/<env>.yaml` from what was detected and answered; the result
 * is validated with the same schema `qajitsu` loads, so `init` never writes a config that does not load.
 *
 * @throws {ConfigError} `CONFIG_INVALID` when the answers do not form a valid configuration.
 */
export function renderInitConfig(d: DetectedProject, a: InitAnswers): { project: string; env: string } {
  const alias = d.codeHost.type === "local" ? "local" : d.codeHost.type;
  const repo =
    basename(d.codeHost.path)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[^a-z]+/, "") || "app";
  const appService = d.composeServices.find((s) => s.port !== undefined);
  const project = {
    project: d.name,
    jira:
      a.jiraType === "file"
        ? { type: "file", tickets_dir: "tickets", project_key: a.projectKey }
        : {
            type: a.jiraType,
            base_url: a.jiraUrl,
            ...(a.jiraType === "cloud" ? { email: "secret://env/JIRA_EMAIL" } : {}),
            token: "secret://env/JIRA_TOKEN",
            project_key: a.projectKey,
          },
    code_hosts: {
      [alias]:
        d.codeHost.type === "local"
          ? { type: "local", root: d.codeHost.root }
          : {
              type: d.codeHost.type,
              ...(d.codeHost.baseUrl ? { base_url: d.codeHost.baseUrl } : {}),
              token: `secret://env/${d.codeHost.type.toUpperCase()}_TOKEN`,
            },
    },
    repos: { [repo]: { host: alias, path: d.codeHost.path, ...(d.openapi ? { openapi: d.openapi } : {}) } },
    environments: { default: "local", allowlist: [new URL(a.envUrl).origin] },
    models: a.models
      ? { providers: a.models.providers, roles: a.models.roles }
      : {
          providers: { local: { type: "ollama", base_url: "http://localhost:11434", models: {} } },
          roles: { default: "local/qwen2.5-coder:32b" },
        },
    ...(a.maxCostUsd === undefined ? {} : { budget: { max_cost_usd: a.maxCostUsd } }),
    ...(d.composeFile && appService
      ? {
          services: Object.fromEntries(
            d.composeServices
              .filter((s) => s.port !== undefined)
              .map((s) => [
                s.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"),
                {
                  kind: "compose",
                  compose_service: s.name,
                  port: s.port,
                  health: { port: true, timeout_s: 120 },
                },
              ]),
          ),
          build: {
            repo,
            compose_file: d.composeFile,
            base_service: appService.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"),
            profile: "local",
          },
        }
      : {}),
    test_types: d.testTypes,
  };
  parseProjectConfig(project, ".qa/qa.project.yaml (generated)");
  const env = { base_url: a.envUrl, health_path: "/health", accounts: {} };
  const header =
    "# Generated by `qajitsu init` (REQ-GEN-03). Secrets stay out of this file: use secret:// references.\n";
  return {
    project: header + stringify(project),
    env: `# Environment profile (REQ-ENV-01). Add accounts as aliases with secret:// passwords.\n${stringify(env)}`,
  };
}

/**
 * `qajitsu init [--yes] [--force] [--jira-url] [--project-key] [--env-url]`: creates `.qa/` for the current
 * repository (REQ-GEN-03/AC3). Interactive when a terminal is attached; `--yes` takes defaults and flags.
 */
export async function runInit(
  options: {
    readonly yes?: boolean | undefined;
    readonly force?: boolean | undefined;
    readonly jiraUrl?: string | undefined;
    readonly projectKey?: string | undefined;
    readonly envUrl?: string | undefined;
    /** The project's name, the slug `qajitsu init <slug>` registers; without it, the repository folder's name. */
    readonly name?: string | undefined;
    /** The process environment, to find provider keys by name (REQ-LLM-09/AC1). */
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  },
  io: CommandIO,
): Promise<number> {
  try {
    const qaDir = join(io.cwd, ".qa");
    if ((await exists(join(qaDir, "qa.project.yaml"))) && options.force !== true)
      throw new ConfigError(
        "INIT_EXISTS",
        ".qa/qa.project.yaml already exists; pass --force to replace it.",
        {},
      );
    const detected = await detectProject(io.cwd);
    const d = options.name === undefined ? detected : { ...detected, name: options.name };
    io.write(
      `Detected: ${d.codeHost.type} repository ${d.codeHost.path}; tests: ${d.testTypes.join(", ")}${d.composeFile ? `; ${d.composeFile} with ${String(d.composeServices.length)} service(s)` : ""}${d.openapi ? `; OpenAPI ${d.openapi}` : ""}\n`,
    );
    const ask = async (question: string, fallback: string | undefined): Promise<string> => {
      if (options.yes === true || !io.ask) return fallback ?? "";
      const answer = (await io.ask(`${question}${fallback ? ` [${fallback}]` : ""}: `)).trim();
      return answer === "" ? (fallback ?? "") : answer;
    };
    const jiraUrl = await ask("Jira URL (empty: tickets from files)", options.jiraUrl);
    const projectKey = (await ask("Jira project key", options.projectKey ?? "PROJ")).toUpperCase();
    const envUrl = await ask("URL of the test environment", options.envUrl ?? "http://localhost:3000");
    // REQ-LLM-09/AC1: a provider key by its name; its models are written only after a yes.
    const keys = findApiKeys(
      options.env ?? {},
      await readFile(join(io.cwd, ".env.local"), "utf8").catch(() => undefined),
    );
    let models: ProposedModels | undefined;
    let maxCostUsd: number | undefined;
    for (const key of keys) {
      const proposed = proposeModels(key);
      if (!proposed && key.provider === "litellm") {
        io.write(
          `Found ${key.variable} (${key.where}): set LITELLM_BASE_URL to the gateway's address and run init again, or add it under models.providers with type: openai-compatible, gateway: litellm.\n`,
        );
        continue;
      }
      if (!proposed) {
        io.write(
          `Found ${key.variable} (${key.where}): ${key.provider} is not set up automatically yet; add it under models.providers with api_key: secret://env/${key.variable}, choose models in models.roles and declare cost_per_mtok for a cost in dollars.\n`,
        );
        continue;
      }
      if (models) {
        io.write(
          `Found ${key.variable} (${key.where}): ${PROVIDER_NAMES[key.provider]} can run every role too; the project uses ${models.summary.split("/")[0] ?? ""} now, switch models.roles to use it instead.\n`,
        );
        continue;
      }
      // The key travels in a header: over plain http to another machine anybody on the way can read it.
      if (
        key.baseUrl &&
        key.baseUrl.startsWith("http://") &&
        !/^http:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:|\/|$)/.test(key.baseUrl)
      )
        io.write(
          `Warning: ${key.baseUrl} is plain http; the gateway's key would cross the network unencrypted. Prefer https.\n`,
        );
      io.write(
        key.provider === "litellm"
          ? `Found ${key.variable} (${key.where}): ${proposed.summary}.\n`
          : `Found ${key.variable} (${key.where}): ${PROVIDER_NAMES[key.provider]} can run every role.\n`,
      );
      const use = (await ask(`Use it for ${proposed.summary}? (y/n)`, "y")).toLowerCase();
      if (!use.startsWith("y")) continue;
      const limit = Number(await ask("Spending limit per run in US dollars", String(DEFAULT_MAX_COST_USD)));
      models = proposed;
      maxCostUsd = Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_MAX_COST_USD;
      io.write(`Models: ${proposed.summary}; at most $${maxCostUsd.toFixed(2)} per run\n`);
    }
    const answers: InitAnswers = {
      jiraType: jiraUrl === "" ? "file" : jiraUrl.includes("atlassian.net") ? "cloud" : "datacenter",
      ...(jiraUrl === "" ? {} : { jiraUrl }),
      projectKey,
      envUrl,
      ...(models ? { models, maxCostUsd } : {}),
    };
    const files = renderInitConfig(d, answers);
    await mkdir(join(qaDir, "envs"), { recursive: true });
    await mkdir(join(qaDir, "knowledge"), { recursive: true });
    await writeFile(join(qaDir, "qa.project.yaml"), files.project, "utf8");
    await writeFile(join(qaDir, "envs", "local.yaml"), files.env, "utf8");
    if (answers.jiraType === "file") await mkdir(join(qaDir, "tickets"), { recursive: true });
    // A compose service without a published or exposed port cannot be health-checked: --build needs it written by hand.
    const portless = d.composeServices.filter((s) => s.port === undefined).map((s) => s.name);
    if (d.composeFile && portless.length > 0)
      io.write(
        `${d.composeFile}: no port found for ${portless.join(", ")}; for --build add services and build to .qa/qa.project.yaml\n`,
      );
    if (await envFileTracked(io.cwd))
      io.write(
        "Warning: .env.local is not ignored by git; a commit would publish the secrets you put there, so add .env.local to .gitignore first.\n",
      );
    io.write(
      [
        "Created .qa/qa.project.yaml and .qa/envs/local.yaml.",
        models
          ? "Next: put the other secrets in .env.local (JIRA_TOKEN, GITHUB_TOKEN, ...), then run 'qajitsu doctor --models',"
          : "Next: put secrets in .env.local (JIRA_TOKEN, GITHUB_TOKEN, ...), choose models in models.roles,",
        models
          ? "'qajitsu doctor --online' and 'qajitsu fetch <TICKET>'."
          : "then run 'qajitsu doctor --online' and 'qajitsu fetch <TICKET>'.",
        "",
      ].join("\n"),
    );
    return 0;
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(`Error${code}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 3;
  }
}
