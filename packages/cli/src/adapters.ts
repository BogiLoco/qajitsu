import type { CommandExec } from "@qajitsu/adapter-env-compose";
import { join } from "node:path";
import type * as GitHubPlugin from "@qajitsu/adapter-codehost-github";
import type * as GitLabPlugin from "@qajitsu/adapter-codehost-gitlab";
import { createLocalCodeHost } from "@qajitsu/adapter-codehost-local";
import type * as SecretsCliPlugin from "@qajitsu/adapter-secrets-cli";
import type { SecretCliExec } from "@qajitsu/adapter-secrets-cli";
import type * as DopplerPlugin from "@qajitsu/adapter-secrets-doppler";
import { createEnvSecretProvider } from "@qajitsu/adapter-secrets-env";
import type * as VaultPlugin from "@qajitsu/adapter-secrets-vault";
import { createFileCaseSource, createFileTicketSource } from "@qajitsu/adapter-files";
import type * as TestCasesPlugin from "@qajitsu/adapter-testcases";
import type * as JiraPlugin from "@qajitsu/adapter-ticket-jira";
import {
  ConfigError,
  createSecretResolver,
  type AdapterDeps,
  type CodeHost,
  type GitExec,
  type ResolvedProject,
  type SecretProvider,
  type TestCaseSource,
  type TicketSource,
} from "@qajitsu/core";
import type { Masker } from "@qajitsu/steps";
import type { LoadedProject } from "./project.js";
import type { SetupPorts } from "@qajitsu/toolchain";
import type { PluginCatalogue } from "./plugins/catalogue.js";
import type { PluginLoader } from "./plugins/load.js";
import type { PlaywrightInfo, VersionExec } from "./versions.js";
import { resolveConfigPath } from "./project.js";
import { pluginFetch, pluginLoader } from "./commands/plugin.js";

/** Process-level ports the CLI injects into adapters. */
export interface RuntimePorts {
  /**
   * The one masker of a console job (ADR-0020): commands register the secrets they resolve in it, so the job's output
   * is masked with them. Outside job mode every command creates its own.
   */
  readonly masker?: Masker;
  /** The console job this process runs as (ADR-0020); every run it touches records `job.start` with it. */
  readonly jobId?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly now: () => Date;
  readonly random: () => number;
  readonly fetch: typeof globalThis.fetch;
  readonly gitExec: GitExec;
  /** The project the command runs in, resolved before it starts (ADR-0006). */
  readonly project?: ResolvedProject;
  /** Runs the `op`, `aws` and `gcloud` CLIs of secret managers (replaced in tests). */
  readonly secretCliExec?: SecretCliExec;
  /** Runs docker to find environments still running (replaced in tests; REQ-PRJ-05/AC6). */
  readonly dockerExec?: CommandExec;
  /** Asks tools for their versions (replaced in tests; REQ-GEN-03/AC4, REQ-OBS-10). */
  readonly versionExec?: VersionExec;
  /** Playwright and its browsers (replaced in tests). */
  readonly playwright?: () => PlaywrightInfo;
  /** Parts of `qj setup` replaced in tests: commands, host, prechecks, smoke tests (REQ-GEN-06). */
  readonly toolchain?: Partial<SetupPorts>;
  /** The plugin loader (replaced in tests; REQ-GEN-11). */
  readonly plugins?: PluginLoader;
  /** The plugin catalogue (replaced in tests; REQ-GEN-11/AC3). */
  readonly pluginCatalogue?: PluginCatalogue;
}

/** Adapters for one project. */
export interface ProjectAdapters {
  readonly ticketSource: TicketSource;
  readonly codeHosts: Readonly<Record<string, CodeHost>>;
  /** Sources of manual test cases (REQ-CTX-08), in configuration order. */
  readonly testCaseSources: readonly TestCaseSource[];
}

/**
 * A secret manager whose plugin is loaded on first use (REQ-GEN-11/AC2): its scheme is known before, so references to
 * other providers never load it, and a missing plugin fails the first lookup with the command that installs it.
 */
function lazySecretProvider(scheme: string, make: () => Promise<SecretProvider>): SecretProvider {
  let provider: Promise<SecretProvider> | undefined;
  return {
    scheme,
    resolve: async (reference, signal) => (await (provider ??= make())).resolve(reference, signal),
  };
}

/**
 * The secret resolver of the CLI: `env` provider over the process environment and the project's
 * `.env.local`; every resolved value is registered with the masker (REQ-CFG-03, invariant 8).
 */
