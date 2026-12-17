import { dirname } from "node:path";
import { createOidcClient, loadTeamConfig, type OidcClient, type TeamConfig } from "../console/team.js";
import { startConsoleNotifications } from "../console/notify-loop.js";
import { listProjects, projectPaths, QajitsuError, qajitsuHome, type ResolvedProject } from "@qajitsu/core";
import type { RuntimePorts } from "../adapters.js";
import { createSigninToken, readConsoleInfo, signinUrl } from "../console/signin.js";
import {
  startConsole,
  type ActionResult,
  type ActionTarget,
  type ConsoleActions,
} from "../console/server.js";
import type { ModelPorts } from "../session.js";
import type { CommandIO } from "./fetch.js";
import { runAnswer } from "./manual.js";
import { applyPlanEdit, planFlagsForReview, runApprove, runPlan } from "./plan.js";
import type { RunPorts } from "./run.js";

/**
 * The console's buttons (REQ-WEB-01/AC3, REQ-WEB-07/AC3): approve, revise and edit run `qj approve`, `qj plan
 * --revise` and the plan edit of `qj plan` on the project the run belongs to, with their rules (confirmations, the
 * project's whole approval flow with its model steps, the plan checks), as the person who started the console, one at
 * a time per run. What they print is the answer.
 *
 * @param ports - The command's ports.
 * @param user - The person approving (as `qj approve` records it).
 */
export function consoleActions(ports: RuntimePorts & ModelPorts, user: string): ConsoleActions {
  const on = async (
    target: ActionTarget,
    run: (io: CommandIO, ports: RuntimePorts & ModelPorts) => Promise<number>,
  ): Promise<ActionResult> => {
    const home = qajitsuHome(ports.env, ports.home);
    const record = (await listProjects(home)).find((p) => p.slug === target.slug);
    if (!record) return { ok: false, output: `No project ${target.slug}.` };
    const project: ResolvedProject = {
      slug: record.slug,
      record,
      paths: projectPaths(home, record.slug),
      via: "console",
    };
    let output = "";
    const io: CommandIO = {
      write: (t) => (output += t),
      writeError: (t) => (output += t),
      cwd: dirname(record.qa_dir),
    };
    const code = await run(io, { ...ports, project });
    return { ok: code === 0, output };
  };
  // One action at a time per run: an edit and an approval never race on the same plan.
  const queues = new Map<string, Promise<unknown>>();
  const serial = (target: ActionTarget, work: () => Promise<ActionResult>): Promise<ActionResult> => {
    const key = `${target.slug}/${target.ticket}/${target.runId}`;
    const next = (queues.get(key) ?? Promise.resolve()).then(work, work);
    queues.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  };
  return {
    flags: async (target, version) => {
      let flags: string[] = [];
      const result = await on(target, async (io, p) => {
        flags = await planFlagsForReview(target.ticket, { run: target.runId, version }, io, p);
        return 0;
      });
      if (!result.ok) throw new QajitsuError("PLAN_FLAGS_UNKNOWN", result.output);
      return flags;
    },
    approve: (target, o) =>
      serial(target, () =>
        on(target, (io, p) =>
          runApprove(
            target.ticket,
            {
              run: target.runId,
              version: String(o.version),
              confirmUncovered: o.confirmUncovered,
              confirmPlaceholders: o.confirmPlaceholders,
              confirmOpenQuestions: o.confirmOpenQuestions,
            },
            io,
            p,
            { user: target.user ?? user },
          ),
        ),
      ),
    revise: (target, instruction) =>
      serial(target, () =>
        on(target, (io, p) =>
          runPlan(target.ticket, { run: target.runId, revise: instruction }, io, p, {
            user: target.user ?? user,
          }),
        ),
      ),
    edit: (target, text) =>
      serial(target, () =>
        on(target, (io, p) =>
          applyPlanEdit(target.ticket, { run: target.runId, text }, io, p, { user: target.user ?? user }),
        ),
      ),
    answer: (target, step) =>
      on(target, (io, p) =>
        runAnswer(
          target.ticket,
          step.caseId,
          step.stepId,
          {
            run: target.runId,
            passed: step.outcome === "passed",
            failed: step.outcome === "failed",
            note: step.note,
          },
          io,
          p,
          target.user ?? user,
        ),
      ),
  };
}

/** Whether a process with this pid runs (signal 0 only asks). */
const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH: gone. EPERM: a process of another user holds the pid, which is never this user's console.
    return false;
  }
};

/**
 * `qajitsu console --signin-url`: a fresh one-time sign-in link for the console already running on this machine
 * (ADR-0020), valid for 60 seconds, for a second browser, `qj watch` or the console's self-test.
 *
 * @returns 0 with the link printed, 3 when no console runs.
 */
