import { existsSync } from "node:fs";
import { join } from "node:path";
import { QajitsuError, qajitsuHome, resolveProject, type ResolvedProject } from "@qajitsu/core";
import { Command } from "commander";
import type { RuntimePorts } from "./adapters.js";
import { formatProbes, probeModels } from "@qajitsu/agents";
import { runFetch } from "./commands/fetch.js";
import { runApprove, runPlan } from "./commands/plan.js";
import { runEvidence } from "./commands/evidence.js";
import { runEvidenceServe } from "./commands/viewer.js";
import { runLogs } from "./commands/logs.js";
import { runPublish } from "./commands/publish.js";
import { runPull } from "./commands/pull.js";
import { runRun, type RunPorts } from "./commands/run.js";
import { runTest } from "./commands/test-flow.js";
import { runFixCheck } from "./commands/fix-check.js";
import { runClean, runGc, runResume, runRuns, runWorkReset } from "./commands/runs.js";
import { runBudget } from "./commands/budget.js";
import { runConsole } from "./commands/console.js";
import { runSpecDraft } from "./commands/spec-draft.js";
import { runTicketNew } from "./commands/ticket-new.js";
import { runHealDraft } from "./commands/external-heal.js";
import { runCancel } from "./commands/cancel.js";
import { runAuditCollect } from "./commands/audit-collect.js";
import { runEnvCheck, runEnvRender, runEnvUp } from "./commands/env.js";
import { runStackInit, runStackPull, type StackInitOptions } from "./commands/stack.js";
import {
  runProjectArchive,
  runProjectInit,
  runProjectRemove,
  runProjects,
  runUse,
} from "./commands/projects.js";
import { runNote, runResumable, runStatus } from "./commands/status.js";
import { runPromote, type PromoteOptions } from "./commands/promote.js";
import { runBug, type BugOptions } from "./commands/bug.js";
import { runAnswer } from "./commands/manual.js";
import { runBaselineAccept } from "./commands/baseline.js";
import { runRelease, type ReleaseOptions } from "./commands/release.js";
import { runWatch } from "./commands/watch.js";
import { runRegression, type RegressionOptions } from "./commands/regression.js";
import { runRetest, type RetestOptions } from "./commands/retest.js";
import { runReleaseCheck, type ReleaseCheckOptions } from "./commands/release-check.js";
import { runProjectExport, runProjectImport } from "./commands/project-profile.js";
import {
  runKnowledgeAdd,
  runKnowledgeList,
  runKnowledgeReindex,
  runKnowledgeRemove,
  runKnowledgeReset,
  runKnowledgeSearch,
  runKnowledgeSync,
} from "./commands/knowledge.js";

interface KnowledgeAddOptions {
  include?: string[];
  exclude?: string[];
  tag?: string[];
  qaKnowledge?: boolean;
  yes?: boolean;
}
import { runExplore, runExplorePromote } from "./commands/explore.js";
import { runExploreBug, type ExploreBugOptions } from "./commands/explore-bug.js";
import { runExploreReview } from "./commands/explore-review.js";
import { runBench } from "./commands/bench.js";
import { runAuditVerify } from "./commands/audit.js";
import { runDataClean } from "./commands/data.js";
import { runAuditExport, runAuditTrail } from "./commands/audit-trail.js";
import { runCertify, runKeygen, runVerifyReport } from "./commands/certificate.js";
import { runReviewSpec } from "./commands/spec-review.js";
import { runFeedback } from "./commands/feedback.js";
import { runWorkflowSync } from "./commands/ticket-approval.js";
import { runWorkflowPoll, runWorkflowServe } from "./commands/pickup.js";
import { runAuditTimestamp } from "./commands/timestamp.js";
import { runAuditArchive } from "./commands/archive.js";
import { runReproduce } from "./commands/reproduce.js";
import { runTelemetryExport } from "./commands/telemetry.js";
import { runMetrics } from "./commands/metrics.js";
import { runExport } from "./commands/export.js";
import { runMap } from "./commands/map.js";
import { runCiComment, runCiDetect, runCiPublishPlan } from "./commands/ci.js";
import { loadProject, type LoadedProject } from "./project.js";
import type { ModelPorts } from "./session.js";
import { formatDoctor, missingToolChecks, reportedBy, runDoctor } from "./doctor.js";
import { projectChecks } from "./doctor-project.js";
import {
  installMissingPlugins,
  pluginCheck,
  runPluginAdd,
  runPluginList,
  runPluginRemove,
} from "./commands/plugin.js";
import { appVersions, formatAppVersions } from "./app-versions.js";
import { formatToolVersions, toolVersions, execVersion } from "./versions.js";
import { readToolchainChoice, toolchainEnv, type ToolchainEnv } from "@qajitsu/toolchain";
import {
  checkSources,
  runSetupCommand,
  toolchainDoctor,
  type SetupCommandOptions,
} from "./commands/setup.js";

/** Output and environment ports, injected for tests. */
export interface ProgramIO {
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  readonly cwd: string;
  readonly nodeVersion: string;
  readonly setExitCode: (code: number) => void;
  /** Process ports for commands that touch adapters; required by `fetch` and later commands. */
  readonly ports?: RuntimePorts & ModelPorts & RunPorts;
  /** Interactive question; undefined when not attached to a terminal (CI). */
  readonly ask?: (question: string) => Promise<string>;
  /** `job` when the console started this CLI (ADR-0020). */
  readonly mode?: "terminal" | "job";
  /** Opens a file in `$EDITOR` (plan review, REQ-PLAN-04/AC1). */
  readonly openEditor?: (file: string) => Promise<void>;
  /** User name recorded as approver. */
  readonly user?: string;
  /** Opens a file with the system application (report, video). */
  readonly openFile?: (path: string) => Promise<void>;
  /** Opens a Playwright trace in Trace Viewer. */
  readonly openTrace?: (path: string) => Promise<void>;
  /** Applies the toolchain environment to this process, inherited by the tools it starts (REQ-GEN-06/AC3). */
  readonly applyEnv?: (env: ToolchainEnv) => void;
  /** Compresses a video for upload (ffmpeg); resolves true on success (REQ-EVD-06/AC2). */
  readonly compressVideo?: (input: string, output: string) => Promise<boolean>;
}

const collect = (value: string, previous: string[]): string[] => [...previous, value];

/** Doctor checks about tools; `--fix` replaces them with the outcome of qj setup. */
const TOOL_CHECKS = ["docker", "android", "appium", "ios"];

/**
 * Builds the `qajitsu` command (REQ-GEN-05). Only implemented commands are registered;
 * planned ones are listed in docs/requirements/generic.md.
 *
 * @param version - Version printed by `--version`.
 * @param io - Output and environment ports.
 */