export function createCliSecretResolver(project: LoadedProject, ports: RuntimePorts, masker: Masker) {
  const env = createEnvSecretProvider({ env: ports.env, envFile: join(project.projectDir, ".env.local") });
  // Tokens of secret managers are bootstrap secrets from `env`; they are masked like every other value.
  const bootstrap = (ref: string) => async (): Promise<string> => {
    const value = await env.resolve(ref);
    masker.register(value);
    return value;
  };
  const { vault, doppler, op, aws, gcp } = project.config.secrets;
  const cli = { env: ports.env, ...(ports.secretCliExec ? { exec: ports.secretCliExec } : {}) };
  const secretsCli = () => pluginLoader(ports).load<typeof SecretsCliPlugin>("secrets-cli");
  return createSecretResolver(
    [
      env,
      ...(vault
        ? [
            lazySecretProvider("vault", async () =>
              (await pluginLoader(ports).load<typeof VaultPlugin>("secrets-vault")).createVaultSecretProvider(
                {
                  address: vault.address,
                  mount: vault.mount,
                  ...(vault.namespace ? { namespace: vault.namespace } : {}),
                  token: bootstrap(vault.token),
                  fetch: pluginFetch(pluginLoader(ports), ports.fetch, "secrets-vault", [vault.address]),
                },
              ),
            ),
          ]
        : []),
      ...(doppler
        ? [
            lazySecretProvider("doppler", async () =>
              (
                await pluginLoader(ports).load<typeof DopplerPlugin>("secrets-doppler")
              ).createDopplerSecretProvider({
                project: doppler.project,
                config: doppler.config,
                token: bootstrap(doppler.token),
                fetch: pluginFetch(pluginLoader(ports), ports.fetch, "secrets-doppler", []),
              }),
            ),
          ]
        : []),
      ...(op
        ? [lazySecretProvider("op", async () => (await secretsCli()).createOnePasswordSecretProvider(cli))]
        : []),
      ...(aws
        ? [
            lazySecretProvider("aws", async () =>
              (await secretsCli()).createAwsSecretProvider({
                ...cli,
                region: aws.region,
                ...(aws.profile ? { profile: aws.profile } : {}),
              }),
            ),
          ]
        : []),
      ...(gcp
        ? [
            lazySecretProvider("gcp", async () =>
              (await secretsCli()).createGcpSecretProvider({ ...cli, project: gcp.project }),
            ),
          ]
        : []),
    ],
    (value) => {
      masker.register(value);
    },
  );
}

/**
 * Builds the adapters a project's configuration asks for. This is the adapter registry: core never
 * imports adapters (invariant 12), the CLI wires them.
 *
 * @param project - Loaded project.
 * @param deps - Adapter dependencies (fetch, logger, clock, secret resolver).
 * @param ports - Runtime ports.
 */
export async function buildAdapters(
  project: LoadedProject,
  deps: AdapterDeps,
  ports: RuntimePorts,
): Promise<ProjectAdapters> {
  const { config, qaDir } = project;
  const jira = config.jira;
  // REQ-GEN-11/AC2: each integration comes from its plugin; a missing one stops here with the install command.
  const plugins = pluginLoader(ports);
  const ticketSource =
    jira.type === "file"
      ? createFileTicketSource(resolveConfigPath(jira.tickets_dir ?? ".", qaDir, ports.home))
      : (await plugins.load<typeof JiraPlugin>("ticket-jira")).createJiraCloudTicketSource(
          {
            baseUrl: jira.base_url ?? "",
            flavor: jira.type === "datacenter" ? "datacenter" : "cloud",
            email: jira.email,
            token: jira.token ?? "",
            acceptanceCriteriaField: jira.acceptance_criteria_field,
            projectKey: jira.project_key,
          },
          { ...deps, fetch: pluginFetch(plugins, deps.fetch, "ticket-jira", [jira.base_url]) },
        );
  const codeHosts: Record<string, CodeHost> = {};
  for (const [alias, host] of Object.entries(config.code_hosts)) {
    switch (host.type) {
      case "github":
        codeHosts[alias] = (await plugins.load<typeof GitHubPlugin>("codehost-github")).createGitHubCodeHost(
          {
            alias,
            baseUrl: host.base_url,
            token: host.token,
            app: host.app
              ? {
                  appId: host.app.app_id,
                  installationId: host.app.installation_id,
                  privateKey: host.app.private_key,
                }
              : undefined,
          },
          { ...deps, fetch: pluginFetch(plugins, deps.fetch, "codehost-github", [host.base_url]) },
        );
        break;
      case "gitlab":
        codeHosts[alias] = (await plugins.load<typeof GitLabPlugin>("codehost-gitlab")).createGitLabCodeHost(
          { alias, baseUrl: host.base_url, token: host.token ?? "" },
          { ...deps, fetch: pluginFetch(plugins, deps.fetch, "codehost-gitlab", [host.base_url]) },
        );
        break;
      case "local":
        if (host.root === undefined)
          throw new ConfigError("CONFIG_INVALID", `code_hosts.${alias}.root is required.`, {});
        codeHosts[alias] = createLocalCodeHost(
          { alias, root: resolveConfigPath(host.root, qaDir, ports.home) },
          ports.gitExec,
        );
        break;
    }
  }
  const testCaseSources: TestCaseSource[] = [];
  for (const t of config.test_cases) {
    if (t.type === "file") {
      testCaseSources.push(createFileCaseSource(resolveConfigPath(t.path, qaDir, ports.home)));
      continue;
    }
    const cases = await plugins.load<typeof TestCasesPlugin>("testcases");
    const caseDeps = { ...deps, fetch: pluginFetch(plugins, deps.fetch, "testcases", [t.base_url]) };
    switch (t.type) {
      case "xray":
        testCaseSources.push(
          cases.createXrayCaseSource(
            { baseUrl: t.base_url, clientId: t.client_id, clientSecret: t.client_secret, jql: t.jql },
            caseDeps,
          ),
        );
        break;
      case "zephyr":
        testCaseSources.push(cases.createZephyrCaseSource({ baseUrl: t.base_url, token: t.token }, caseDeps));
        break;
      case "testrail":
        testCaseSources.push(
          cases.createTestRailCaseSource(
            {
              baseUrl: t.base_url,
              user: t.user,
              token: t.token,
              projectId: t.project_id,
              suiteId: t.suite_id,
            },
            deps,
          ),
        );
        break;
    }
  }
  return { ticketSource, codeHosts, testCaseSources };
}