async function printSigninUrl(io: CommandIO, ports: RuntimePorts): Promise<number> {
  const home = qajitsuHome(ports.env, ports.home);
  const info = await readConsoleInfo(home);
  if (info === undefined || !processAlive(info.pid)) {
    io.writeError("No QAJitsu console is running on this machine; start one with 'qj console'.\n");
    return 3;
  }
  io.write(`${signinUrl(info, await createSigninToken(home, new Date(), info))}\n`);
  return 0;
}

/**
 * `qajitsu console [--port <n>]`: the local web console over every registered project (REQ-WEB-01), on 127.0.0.1
 * until Ctrl+C. The printed address carries a one-time token: only the browser that opens it is let in. Its buttons
 * approve, revise and edit plans as the person who started it.
 *
 * @returns 0 after Ctrl+C, 3 on errors.
 */
export async function runConsole(
  options: {
    readonly port?: string | undefined;
    readonly signinUrl?: boolean | undefined;
    readonly maxJobs?: string | undefined;
    /** A team configuration (REQ-WEB-17, ADR-0023). */
    readonly team?: string | undefined;
  },
  io: CommandIO,
  ports: RuntimePorts & ModelPorts & Pick<RunPorts, "signals">,
  user = "unknown",
): Promise<number> {
  if (options.signinUrl === true) return printSigninUrl(io, ports);
  const signals = ports.signals ?? process;
  let stop: () => void = () => undefined;
  const onSignal = (): void => {
    stop();
  };
  try {
    const port = options.port === undefined ? 0 : Number(options.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      io.writeError("--port must be a port number.\n");
      return 3;
    }
    const maxJobs = options.maxJobs === undefined ? undefined : Number(options.maxJobs);
    if (maxJobs !== undefined && (!Number.isInteger(maxJobs) || maxJobs < 1 || maxJobs > 50)) {
      io.writeError("--max-jobs must be a number from 1 to 50.\n");
      return 3;
    }
    const team = options.team === undefined ? undefined : await teamOf(options.team, io, ports);
    if (team === null) return 3;
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    signals.on("SIGINT", onSignal);
    signals.on("SIGTERM", onSignal);
    const server = await startConsole({
      env: ports.env,
      userHome: ports.home,
      ...(options.port === undefined && team !== undefined ? {} : { port }),
      actions: consoleActions(ports, user),
      // REQ-WEB-12: the console starts work as jobs, as the person who started it (ADR-0020).
      jobs: { user, ...(maxJobs === undefined ? {} : { maxJobs }) },
      ...(team === undefined ? {} : { team }),
    });
    // REQ-PUB-12/AC4: what waits in the projects' outboxes goes out while the console runs.
    const stopNotifications = startConsoleNotifications(ports, (level, message, fields) => {
      if (level === "warn")
        io.writeError(
          `Notification: ${message} (${Object.entries(fields)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(", ")})\n`,
        );
    });
    if (team !== undefined)
      io.write(
        `QAJitsu team console: ${server.url}\nListening on ${team.config.listen.host}:${String(server.port)} behind ${team.config.public_url}; people sign in through ${team.config.oidc.issuer}. Press Ctrl+C to stop.\n`,
      );
    else
      io.write(
        `QAJitsu console: ${server.url}\nOpen it in your browser (the address signs you in once; keep it to yourself). Approvals are recorded as ${user}. Press Ctrl+C to stop.\n`,
      );
    await stopped;
    stopNotifications();
    await server.close();
    return 0;
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(`Error${code}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 3;
  } finally {
    signals.off("SIGINT", onSignal);
    signals.off("SIGTERM", onSignal);
  }
}

/**
 * The team configuration and its OIDC client (REQ-WEB-17/AC1): the client secret is read from the environment only;
 * null after the reason was printed.
 */
async function teamOf(
  file: string,
  io: CommandIO,
  ports: RuntimePorts,
): Promise<{ readonly config: TeamConfig; readonly oidc: OidcClient } | null> {
  const config = await loadTeamConfig(file);
  const name = config.oidc.client_secret.slice("secret://env/".length);
  const secret = ports.env[name];
  if (secret === undefined || secret === "") {
    io.writeError(`The team console's client secret is not set: export ${name}.\n`);
    return null;
  }
  const base = config.public_url.replace(/\/+$/, "");
  return {
    config,
    oidc: createOidcClient(config.oidc, {
      redirectUri: `${base}/oidc/callback`,
      clientSecret: secret,
      fetch: ports.fetch,
      now: ports.now,
    }),
  };
}