export function createProgram(version: string, io: ProgramIO): Command {
  const program = new Command()
    .name("qajitsu")
    .description("Agentic QA: Jira ticket in, approved test plan, executed tests and evidence out.")
    .version(version)
    .option(
      "--project <slug>",
      "project to work in (default: QAJITSU_PROJECT, the ticket prefix, the active project)",
    )
    .configureOutput({ writeOut: io.write, writeErr: io.writeError })
    // REQ-CI-04: usage problems are thrown, so the entry point exits 3 instead of Commander's 1 ("a test FAILED");
    // set before the commands are added, so every command inherits it.
    .exitOverride()
    // Global options go before the command (`qj --project bank fetch BANK-1`), so `clean --project` is its own.
    .enablePositionalOptions()
    .showHelpAfterError();

  // ADR-0006, REQ-PRJ-03: the project of a command is resolved once, before it runs, never from the current folder.
  let resolved: ResolvedProject | undefined;
  let projectError: unknown;
  const PROJECT_FREE = new Set([
    "init",
    // An external auditor checks a certificate without any project (REQ-VER-21/AC1).
    "verify-report",
    "use",
    "projects list",
    "projects current",
    "projects export",
    "projects import",
    "projects remove",
    "projects archive",
    "projects unarchive",
    // Checks every registered project for settings that still use the plugin (REQ-GEN-11/AC10).
    "plugin remove",
    // Shows every registered project, including none yet (REQ-WEB-01/AC1).
    "console",
  ]);
  // These commands write machine-readable output to stdout; the project line goes to stderr.
  const MACHINE_OUTPUT = new Set(["ci detect", "metrics", "setup"]);
  program.hook("preAction", async (_root, action) => {
    const path: string[] = [];
    for (let c: Command | null = action; c && c !== program; c = c.parent) path.unshift(c.name());
    const name = path.join(" ");
    if (PROJECT_FREE.has(name) || !io.ports) return;
    const first = action.args[0];
    try {
      resolved = await resolveProject(qajitsuHome(io.ports.env, io.ports.home), {
        flag: program.opts<{ project?: string }>().project,
        env: io.ports.env["QAJITSU_PROJECT"],
        ticket: typeof first === "string" ? first : undefined,
      });
      // REQ-PRJ-03/AC4: every command names its project first.
      (MACHINE_OUTPUT.has(name) ? io.writeError : io.write)(`Project: ${resolved.slug} (${resolved.via})\n`);
      // REQ-GEN-06/AC3: the tools `qj setup` chose for the project reach every process QAJitsu starts.
      io.applyEnv?.(toolchainEnv(await readToolchainChoice(resolved.paths.home), existsSync));
    } catch (error) {
      projectError = error;
    }
  });
  const projectFailure = (): number => {
    const code = projectError instanceof QajitsuError ? ` [${projectError.code}]` : "";
    io.writeError(
      `Error${code}: ${projectError instanceof Error ? projectError.message : "unknown error"}\n`,
    );
    return 3;
  };

  const withPorts =
    (run: (ports: RuntimePorts & ModelPorts & RunPorts) => Promise<number>) => async (): Promise<void> => {
      if (!io.ports) {
        io.writeError("Runtime ports are not configured.\n");
        io.setExitCode(3);
        return;
      }
      if (projectError !== undefined || !resolved) {
        io.setExitCode(projectFailure());
        return;
      }
      io.setExitCode(await run({ ...io.ports, project: resolved }));
    };
  const commandIO = { write: io.write, writeError: io.writeError, cwd: io.cwd, ask: io.ask, mode: io.mode };
  const review = { user: io.user ?? "unknown", openEditor: io.openEditor };

  program
    .command("init")
    .description(
      "Register a project: its home under ~/.qajitsu and its .qa/ folder (linked, or created by detection)",
    )
    .argument("<slug>", "project name, e.g. bank or shop-web")
    .option("--qa-dir <path>", "the project's .qa/ folder (default: ./.qa)")
    .option("--jira-prefix <KEY>", "Jira key prefix of the project, e.g. BANK (repeatable)", collect, [])
    .option("--yes", "do not ask; use detected values and flags")
    .option("--force", "relink an existing project (runs and knowledge stay)")
    .option("--no-use", "do not make it the active project")
    .option("--jira-url <url>", "when creating .qa/: Jira base URL (empty: tickets from files)")
    .option("--project-key <key>", "when creating .qa/: Jira project key")
    .option("--env-url <url>", "when creating .qa/: URL of the test environment")
    .action(
      (
        slug: string,
        options: {
          qaDir?: string;
          jiraPrefix: string[];
          yes?: boolean;
          force?: boolean;
          use?: boolean;
          jiraUrl?: string;
          projectKey?: string;
          envUrl?: string;
        },
      ) => {
        if (!io.ports) return withPorts(() => Promise.resolve(3))();
        const ports = io.ports;
        return runProjectInit(slug, options, commandIO, ports).then((code) => {
          io.setExitCode(code);
        });
      },
    );

  program
    .command("use")
    .description("Make a project the active one and show its open work")
    .argument("<slug>", "project name")
    .action(async (slug: string) => {
      io.setExitCode(io.ports ? await runUse(slug, commandIO, io.ports) : 3);
    });

  const projects = program
    .command("projects")
    .description("List the registered projects or print the active one");
  projects
    // `qj projects` alone lists them, as its description says.
    .command("list", { isDefault: true })
    .description("Every project with readiness, ticket prefixes and open work (the default)")
    .option("--archived", "include archived projects")
    .action(async (options: { archived?: boolean }) => {
      io.setExitCode(
        io.ports ? await runProjects("list", commandIO, io.ports, options.archived === true) : 3,
      );
    });
  projects
    .command("remove")
    .description("Delete a project's home after confirmation; its .qa/ folder stays, run journals are kept")
    .argument("<slug>", "project name")
    .option("--dry-run", "only list what would be deleted and its size")
    .option("--yes", "do not ask for confirmation")
    .option("--delete-audit", "also delete the archived run journals")
    .action(async (slug: string, options: { dryRun?: boolean; yes?: boolean; deleteAudit?: boolean }) => {
      io.setExitCode(io.ports ? await runProjectRemove(slug, options, commandIO, io.ports) : 3);
    });
  projects
    .command("archive")
    .description("Hide a project from lists and ticket prefixes; nothing is deleted")
    .argument("<slug>", "project name")
    .action(async (slug: string) => {
      io.setExitCode(io.ports ? await runProjectArchive(slug, true, commandIO, io.ports) : 3);
    });
  projects
    .command("unarchive")
    .description("Show an archived project again")
    .argument("<slug>", "project name")
    .action(async (slug: string) => {
      io.setExitCode(io.ports ? await runProjectArchive(slug, false, commandIO, io.ports) : 3);
    });
  projects
    .command("export")
    .description(
      "Write the project profile, its .qa/ files and knowledge sources to one file (no index, no secrets)",
    )
    .argument("<slug>", "project name")
    .option("--out <file>", "where to write it (default: <project-home>/exports/<slug>.profile.yaml)")
    .action(async (slug: string, options: { out?: string }) => {
      io.setExitCode(io.ports ? await runProjectExport(slug, options, commandIO, io.ports) : 3);
    });
  projects
    .command("import")
    .description(
      "Recreate a project from an exported profile; rebuild its knowledge base with 'knowledge sync'",
    )
    .argument("<file>", "profile written by 'projects export'")
    .option("--qa-dir <path>", "where the project's .qa/ folder is or goes (default: the exported path)")
    .option("--slug <slug>", "register under another name")
    .option(
      "--map-path <old=new>",
      "rewrite a path prefix of .qa/ and knowledge sources (repeatable)",
      collect,
      [],
    )
    .option("--force", "replace an existing project with that name (runs and knowledge stay)")
    .action(
      async (
        file: string,
        options: { qaDir?: string; slug?: string; mapPath?: string[]; force?: boolean },
      ) => {
        io.setExitCode(io.ports ? await runProjectImport(file, options, commandIO, io.ports) : 3);
      },
    );
  projects
    .command("current")
    .description("Print the active project")
    .action(async () => {
      io.setExitCode(io.ports ? await runProjects("current", commandIO, io.ports) : 3);
    });

  const knowledge = program
    .command("knowledge")
    .description("The project's knowledge base: documents agents can search, with cited sources");
  knowledge
    .command("add")
    .description(
      "Add files and folders (recursive) to the knowledge base; only new or changed files are processed",
    )
    .argument("[paths...]", "files or folders")
    .option("--include <glob>", "only files matching this glob (repeatable)", collect, [])
    .option("--exclude <glob>", "skip files matching this glob (repeatable)", collect, [])
    .option("--tag <tag>", "tag the documents of this source (repeatable)", collect, [])
    .option("--qa-knowledge", "add the project's .qa/knowledge/ folder")
    .option("--yes", "confirm sending document text to a cloud embedding model")
    .action(async (paths: string[], options: KnowledgeAddOptions) => {
      await withPorts((ports) => runKnowledgeAdd(paths, options, commandIO, ports))();
    });
  knowledge
    .command("sync")
    .description("Re-process changed files, remove chunks of deleted files and add new files of every source")
    .option("--dry-run", "only show what would change")
    .option("--yes", "confirm sending document text to a cloud embedding model")
    .action(async (options: { dryRun?: boolean; yes?: boolean }) => {
      await withPorts((ports) => runKnowledgeSync(options, commandIO, ports))();
    });
  knowledge
    .command("remove")
    .description("Remove a source or one file from the knowledge base")
    .argument("<source-or-file>", "source name or file path")
    .action(async (target: string) => {
      await withPorts((ports) => runKnowledgeRemove(target, commandIO, ports))();
    });
  knowledge
    .command("reset")
    .description("Empty the knowledge base after confirmation")
    .option("--keep-sources", "keep the registered sources for a later sync")
    .option("--yes", "do not ask for confirmation")
    .action(async (options: { keepSources?: boolean; yes?: boolean }) => {
      await withPorts((ports) => runKnowledgeReset(options, commandIO, ports))();
    });
  knowledge
    .command("reindex")
    .description("Store every chunk again with the configured embedding model and retrieval mode")
    .option("--yes", "confirm sending document text to a cloud embedding model")
    .action(async (options: { yes?: boolean }) => {
      await withPorts((ports) => runKnowledgeReindex(options, commandIO, ports))();
    });
  knowledge
    .command("list")
    .description(
      "Sources with file and chunk counts, tags, last sync, embedding model, retrieval mode and size",
    )
    .action(withPorts((ports) => runKnowledgeList(commandIO, ports)));
  knowledge
    .command("search")
    .description("Print the ranked chunks agents would get for a query, with source, section and date")
    .argument("<query...>", "search text (quotes not needed)")
    .option("--tag <tag>", "only documents with this tag (repeatable)", collect, [])
    .option("--limit <n>", "number of results (default 5)")
    .action(async (query: string[], options: { tag?: string[]; limit?: string }) => {
      await withPorts((ports) => runKnowledgeSearch(query.join(" "), options, commandIO, ports))();
    });

  program
    .command("setup")
    .description(
      "Install what the project needs (browsers, Docker, Java, Android SDK and emulator, Appium, Xcode) at tested versions",
    )
    .option("--check", "print the plan (what, which version, from where, how big) and change nothing")
    .option("--json", "print the plan or the result as JSON")
    .option("--only <tools>", "only these tools, comma-separated (repeatable)", collect, [])
    .option("--skip <tools>", "leave these tools out, comma-separated (repeatable)", collect, [])
    .option("--yes", "no questions: accept the Android SDK and Xcode licences on your behalf and list them")
    .option("--reinstall <tool>", "install a tool QAJitsu installed again (repeatable)", collect, [])
    .option("--uninstall [tool]", "remove a tool QAJitsu installed (by its record); with --all, everything")
    .option("--all", "with --uninstall: everything QAJitsu installed (never Docker or Xcode)")
    .option(
      "--version <tool=version>",
      "install another version next to the current one, e.g. java=21",
      collect,
      [],
    )
    .option("--download <dir>", "collect everything the project needs into <dir> for an offline machine")
    .option("--from <dir>", "install from a bundle made with --download (no network)")
    .option("--smoke", "also boot the emulator once after installing")
    .option(
      "--ignore-check <check>",
      "do not stop on this precheck (virtualisation, memory, disk, system image), e.g. building an image without KVM",
      collect,
      [],
    )
    .option("--plan-hash <sha256>", "install only if the plan is still the one qj setup --check printed")
    .action(async (options: SetupCommandOptions) => {
      if (!io.ports) {
        io.writeError("Runtime ports are not configured.\n");
        io.setExitCode(3);
        return;
      }
      const project =
        resolved && projectError === undefined
          ? await loadProject(io.cwd, resolved).catch(() => undefined)
          : undefined;
      io.setExitCode(
        await runSetupCommand(
          options,
          commandIO,
          { ...io.ports, ...(resolved ? { project: resolved } : {}) },
          project,
        ),
      );
    });

  const plugin = program
    .command("plugin")
    .description("Show, add and remove plugins: integrations installed on demand (REQ-GEN-11)");
  plugin
    .command("list")
    .description("Every official plugin: its version, where it is, and which settings of the project need it")
    .action(async () => {
      if (!io.ports) return;
      const project =
        resolved && projectError === undefined
          ? await loadProject(io.cwd, resolved).catch(() => undefined)
          : undefined;
      io.setExitCode(
        await runPluginList(commandIO, { ...io.ports, ...(resolved ? { project: resolved } : {}) }, project),
      );
    });
  plugin
    .command("add")
    .description("Install plugins at the version of this release, checked against their published checksums")
    .argument("<plugins...>", "plugin ids, e.g. knowledge-lancedb")
    .option(
      "--file <tarball>",
      "install one plugin from a tarball (a build of this repository, an offline copy)",
    )
    .action(async (ids: string[], options: { file?: string }) => {
      if (!io.ports) return;
      const project =
        resolved && projectError === undefined
          ? await loadProject(io.cwd, resolved).catch(() => undefined)
          : undefined;
      io.setExitCode(await runPluginAdd(ids, options, commandIO, io.ports, project));
    });
  plugin
    .command("remove")
    .description("Remove an installed plugin; refused while a project's settings use it")
    .argument("<plugin>", "plugin id")
    .action(async (id: string) => {
      if (!io.ports) return;
      io.setExitCode(await runPluginRemove(id, commandIO, io.ports));
    });

  program
    .command("doctor")
    .description("Check that this machine and project are ready for QAJitsu")
    .option("--models", "probe the configured model of every role (makes real model calls)")
    .option(
      "--online",
      "check access to Jira, every code host and the toolchain sources (makes real requests)",
    )
    .option("--fix", "run qj setup for the tools doctor finds missing")
    .option(
      "--recommend",
      "look at the application's repository and recommend what to install for its tests, with sizes",
    )
    .option("--offline", "with --recommend: no model, the findings in the files alone")
    .option("--yes", "with --fix or --recommend: no questions, licences accepted on your behalf")
    .action(
      async (options: {
        models?: boolean;
        online?: boolean;
        fix?: boolean;
        recommend?: boolean;
        offline?: boolean;
        yes?: boolean;
      }) => {
        // REQ-GEN-13: --recommend looks at the application, not at this machine's readiness; it runs on its own.
        if (options.recommend === true) {
          if (options.models === true || options.online === true || options.fix === true) {
            io.writeError(
              "--recommend runs on its own: run qj doctor --models, --online or --fix separately.\n",
            );
            io.setExitCode(3);
            return;
          }
          if (!io.ports) {
            io.writeError("Runtime ports are not configured.\n");
            io.setExitCode(3);
            return;
          }
          const ports = io.ports;
          // M2: only a registered project's configuration decides the models and the mirrors; a `.qa/` that came
          // with a repository being looked at is that repository's data, so the recommendation is offline then.
          const project =
            resolved && projectError === undefined
              ? await loadProject(io.cwd, resolved).catch(() => undefined)
              : undefined;
          if (!project && options.offline !== true)
            io.write(
              "No registered project here: the recommendation comes from the files alone (a .qa/ in a repository being looked at is not trusted).\n",
            );
          const { createMasker } = await import("@qajitsu/steps");
          const masker = ports.masker ?? createMasker();
          const { createModelRegistry } = await import("@qajitsu/models");
          const { createCliSecretResolver } = await import("./adapters.js");
          const { runDoctorRecommend } = await import("./recommend/doctor-recommend.js");
          const models = project
            ? createModelRegistry({
                config: project.config.models,
                resolveSecret: createCliSecretResolver(project, ports, masker),
                fetch: ports.fetch,
                ...(ports.extraModels ? { extra: ports.extraModels } : {}),
              })
            : undefined;
          io.setExitCode(
            await runDoctorRecommend(
              { yes: options.yes === true, offline: options.offline === true },
              commandIO,
              {
                root: project?.projectDir ?? io.cwd,
                ...(models ? { models } : {}),
                host: { os: process.platform },
                mask: (t) => masker.maskText(t),
                // REQ-GEN-13/AC1: the repository's own files; build output and generated files are not the application.
                tracked: () =>
                  ports
                    .gitExec(
                      // L4: the repository's own git settings never run anything (fsmonitor, hooks).
                      [
                        "-c",
                        "core.fsmonitor=false",
                        "-c",
                        "core.hooksPath=/dev/null",
                        "ls-files",
                        "-z",
                        "--cached",
                        "--others",
                        "--exclude-standard",
                      ],
                      {
                        cwd: project?.projectDir ?? io.cwd,
                      },
                    )
                    .then(
                      (r) => {
                        const files = r.stdout.split("\0").filter((f) => f !== "");
                        // Outside a git repository (or an empty one) the folders are walked instead.
                        return files.length > 0 ? files : undefined;
                      },
                      () => undefined,
                    ),
                setup: (tools, yes) =>
                  runSetupCommand(
                    { only: tools, ...(yes ? { yes: true } : {}) },
                    commandIO,
                    { ...ports, ...(resolved ? { project: resolved } : {}) },
                    project,
                  ),
              },
            ),
          );
          return;
        }
        /** Probes every role's model and the approval flow's model (REQ-LLM-03/AC2, REQ-GEN-08/AC2). */
        const probeConfiguredModels = async (): Promise<boolean> => {
          if (!io.ports) return false;
          try {
            const project = await loadProject(io.cwd, resolved);
            const { createModelRegistry } = await import("@qajitsu/models");
            const { createMasker } = await import("@qajitsu/steps");
            const { createCliSecretResolver } = await import("./adapters.js");
            const masker = io.ports.masker ?? createMasker();
            const { fileGatewayCache } = await import("./gateway-cache.js");
            const models = createModelRegistry({
              config: project.config.models,
              resolveSecret: createCliSecretResolver(project, io.ports, masker),
              fetch: io.ports.fetch,
              ...(io.ports.extraModels ? { extra: io.ports.extraModels } : {}),
              // REQ-LLM-10: gateway answers are kept in the project's home with their time; a silent gateway is said.
              ...(resolved
                ? { gatewayCache: fileGatewayCache(join(resolved.paths.home, "cache", "gateways.json")) }
                : {}),
              onWarning: (message) => {
                commandIO.writeError(`! ${message}\n`);
              },
            });
            const approval = project.config.approval;
            const probes = await probeModels(
              models,
              Object.keys(project.config.models.roles),
              undefined,
              approval.flow.includes("model") ? approval.model : undefined,
            );
            // REQ-LLM-09/AC5: a rejected key is named by its variable; provider messages can quote part of the key.
            const keyOf = (model: string): string => {
              const ref = project.config.models.providers[model.split("/")[0] ?? ""]?.api_key;
              return ref === undefined
                ? "the provider's key"
                : (/^secret:\/\/env\/(\w+)$/.exec(ref)?.[1] ?? ref);
            };
            const shown = probes.map((p) =>
              p.error === undefined
                ? p
                : {
                    ...p,
                    error: /\b(401|403)\b|unauthori[sz]ed|authentication|api[- _]?key/i.test(p.error)
                      ? `the provider rejected the key in ${keyOf(p.model)}`
                      : masker.maskText(p.error),
                  },
            );
            io.write(`${formatProbes(shown)}\n`);
            return probes.every((p) => p.reachable && p.missing.length === 0);
          } catch (error) {
            io.write(`✘ models: ${error instanceof Error ? error.message : String(error)}\n`);
            return false;
          }
        };
        // REQ-GEN-08/AC2: --models judges only the models, so a missing phone tool does not fail a model check.
        if (options.models === true && (options.online === true || options.fix === true)) {
          io.writeError(
            "--models checks only the models: run 'qj doctor --online' or 'qj doctor --fix' on its own.\n",
          );
          io.setExitCode(3);
          return;
        }
        const checks = runDoctor({
          nodeVersion: io.nodeVersion,
          hasProjectConfig:
            resolved !== undefined && existsSync(join(resolved.record.qa_dir, "qa.project.yaml")),
        });
        if (projectError !== undefined)
          checks.push({
            name: "project",
            ok: false,
            detail: projectError instanceof Error ? projectError.message : "unknown error",
          });
        if (options.models === true) {
          io.write(`${formatDoctor(checks)}\n`);
          const modelsOk = checks.every((c) => c.ok) && (await probeConfiguredModels());
          io.setExitCode(modelsOk ? 0 : 3);
          return;
        }
        if (checks.every((c) => c.ok) && io.ports) {
          // REQ-GEN-03/AC2: secrets, Docker, Android/Appium and, with --online, Jira and code hosts.
          try {
            checks.push(
              ...(await projectChecks(
                await loadProject(io.cwd, resolved),
                { ...io.ports, ...(resolved ? { project: resolved } : {}) },
                {
                  online: options.online === true,
                },
              )),
            );
            // REQ-GEN-11/AC2: the plugins the project's settings need, with the command for each missing one.
            checks.push(
              await pluginCheck(await loadProject(io.cwd, resolved), {
                ...io.ports,
                ...(resolved ? { project: resolved } : {}),
              }),
            );
          } catch (error) {
            // REQ-GEN-08/AC1: the file exists but does not load: one failed check, not "found" and "invalid".
            const failed = {
              name: "project config",
              ok: false,
              detail: error instanceof Error ? error.message : String(error),
            };
            const at = checks.findIndex((c) => c.name === "project config");
            if (at >= 0) checks.splice(at, 1, failed);
            else checks.push(failed);
          }
        }
        // REQ-GEN-03/AC4+AC5: versions of every tool and of the application under test.
        let loaded: LoadedProject | undefined;
        if (resolved !== undefined && projectError === undefined)
          loaded = await loadProject(io.cwd, resolved).catch(() => undefined);
        const tools = await toolVersions({
          qajitsu: version,
          node: io.nodeVersion,
          project: loaded,
          ...(io.ports?.versionExec ? { exec: io.ports.versionExec } : {}),
          ...(io.ports?.playwright ? { playwright: io.ports.playwright } : {}),
        });
        // docker and appium are already checks of their own above; the others fail here when needed and missing.
        checks.push(...missingToolChecks(tools, checks));
        const app =
          loaded && io.ports
            ? await appVersions(
                loaded,
                { ...io.ports, ...(resolved ? { project: resolved } : {}) },
                {
                  online: options.online === true,
                },
              ).catch(() => [])
            : [];
        for (const line of app)
          if (!line.ok) checks.push({ name: line.name, ok: false, detail: line.detail });
        // REQ-GEN-06/AC7: with --online, the toolchain's sources answer.
        if (options.online === true && io.ports)
          checks.push(...(await checkSources(io.ports, loaded).catch(() => [])));
        // REQ-GEN-06/AC2: what qj setup would do; a tool of yours that is not compatible is information.
        const toolchain =
          loaded && io.ports
            ? await toolchainDoctor(io.ports, commandIO, loaded).catch((error: unknown) => ({
                lines: [`  · ${error instanceof Error ? error.message : String(error)}`],
                missing: [],
              }))
            : undefined;
        io.write(
          `${formatDoctor(checks)}\n\n${formatToolVersions(tools, (name) => reportedBy(name, checks))}\n`,
        );
        if (toolchain && toolchain.lines.length > 0)
          io.write(`\nToolchain (qj setup):\n${toolchain.lines.join("\n")}\n`);
        if (loaded) io.write(`\n${formatAppVersions(app)}\n`);
        let ok = checks.every((c) => c.ok);
        // REQ-GEN-11/AC3: --fix installs the missing plugins; the plugin check counts as fixed only if all installed.
        if (options.fix === true && io.ports && loaded && checks.some((c) => c.name === "plugins" && !c.ok)) {
          const result = await installMissingPlugins(
            loaded,
            { ...io.ports, ...(resolved ? { project: resolved } : {}) },
            (line) => {
              io.write(`${line}\n`);
            },
          );
          for (const f of result.failed) io.write(`✘ plugin ${f}\n`);
          const at = checks.findIndex((c) => c.name === "plugins");
          if (result.failed.length === 0 && at >= 0)
            checks.splice(at, 1, {
              name: "plugins",
              ok: true,
              detail: `installed ${result.installed.join(", ")}`,
            });
          ok = checks.every((c) => c.ok);
        }
        // REQ-GEN-06/AC9: --fix installs what doctor found missing, then the tool checks count as fixed only if setup succeeded.
        if (options.fix === true && io.ports && toolchain) {
          if (toolchain.missing.length === 0) io.write("\nNothing for qj setup to install.\n");
          else {
            io.write(`\nqj doctor --fix: qj setup --only ${toolchain.missing.join(",")}\n`);
            const code = await runSetupCommand(
              { only: toolchain.missing, ...(options.yes === true ? { yes: true } : {}) },
              commandIO,
              { ...io.ports, ...(resolved ? { project: resolved } : {}) },
              loaded,
            );
            const toolChecks = new Set([...TOOL_CHECKS, ...tools.map((t) => t.name)]);
            ok = code === 0 && checks.filter((c) => !toolChecks.has(c.name)).every((c) => c.ok);
            if (code === 0) io.write("Run qj doctor again to see the result.\n");
          }
        }
        io.setExitCode(ok ? 0 : 3);
      },
    );

  program
    .command("plan")
    .description("Analyse the fetched change and write a test plan; review it interactively")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--revise <instruction>", "write a new plan version following this instruction")
    .option("--depth <depth>", "smoke (high-risk cases), standard (high and medium) or full (every case)")
    .option(
      "--env <profile|url>",
      "environment whose pages are recorded for the planner when the code is not available",
    )
    .option("--snapshot", "record the environment's pages for the planner also when the code is available")
    .option(
      "--build",
      "start the environment and the app from the worktree to record their pages and first screen for the planner, then stop them",
    )
    .option(
      "--override-readiness <reason>",
      "plan although the readiness gate did not find the ticket READY; the reason is recorded",
    )
    .option(
      "--draft <file>",
      "take this plan draft (JSON, written by an external agent) instead of calling models; it gets every check of planning and becomes the next version for review, or is refused with its problems",
    )
    .option(
      "--analysis <file>",
      "with --draft: the analysis draft (JSON), needed when the run has no analysis yet",
    )
    .option("--draft-by <name>", "with --draft: who wrote the drafts, as journaled")
    .action(
      (
        ticket: string,
        options: {
          run?: string;
          revise?: string;
          depth?: string;
          env?: string;
          snapshot?: boolean;
          build?: boolean;
          overrideReadiness?: string;
          draft?: string;
          analysis?: string;
          draftBy?: string;
        },
      ) =>
        withPorts((ports) =>
          runPlan(ticket, { ...options, analysisDraft: options.analysis }, commandIO, ports, review),
        )(),
    );

  program
    .command("approve")
    .description("Approve and freeze a plan version (SHA-256 recorded in run.json)")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--version <n>", "plan version (default: latest)")
    .option("--confirm-open-questions", "approve although the plan has open questions")
    .option(
      "--confirm-placeholders",
      "approve although code flags expectations it cannot check (placeholders, unknown fields or selectors)",
    )
    .option("--approver <name>", "who approves (CI: the reviewer or the /qa approve author)")
    .option("--reuse-from <run>", "reuse the plan approved in this earlier run if the ticket did not change")
    .option("--person", "a person approves now, in place of the model steps of the approval flow")
    .option("--confirm-uncovered", "approve although no case covers some criteria or changed endpoints")
    .action(
      (
        ticket: string,
        options: {
          run?: string;
          version?: string;
          confirmOpenQuestions?: boolean;
          confirmPlaceholders?: boolean;
          approver?: string;
          reuseFrom?: string;
          person?: boolean;
          confirmUncovered?: boolean;
        },
      ) => withPorts((ports) => runApprove(ticket, options, commandIO, ports, review))(),
    );

  program
    .command("fetch")
    .description(
      "Fetch a ticket, its PRs/MRs, diffs and repositories at the change's commit into a new run folder",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--pr <url>", "use this GitHub pull request (repeatable)", collect, [])
    .option("--mr <url>", "use this GitLab merge request (repeatable)", collect, [])
    .option(
      "--ref <[repo=]ref>",
      "use this branch, tag or SHA, or @working-tree for uncommitted local code (repeatable)",
      collect,
      [],
    )
    .action((ticket: string, options: { pr: string[]; mr: string[]; ref: string[] }) =>
      withPorts((ports) => runFetch(ticket, options, commandIO, ports))(),
    );

  program
    .command("run")
    .description("Execute the approved plan against an environment; write results, evidence and reports")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option(
      "--env <profile|url>",
      "environment profile from .qa/envs or a URL (default: the one qj env up started for this run, else environments.default)",
    )
    .option(
      "--build",
      "build the application from the fetched worktrees (services and build in qa.project.yaml)",
    )
    .option("--keep", "keep the cases' test data and, with --build, containers and worktrees after the run")
    .option(
      "--set <service.VAR=value>",
      "with --build: override an overridable service variable (repeatable)",
      collect,
      [],
    )
    .option(
      "--cases <ids>",
      "run only these cases of the approved plan, e.g. TC-02,TC-03 (others are NOT_RUN)",
    )
    .option("--headed", "show the browser of web cases and the emulator window of mobile cases")
    .option("--slow-mo <ms>", "with --headed: wait this long before every browser action")
    .option("--step", "pause before every step and continue on Enter (terminal only)")
    .option(
      "--sequential",
      "one case at a time in plan order, across API, web and mobile (default: lanes run at the same time)",
    )
    .option("--review-specs", "a person reviews every generated spec before it runs (REQ-VER-24)")
    .option(
      "--no-author",
      "call no model: run the specs handed over with qj spec --draft; a case without one is BLOCKED (REQ-GEN-07)",
    )
    .option(
      "--external-heal <s>",
      "with --no-author: a failed web or mobile case waits this long for a heal handed over with qj heal",
    )
    .option(
      "--env-not-confirmed <reason>",
      "run although the environment is not ready for the ticket; results are marked environment not confirmed",
    )
    .option(
      "--fix-check",
      "with --build: verify a bug fix: cases marked reproduces must FAIL before the fix and PASS with it",
    )
    .action(
      (
        ticket: string,
        options: {
          run?: string;
          env?: string;
          build?: boolean;
          keep?: boolean;
          set: string[];
          fixCheck?: boolean;
          cases?: string;
          headed?: boolean;
          slowMo?: string;
          step?: boolean;
          sequential?: boolean;
          reviewSpecs?: boolean;
          envNotConfirmed?: string;
          /** `--no-author` (commander's negation: false when given). */
          author?: boolean;
          externalHeal?: string;
        },
      ) => {
        const { fixCheck, author, ...rest } = options;
        const runOptions = { ...rest, noAuthor: author === false };
        if (fixCheck === true && runOptions.noAuthor) {
          commandIO.writeError(
            "--fix-check runs a base run with the author; it does not go with --no-author.\n",
          );
          io.setExitCode(3);
          return Promise.resolve();
        }
        return withPorts((ports) =>
          fixCheck === true
            ? runFixCheck(ticket, runOptions, commandIO, ports, review)
            : runRun(ticket, { ...runOptions, user: io.user }, commandIO, ports),
        )();
      },
    );

  program
    .command("feedback")
    .description(
      "Record what a person found after a run: what a FAILED case really was, or a defect that escaped it",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--case <id>", "a FAILED case of the run")
    .option("--is <kind>", "with --case: product-bug, test-bug, environment or data")
    .option("--escaped <bug>", "a defect found later on this ticket, e.g. SHOP-512")
    .option("--note <text>", "why (masked before it is stored)")
    .action(
      (
        ticket: string,
        options: { run?: string; case?: string; is?: string; escaped?: string; note?: string },
      ) => withPorts((ports) => runFeedback(ticket, options, commandIO, ports, io.user ?? "unknown"))(),
    );

  const workflowCmd = program.command("workflow").description("The ticket's Jira workflow (REQ-FLOW)");
  workflowCmd
    .command("poll")
    .description(
      "Pick up the tickets waiting in the start status (pull mode; every workflow.pickup.interval_s)",
    )
    .option("--once", "poll once and stop")
    .action((options: { once?: boolean }) =>
      withPorts((ports) => runWorkflowPoll(options, commandIO, ports, review))(),
    );
  workflowCmd
    .command("serve")
    .description("Listen for Jira webhooks that start a ticket (push mode; needs workflow.pickup.secret)")
    .option("--host <host>", "address to listen on (default: workflow.pickup.host, 127.0.0.1)")
    .option("--port <port>", "port (default: workflow.pickup.port, 8787)")
    .action((options: { host?: string; port?: string }) =>
      withPorts((ports) => runWorkflowServe(options, commandIO, ports, review))(),
    );
  workflowCmd
    .command("sync")
    .description(
      "Post the plan waiting for approval to the ticket, act on /qj approve, revise and reject comments from the approvers group, and remind when nobody answered",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string }) =>
      withPorts((ports) => runWorkflowSync(ticket, options, commandIO, ports, review))(),
    );

  program
    .command("review-spec")
    .description(
      "Read the generated specs that wait for a person, and accept one or send it back to the author",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--case <id>", "the case whose spec to show or decide on")
    .option("--accept", "accept the spec as it is now; qj run runs it")
    .option("--send-back <reason>", "send the spec back; the author writes it again once with this reason")
    .action((ticket: string, options: { run?: string; case?: string; accept?: boolean; sendBack?: string }) =>
      withPorts((ports) => runReviewSpec(ticket, options, commandIO, ports, io.user ?? "unknown"))(),
    );

  program
    .command("test")
    .description("The whole flow in one command: fetch, plan with review, run and publish after the preview")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--pr <url>", "use this GitHub pull request (repeatable)", collect, [])
    .option("--mr <url>", "use this GitLab merge request (repeatable)", collect, [])
    .option(
      "--ref <[repo=]ref>",
      "use this branch, tag or SHA, or @working-tree for uncommitted local code (repeatable)",
      collect,
      [],
    )
    .option(
      "--env <profile|url>",
      "environment profile from .qa/envs or a URL (default: environments.default)",
    )
    .option("--build", "build the application from the fetched worktrees")
    .option("--keep", "keep the cases' test data and, with --build, containers and worktrees after the run")
    .option(
      "--set <service.VAR=value>",
      "with --build: override an overridable service variable",
      collect,
      [],
    )
    .option("--dry-run", "stop after the run; do not publish")
    .action(
      (
        ticket: string,
        options: {
          pr: string[];
          mr: string[];
          ref: string[];
          env?: string;
          build?: boolean;
          keep?: boolean;
          set: string[];
          dryRun?: boolean;
        },
      ) =>
        withPorts((ports) =>
          runTest(ticket, options, commandIO, ports, { review, compressVideo: io.compressVideo }),
        )(),
    );

  const explore = program
    .command("explore")
    .description(
      "Exploratory session: an agent explores the app towards a goal; observations and a review report, no statuses",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--goal <text>", 'what to explore, e.g. "checkout around the terms change"')
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option(
      "--env <profile|url>",
      "environment profile from .qa/envs or a URL (default: the one qj env up started for this run, else environments.default)",
    )
    .option("--time-box <minutes>", "stop after this many minutes (default 10)")
    .option("--max-steps <n>", "stop after this many actions (default 40)")
    .option("--headed", "show the browser or the emulator while the agent explores")
    .option("--mobile", "explore the app of the project's mobile section on its first device")
    .option(
      "--build",
      "with --mobile: the app may be built from the analysed branch (runs the branch's code)",
    )
    .option(
      "--cli <tool>",
      "explore this command-line tool of explore.cli in a sandbox instead of the application",
    )
    .option("--slow-mo <ms>", "wait this many ms before every action, to follow it")
    .option(
      "--check <item>",
      "one item of the goal's checklist; every item ends up done with its actions or not done with the reason (repeatable)",
      collect,
      [],
    )
    .action(
      (
        ticket: string,
        options: {
          goal: string;
          check: string[];
          run?: string;
          env?: string;
          timeBox?: string;
          maxSteps?: string;
          headed?: boolean;
          slowMo?: string;
          cli?: string;
          mobile?: boolean;
          build?: boolean;
        },
      ) => withPorts((ports) => runExplore(ticket, options, commandIO, ports))(),
    );
  explore
    .command("review")
    .description(
      "Accept or reject what exploratory sessions found, before the plan is written (the planner sees only accepted items)",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--session <id>", "one session, e.g. S01 (needed with --accept and --reject)")
    .option("--accept <items>", "items to accept, e.g. O1,C2")
    .option("--reject <items>", "items to reject, e.g. F1")
    .option("--note <text>", "why, kept with the decisions")
    .option("--keep <items>", "accepted observations or findings to keep in the knowledge base, e.g. O1")
    .action(
      (
        ticket: string,
        options: {
          run?: string;
          session?: string;
          accept?: string;
          reject?: string;
          note?: string;
          keep?: string;
        },
      ) => withPorts((ports) => runExploreReview(ticket, { ...options, user: io.user }, commandIO, ports))(),
    );
  explore
    .command("promote")
    .description("Turn an observation into a draft case in a new plan version (runs only after approval)")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .requiredOption("--session <id>", "exploratory session, e.g. S01")
    .requiredOption("--observation <id>", "observation, e.g. O1")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { session: string; observation: string; run?: string }) =>
      withPorts((ports) => runExplorePromote(ticket, options, commandIO, ports))(),
    );
  explore
    .command("bug")
    .description(
      "Report an observation as a bug: similar open bugs first, creates or links after confirmation (REQ-WEB-14/AC3)",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .requiredOption("--session <id>", "exploratory session, e.g. S01")
    .requiredOption("--observation <id>", "observation, e.g. O1")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--link <key>", "link the ticket to this existing bug instead of creating one")
    .option("--yes", "create without asking when no similar open bug is found")
    .option("--force-new", "with --yes: create even when similar open bugs exist")
    .action((ticket: string, options: ExploreBugOptions) =>
      withPorts((ports) => runExploreBug(ticket, options, commandIO, ports, io.user ?? "unknown"))(),
    );

  // REQ-GEN-10: QAJitsu, Ollama and Chroma as one Compose stack, every image and model pinned by digest.
  const stack = program.command("stack").description("Run QAJitsu with local models as one Compose stack");
  stack
    .command("init")
    .description(
      "Write compose.yaml (QAJitsu, Ollama, Chroma when needed) and set models.roles to its models",
    )
    .option("--engine <engine>", "docker or podman (default: the one this machine has)")
    .option("--preset <preset>", "models per role: small, local or hybrid (default: local)")
    .option(
      "--model <role=name>",
      "the Ollama model of a role, optionally name@sha256:... (repeatable)",
      collect,
      [],
    )
    .option("--gpu <gpu>", "GPU for Ollama: none, nvidia or amd (default: none)")
    .option("--ollama-port <port>", "Ollama's port on 127.0.0.1 (default: 11434)")
    .option("--chroma-port <port>", "Chroma's port on 127.0.0.1 (default: 8000)")
    .option(
      "--volume <name=path>",
      "ollama, chroma or home: a volume name or a host path (repeatable)",
      collect,
      [],
    )
    .option("--image <ref@sha256:...>", "the QAJitsu image by digest (default: this version's release image)")
    .option("--yes", "do not ask; use the flags and defaults")
    .option("--force", "replace an existing compose.yaml")
    .action((options: StackInitOptions) =>
      withPorts((ports) =>
        runStackInit(options, commandIO, {
          fetch: ports.fetch,
          versionExec: ports.versionExec ?? execVersion,
          project: ports.project,
        }),
      )(),
    );
  stack
    .command("pull")
    .description("Pull models into Ollama and check their digests (the stack's models step)")
    .requiredOption("--ollama <url>", "the Ollama server, e.g. http://ollama:11434")
    .argument("<models...>", "name:tag@sha256:<digest>")
    .action(async (models: string[], options: { ollama: string }) => {
      // Runs inside the stack's models container, where there is no project.
      if (!io.ports) {
        io.writeError("Runtime ports are not configured.\n");
        io.setExitCode(3);
        return;
      }
      io.setExitCode(
        await runStackPull({ ollama: options.ollama, models }, commandIO, { fetch: io.ports.fetch }),
      );
    });

  const env = program.command("env").description("Check, render or start the environment");
  env
    .command("check")
    .description("List every missing or invalid variable of the environment and --build configuration")
    .option("--env <profile>", "environment profile (default: build.profile or environments.default)")
    .action((options: { env?: string }) => withPorts((ports) => runEnvCheck(options, commandIO, ports))());
  env
    .command("render")
    .description("Recreate the per-service .env files of a run (0600; removed by clean)")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string }) =>
      withPorts((ports) => runEnvRender(ticket, options, commandIO, ports))(),
    );

  env
    .command("up")
    .description("Start the application from a fetched run's worktree, without agents or tests")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--set <service.VAR=value>", "override an overridable service variable (repeatable)", collect, [])
    .option("--detach", "leave the containers running; remove them with qajitsu clean")
    .action((ticket: string, options: { run?: string; set: string[]; detach?: boolean }) =>
      withPorts((ports) => runEnvUp(ticket, options, commandIO, ports))(),
    );

  program
    .command("runs")
    .description("List the runs of a ticket")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--keep <id>", "mark a run keep: retention never removes it or its evidence")
    .option("--unkeep <id>", "let a run follow the retention policy again")
    .action((ticket: string, options: { keep?: string; unkeep?: string }) =>
      withPorts((ports) => runRuns(ticket, commandIO, ports, options))(),
    );

  program
    .command("console")
    .description("The local web console: projects, tickets, runs, plans, reports and evidence, on 127.0.0.1")
    .option("--port <n>", "port to listen on (default: a free one)")
    .option("--signin-url", "print a one-time sign-in link (60 s) for the console already running")
    .option(
      "--max-jobs <n>",
      "jobs this machine runs at once from the console (default 6; two drive a browser)",
    )
    .option("--team <file>", "a team console: OIDC sign-in and roles per project from this file (REQ-WEB-17)")
    .action(async (options: { port?: string; signinUrl?: boolean; maxJobs?: string; team?: string }) => {
      io.setExitCode(io.ports ? await runConsole(options, commandIO, io.ports, io.user ?? "unknown") : 3);
    });

  program
    .command("budget")
    .description("Spend against the ticket and month budgets, the most expensive tickets and cases")
    .option("--month <YYYY-MM>", "calendar month in budget.time_zone (default: this month)")
    .option("--ticket <key>", "break one ticket down per version, case, shared stage, role and model")
    .option("--json", "machine-readable output")
    .option("--rebuild", "regenerate the spend ledger from the run journals")
    .action((options: { month?: string; ticket?: string; json?: boolean; rebuild?: boolean }) =>
      withPorts((ports) => runBudget(options, commandIO, ports))(),
    );

  program
    .command("status")
    .description(
      "Project readiness, default environment, knowledge base and work in progress with the next command",
    )
    .option("--all", "every project")
    .option("--rebuild", "rebuild context.json from the run folders")
    .action(async (options: { all?: boolean; rebuild?: boolean }) => {
      // --all needs no active project: it walks every registered one (REQ-PRJ-05/AC5).
      if (options.all === true && io.ports) {
        io.setExitCode(await runStatus(options, commandIO, io.ports));
        return;
      }
      await withPorts((ports) => runStatus(options, commandIO, ports))();
    });

  // REQ-CTX-21/AC2: local requirements, for a project that takes tickets from files.
  const ticket = program
    .command("ticket")
    .description("Local requirements for a project without a ticket system");
  ticket
    .command("new")
    .description("Write a local requirement <tickets_dir>/<KEY>.md from a template (jira.type: file)")
    .argument("<key>", "the ticket key, e.g. SHOP-482")
    .requiredOption("--title <summary>", "the requirement's summary, one line")
    .action((key: string, options: { title: string }) =>
      withPorts((ports) => runTicketNew(key, options, commandIO, ports))(),
    );

  program
    .command("note")
    .description("Attach a note to a ticket; status shows it next to the ticket's open work")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .argument("<text...>", "the note (quotes not needed)")
    .action((ticket: string, text: string[]) =>
      withPorts((ports) => runNote(ticket, text.join(" "), commandIO, ports, io.user ?? "unknown"))(),
    );

  program
    .command("resume")
    .description(
      "Continue a run from its last checkpoint (stops at human approval and publish); without a ticket, list resumable work",
    )
    .argument("[ticket]", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--env <profile|url>", "environment for the run stage")
    .option("--build", "build the environment for the run stage")
    .action((ticket: string | undefined, options: { run?: string; env?: string; build?: boolean }) =>
      withPorts((ports) =>
        ticket === undefined
          ? runResumable(commandIO, ports)
          : runResume(ticket, options, commandIO, ports, (stage, runId) =>
              stage === "plan"
                ? runPlan(ticket, { run: runId }, commandIO, ports, review)
                : runRun(ticket, { run: runId, env: options.env, build: options.build }, commandIO, ports),
            ),
      )(),
    );

  program
    .command("clean")
    .description(
      "Remove containers, volumes, networks, worktrees and .env files of a run (artifacts stay); --project applies retention to the whole project",
    )
    .argument("[ticket]", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--all", "every run of the ticket")
    .option(
      "--project",
      "retention (cleanup.keep_last, max_age_days) for all runs and git mirrors of the project",
    )
    .option("--dry-run", "with --project: only list what would be removed")
    .action(
      (
        ticket: string | undefined,
        options: { run?: string; all?: boolean; project?: boolean; dryRun?: boolean },
      ) => withPorts((ports) => runClean(ticket, options, commandIO, ports))(),
    );

  program
    .command("work")
    .description("Manage the open work of a ticket")
    .command("reset")
    .description("Close the ticket's open work so the next fetch starts a new run; --delete removes its runs")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--delete", "also remove the ticket's runs (except runs marked keep)")
    .action((ticket: string, options: { delete?: boolean }) =>
      withPorts((ports) => runWorkReset(ticket, options, commandIO, ports))(),
    );

  program
    .command("bench")
    .description("Benchmark a model on the seeded-bug cases (real model calls; never in PR CI)")
    .requiredOption("--model <ref>", "model reference <provider>/<model>")
    .option("--role <role>", "only this role uses the model (default: every role)")
    .option("--cases <file>", "benchmark cases (default: .qa/bench.yaml)")
    .option("--out <dir>", "where the JSON report goes (default: the project's exports/bench-results)")
    .option(
      "--knowledge <mode>",
      "on (default), off, or compare: every case without and with the knowledge base",
    )
    .option(
      "--context <policies>",
      "every case once per context policy, e.g. default,compact,range=16000,compact+range=8000",
    )
    .action(
      (options: {
        model: string;
        role?: string;
        cases?: string;
        out?: string;
        knowledge?: string;
        context?: string;
      }) => withPorts((ports) => runBench(options, commandIO, ports, review))(),
    );

  const data = program.command("data").description("Test data of the cases (REQ-EXEC-53)");
  data
    .command("clean")
    .description("Remove the test data crashed or kept runs left in an environment, by marker")
    .argument("[ticket]", "Jira key, e.g. SHOP-482: every run of the ticket")
    .option("--run <id>", "only this run of the ticket")
    .option("--all", "everything QAJitsu created (marker qj-)")
    .option("--env <profile>", "environment profile from .qa/envs (default: environments.default)")
    .action((ticket: string | undefined, options: { run?: string; all?: boolean; env?: string }) =>
      withPorts((ports) => runDataClean(ticket, options, commandIO, ports))(),
    );

  const audit = program.command("audit").description("Audit log and audit trail tools");
  audit
    .command("collect")
    .description(
      "Collect the audit a run sent to the provider's batch API; its PASSED wait as NEEDS_REVIEW until then",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--wait", "wait until the batch is answered")
    .option("--interval <seconds>", "with --wait: how often to ask (default 60)")
    .option("--timeout <seconds>", "with --wait: how long to wait at most (default 86400)")
    .action(
      (ticket: string, options: { run?: string; wait?: boolean; interval?: string; timeout?: string }) =>
        withPorts((ports) => runAuditCollect(ticket, options, commandIO, ports))(),
    );
  audit
    .command("verify")
    .description("Check the hash chain of run journals (also archived ones)")
    .argument("[ticket]", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--all", "every run of the ticket")
    .option("--file <journal>", "verify this journal file instead")
    .action((ticket: string | undefined, options: { run?: string; all?: boolean; file?: string }) =>
      withPorts((ports) => runAuditVerify(ticket, options, commandIO, ports))(),
    );
  audit
    .command("trail")
    .description("List everything that influenced the verdict of a run, with hashes, and what is missing")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string }) =>
      withPorts((ports) => runAuditTrail(ticket, options, commandIO, ports))(),
    );
  audit
    .command("export")
    .description(
      "Export the audit trail of a run as one zip for an external auditor, readable without QAJitsu",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--out <file>", "zip to write (default: the project's exports folder)")
    .action((ticket: string, options: { run?: string; out?: string }) =>
      withPorts((ports) => runAuditExport(ticket, options, commandIO, ports))(),
    );
  audit
    .command("certify")
    .description("Issue the signed certificate of a run from its complete audit trail, without publishing")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string }) =>
      withPorts((ports) => runCertify(ticket, options, commandIO, ports))(),
    );
  audit
    .command("archive")
    .description(
      "Keep a certified run in the configured write-once storage (S3 Object Lock), e.g. after it was unreachable",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string }) =>
      withPorts((ports) => runAuditArchive(ticket, options, commandIO, ports))(),
    );
  audit
    .command("timestamp")
    .description(
      "Timestamp a run's certificate at the configured TSA (RFC 3161), e.g. after the TSA was unreachable",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string }) =>
      withPorts((ports) => runAuditTimestamp(ticket, options, commandIO, ports))(),
    );
  audit
    .command("keygen")
    .description("Create an Ed25519 key for signing certificates; the public key goes to .qa/keys/")
    .action(() => withPorts((ports) => runKeygen(commandIO, ports))());

  program
    .command("reproduce")
    .description(
      "Run a certified run again without agents and compare every case (same, different, not reproducible)",
    )
    .argument("<path>", "certified run folder or audit export zip")
    .option("--env <profile|url>", "environment to run against (default: environments.default)")
    .option("--build", "build the application from the code at the certified commits")
    .option(
      "--key <file>",
      "trusted public key (PEM); repeat for rotated keys",
      (v: string, all: string[]) => [...all, v],
      [] as string[],
    )
    .action((path: string, options: { env?: string; build?: boolean; key: string[] }) =>
      withPorts((ports) => runReproduce(path, { ...options, user: io.user }, commandIO, ports))(),
    );

  program
    .command("verify-report")
    .description("Check the certificate of a run folder or audit export: signature, Merkle root, every file")
    .argument("<path>", "run folder or audit export zip")
    .option(
      "--key <file>",
      "trusted public key (PEM); repeat for rotated keys",
      (v: string, all: string[]) => [...all, v],
      [] as string[],
    )
    .option(
      "--tsa-ca <file>",
      "trusted CA certificate of the time-stamping authority (PEM or DER); repeatable",
      (v: string, all: string[]) => [...all, v],
      [] as string[],
    )
    .action(async (path: string, options: { key: string[]; tsaCa: string[] }) => {
      if (!io.ports) return withPorts(() => Promise.resolve(3))();
      // Inside a project its .qa/keys are trusted too; outside one, only --key.
      const project = await resolveProject(qajitsuHome(io.ports.env, io.ports.home), {
        flag: program.opts<{ project?: string }>().project,
        env: io.ports.env["QAJITSU_PROJECT"],
      }).catch(() => undefined);
      io.setExitCode(
        await runVerifyReport(path, options, commandIO, { ...io.ports, ...(project ? { project } : {}) }),
      );
    });

  program
    .command("telemetry")
    .description("OpenTelemetry tools")
    .command("export")
    .description("Send journal events not exported yet as OTLP traces, logs and metrics")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string }) =>
      withPorts((ports) => runTelemetryExport(ticket, options, commandIO, ports))(),
    );

  program
    .command("metrics")
    .description("Metrics over every run (Prometheus text or JSON) for dashboards and alerts")
    .option("--format <format>", "prometheus (default) or json")
    .option("--out <file>", "write to a file atomically, e.g. for the node_exporter textfile collector")
    .action((options: { format?: string; out?: string }) =>
      withPorts((ports) => runMetrics(options, commandIO, ports))(),
    );

  program
    .command("export")
    .description("Write pipeline artifacts of a run: report.html, junit.xml, matrix and the evidence zip")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option(
      "--out <dir>",
      "artifact folder, e.g. qa-artifacts (default: the project's exports/<TICKET>/<RUN>)",
    )
    .action((ticket: string, options: { run?: string; out?: string }) =>
      withPorts((ports) => runExport(ticket, options, commandIO, ports))(),
    );

  const ci = program.command("ci").description("Pipeline helpers (GitHub Actions, GitLab CI, Jenkins)");
  ci.command("detect")
    .description(
      "Work out the trigger: labelled PR/MR, /qa comment, manual run or Jira; writes $GITHUB_OUTPUT",
    )
    .option("--label <name>", "PR/MR label that starts QAJitsu", "qa-agent")
    .option("--paths <glob...>", "only when a changed file matches one of these globs")
    .option("--format <format>", "json (default) or env (shell-safe export lines)")
    .action((options: { label?: string; paths?: string[]; format?: string }) =>
      withPorts((ports) => runCiDetect(options, commandIO, ports))(),
    );
  ci.command("comment")
    .description("Post the plan or the results to the PR/MR (one updatable comment) and set the status check")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .requiredOption("--change <url>", "PR/MR URL")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string; change: string }) =>
      withPorts((ports) => runCiComment(ticket, options, commandIO, ports))(),
    );
  ci.command("publish-plan")
    .description("Post the latest plan version to the Jira ticket (one updatable comment)")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string }) =>
      withPorts((ports) => runCiPublishPlan(ticket, options, commandIO, ports))(),
    );

  program
    .command("map")
    .description(
      "Application map over every run: tested and never-tested screens and endpoints (map.json, map.html)",
    )
    .option("--out <dir>", "output folder (default: the project's exports/qa-map)")
    .option("--openapi <file>", "OpenAPI document of the known endpoints (default: from the newest worktree)")
    .action((options: { out?: string; openapi?: string }) =>
      withPorts((ports) => runMap(options, commandIO, ports))(),
    );

  program
    .command("gc")
    .description("Apply retention (cleanup.keep_last, cleanup.max_age_days) to every ticket")
    .option("--dry-run", "only list the runs that would be removed")
    .action((options: { dryRun?: boolean }) => withPorts((ports) => runGc(options, commandIO, ports))());

  program
    .command("publish")
    .description("Publish the results comment and attachments to the ticket after a confirmed preview")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--auto-publish", "skip the preview (CI); recorded in run.json")
    .action((ticket: string, options: { run?: string; autoPublish?: boolean }) =>
      withPorts((ports) =>
        runPublish(ticket, options, commandIO, ports, io.user ?? "unknown", io.compressVideo),
      )(),
    );

  const baseline = program.command("baseline").description("Visual regression baselines in .qa/baselines/");
  baseline
    .command("accept")
    .description(
      "Make screenshots of a run the approved baselines (screenshots without one; changed ones on request)",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--cases <ids>", "comma-separated case ids (default: every case)")
    .option(
      "--include-failed",
      "also accept screenshots that differ from their baseline (an intended change)",
    )
    .option("--key <key>", "only this screenshot, by its baseline key (TC-01/S2-name.browser-viewport)")
    .option("--yes", "do not ask for confirmation")
    .action(
      (
        ticket: string,
        options: { run?: string; cases?: string; includeFailed?: boolean; key?: string; yes?: boolean },
      ) => withPorts((ports) => runBaselineAccept(ticket, options, commandIO, ports, io.user ?? "unknown"))(),
    );

  program
    .command("release")
    .description(
      "Release readiness over every ticket of a fix version or sprint, from each ticket's latest executed run",
    )
    .argument("<name>", "fix version, e.g. 2.4.0 (a sprint name with --sprint)")
    .option("--sprint", "the name is a sprint, not a fix version")
    .option("--publish <ticket>", "post the report as a comment on this ticket after a preview")
    .option("--yes", "publish without asking")
    .action((name: string, options: ReleaseOptions) =>
      withPorts((ports) => runRelease(name, options, commandIO, ports))(),
    );

  program
    .command("heal")
    .description(
      "Hand a healed spec to a run that waits for one (--external-heal); only selectors and waits may change (REQ-GEN-07)",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .requiredOption("--case <id>", "the case the run waits to heal, e.g. TC-01")
    .requiredOption("--draft <file>", "the healed spec (TypeScript)")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--draft-by <name>", "who wrote the heal, as journaled")
    .action((ticket: string, options: { case: string; draft: string; run?: string; draftBy?: string }) =>
      withPorts((ports) => runHealDraft(ticket, options, commandIO, ports))(),
    );

  program
    .command("spec")
    .description(
      "Hand over a spec written by an external agent for a case of the approved plan; it gets the author's checks (REQ-GEN-07)",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .requiredOption("--case <id>", "the case of the approved plan, e.g. TC-01")
    .requiredOption("--draft <file>", "the spec (TypeScript), as the author would write it")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--draft-by <name>", "who wrote the spec, as journaled")
    .action((ticket: string, options: { case: string; draft: string; run?: string; draftBy?: string }) =>
      withPorts((ports) => runSpecDraft(ticket, options, commandIO, ports))(),
    );

  program
    .command("cancel")
    .description(
      "Cancel a running run: the case in progress stops, the rest is NOT_RUN, nothing is published",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--wait <s>", "seconds to wait for the run to stop before SIGTERM (default 60)")
    .option("--no-wait", "only ask the run to stop")
    .action((ticket: string, options: { run?: string; wait?: string | boolean }) =>
      withPorts((ports) =>
        runCancel(
          ticket,
          {
            run: options.run,
            ...(typeof options.wait === "string" ? { wait: options.wait } : {}),
            noWait: options.wait === false,
          },
          commandIO,
          ports,
          io.user ?? "unknown",
        ),
      )(),
    );

  program
    .command("answer")
    .description("Answer a manual step a running 'qj run' waits for (CI or another terminal)")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .argument("<case>", "case id, e.g. TC-02")
    .argument("<step>", "step id, e.g. S3")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--passed", "the step behaved as the plan expects")
    .option("--failed", "the step did not behave as the plan expects")
    .option("--note <text>", "what you observed (codes and secrets are masked)")
    .option("--file <path>", "a screenshot or file to attach as evidence")
    .action(
      (
        ticket: string,
        caseId: string,
        stepId: string,
        options: { run?: string; passed?: boolean; failed?: boolean; note?: string; file?: string },
      ) =>
        withPorts((ports) =>
          runAnswer(ticket, caseId, stepId, options, commandIO, ports, io.user ?? "unknown"),
        )(),
    );

  program
    .command("bug")
    .description(
      "Report FAILED cases as bugs: shows similar open bugs first, creates or links after confirmation",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--cases <ids>", "comma-separated FAILED case ids (default: every FAILED case)")
    .option("--link <key>", "link the failure to this existing bug instead of creating one (one case)")
    .option("--yes", "create without asking when no similar open bug is found")
    .option("--force-new", "with --yes: create even when similar open bugs exist")
    .action((ticket: string, options: BugOptions) =>
      withPorts((ports) => runBug(ticket, options, commandIO, ports, io.user ?? "unknown"))(),
    );

  program
    .command("promote")
    .description("Propose the run's PASSED cases as a pull/merge request to the project's tests repository")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--cases <ids>", "comma-separated case ids, e.g. TC-01,TC-03 (default: every PASSED case)")
    .option("--repo <alias>", "the tests repository when the project has several")
    .option("--dry-run", "write the pack to the project's exports; push nothing")
    .option("--yes", "push and open the pull request without asking")
    .action((ticket: string, options: PromoteOptions) =>
      withPorts((ports) => runPromote(ticket, options, commandIO, ports, io.user ?? "unknown"))(),
    );

  program
    .command("evidence")
    .description("Show statuses, failed assertions, evidence files and cURL commands of a run")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option("--failed", "only cases that did not pass")
    .option("--case <id>", "only this case")
    .option("--trace <case>", "open the Playwright trace of a case")
    .option("--no-open", "print only, do not open the report, videos or traces")
    .option("--serve", "serve the report and evidence on localhost until Ctrl+C")
    .option("--port <n>", "with --serve: port (default: a free one)")
    .action(
      (
        ticket: string,
        options: {
          run?: string;
          failed?: boolean;
          case?: string;
          trace?: string;
          open?: boolean;
          serve?: boolean;
          port?: string;
        },
      ) =>
        withPorts((ports) =>
          options.serve === true
            ? runEvidenceServe(ticket, options, commandIO, ports)
            : runEvidence(ticket, options, commandIO, ports, {
                ...(io.openFile ? { openFile: io.openFile } : {}),
                ...(io.openTrace ? { openTrace: io.openTrace } : {}),
              }),
        )(),
    );

  program
    .command("regression")
    .description("Run the promoted regression packs of the tests repository again, without agents or models")
    .option(
      "--env <profile|url>",
      "environment profile from .qa/envs or a URL (default: environments.default)",
    )
    .option("--packs <tickets>", "only the packs of these tickets, e.g. SHOP-482,SHOP-490")
    .option("--from <dir>", "a folder with packs instead of the tests repository")
    .option("--ref <ref>", "branch, tag or commit of the tests repository (default: its default_ref)")
    .option("--publish <ticket>", "post the report as a comment on this ticket after a preview")
    .option("--yes", "publish without asking")
    .action((options: RegressionOptions) =>
      withPorts((ports) => runRegression({ ...options, user: io.user }, commandIO, ports))(),
    );

  program
    .command("retest")
    .description(
      "Run every case that FAILED again on the version installed or deployed now: fixed, still failing or returned (no models)",
    )
    .option("--tickets <keys>", "only the failures of these tickets, e.g. SHOP-482,SHOP-490")
    .option(
      "--env <profile|url>",
      "environment profile from .qa/envs or a URL (default: environments.default)",
    )
    .action((options: RetestOptions) =>
      withPorts((ports) => runRetest({ ...options, user: io.user }, commandIO, ports))(),
    );

  program
    .command("release-check")
    .description(
      "Check the package of a mobile release: clean build, signature, permissions, addresses, backup, start, links (no models)",
    )
    .option("--build", "build it from a clean checkout; this runs the repository's code on this machine")
    .option("--apk <file>", "check this file instead of mobile.android.release.app")
    .option(
      "--ref <ref>",
      "branch, tag, commit or @working-tree to build (default: the repository's default_ref)",
    )
    .action((options: ReleaseCheckOptions) =>
      withPorts((ports) => runReleaseCheck(options, commandIO, ports))(),
    );

  program
    .command("watch")
    .description(
      "Open a run's live view in the running console: cases, current step, latest screen (a one-time sign-in address)",
    )
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .action((ticket: string, options: { run?: string }) =>
      withPorts((ports) => runWatch(ticket, options, commandIO, ports))(),
    );

  program
    .command("pull")
    .description("Download the evidence zip of a run (e.g. from CI) from the ticket and verify it")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .requiredOption("--run <id>", "run id")
    .action((ticket: string, options: { run: string }) =>
      withPorts((ports) => runPull(ticket, options.run, commandIO, ports))(),
    );

  program
    .command("logs")
    .description("Show the structured event log of a run")
    .argument("<ticket>", "Jira key, e.g. SHOP-482")
    .option("--run <id>", "run id (default: latest run of the ticket)")
    .option(
      "--follow",
      "keep printing new events while the run is running or another qj command (explore, env up) holds it",
    )
    .option("--stage <stage>", "only this stage, e.g. run or plan")
    .option("--agent <role>", "only this agent, e.g. planner")
    .option("--case <id>", "only events of this case")
    .action(
      (
        ticket: string,
        options: { run?: string; follow?: boolean; stage?: string; agent?: string; case?: string },
      ) => withPorts((ports) => runLogs(ticket, options, commandIO, ports))(),
    );

  // A group command alone says which subcommands exist (exploratory testing F4); before, it printed help and exited 3
  // without saying what was missing. `projects` lists by default and `explore` runs its own session.
  for (const group of program.commands)
    if (group.commands.length > 0 && !["projects", "explore"].includes(group.name()))
      group.allowExcessArguments(true).action((_options: unknown, command: Command) => {
        const names = group.commands.map((c) => c.name()).filter((n) => n !== "help");
        const [unknown] = command.args;
        io.writeError(
          unknown === undefined
            ? `error: '${group.name()}' needs a command: ${names.join(", ")}\n\n${group.helpInformation()}`
            : `error: unknown command '${unknown}' for '${group.name()}'; it has: ${names.join(", ")}\n`,
        );
        io.setExitCode(3);
      });
  return program;
}
