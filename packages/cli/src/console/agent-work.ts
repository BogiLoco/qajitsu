import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  JobIdSchema,
  listProjects,
  loadApprovedPlan,
  openRunWorkspace,
  projectPaths,
  qajitsuHome,
  readRunIndex,
  resolveEnvironment,
  resolveWorkspaceRoot,
  RunIdSchema,
  TicketKeySchema,
  type JobRecord,
} from "@qajitsu/core";
import { z } from "zod";
import { writeCancelRequest } from "../commands/cancel-request.js";
import { loadProject } from "../project.js";
import { listJobs, processStartOf, startJob, type JobSpawn, type ProcessStart } from "./jobs.js";
import { readConsoleInfo } from "./signin.js";

/** The work an external agent may start (REQ-GEN-16/AC4): never approve, answer, publish or file a bug. */
export const AGENT_WORK_COMMANDS = ["fetch", "plan", "run", "resume", "explore"] as const;

/** A command an external agent may start. */
export type AgentWorkCommand = (typeof AGENT_WORK_COMMANDS)[number];

/** Where and how agent work starts: the user's QAJitsu home and, for tests, the process seams of the console's jobs. */
export interface AgentWorkDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly userHome: string;
  readonly now?: () => Date;
  readonly random?: () => number;
  readonly spawn?: JobSpawn;
  readonly processStart?: (pid: number) => ProcessStart | Promise<ProcessStart>;
  readonly kill?: (pid: number, signal: NodeJS.Signals) => void;
  readonly binPath?: string;
}

/** What an agent asks to start. */
export interface AgentWorkRequest {
  readonly slug: string;
  readonly command: AgentWorkCommand;
  readonly ticket: string;
  readonly run?: string | undefined;
  /** An environment profile name or an http(s) URL; checked against the project's allowlist before anything starts. */
  readonly env?: string | undefined;
  /** `explore`: what to explore and the time box in minutes. */
  readonly goal?: string | undefined;
  readonly timeBox?: number | undefined;
}

/** What starting agent work gave: a job to follow, never a test status. */
export type AgentWorkResult =
  | {
      readonly started: true;
      readonly job: string;
      readonly command: AgentWorkCommand;
      readonly ticket: string;
      readonly run?: string | undefined;
      /** The job's page in the running console, when one runs. */
      readonly consoleUrl?: string | undefined;
      readonly note: string;
    }
  | { readonly started: false; readonly reason: string };

/** Said with every started job: the job's end is not a result. */
const NOT_A_VERDICT =
  "This is a job, not a result: when it ends, its verdict is the one the run computed (read it with run_status or verdict). A person approves and publishes.";

/** A loaded project's runs root, as the console reads it. */
const runsRootOf = (project: Awaited<ReturnType<typeof loadProject>>, userHome: string): string =>
  resolveWorkspaceRoot({ configured: project.config.workspace.root, home: userHome, cwd: project.qaDir });

const refuse = (reason: string): AgentWorkResult => ({ started: false, reason });

const firstLine = (error: unknown): string =>
  error instanceof Error ? (error.message.split("\n")[0] ?? "") : "it failed";

/** The address of a job's page in the running console, when one runs (the person still signs in). */
async function jobUrl(qjHome: string, slug: string, id: string): Promise<string | undefined> {
  const info = await readConsoleInfo(qjHome);
  return info === undefined
    ? undefined
    : `http://127.0.0.1:${String(info.port)}${info.prefix}/jobs/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`;
}

/**
 * Starts fetch, plan, run, resume or explore for an external agent as a console job (REQ-GEN-16/AC4, ADR-0020), with
 * the console's checks and limits. Before anything starts: the environment passes the project's allowlist and the
 * production ban (REQ-GEN-16/AC6, invariant 10); a run or resume needs an approved plan whose hash matches (invariant
 * 3). The job is recorded as started through MCP by the agent. The answer names the job and its console page, never a
 * status.
 *
 * @param deps - The QAJitsu home and the job seams.
 * @param request - What to start.
 * @param by - The agent, as it named itself.
 * @returns the job, or why nothing started.
 */
export async function startAgentWork(
  deps: AgentWorkDeps,
  request: AgentWorkRequest,
  by: string,
): Promise<AgentWorkResult> {
  if (!(AGENT_WORK_COMMANDS as readonly string[]).includes(request.command))
    return refuse(`An agent starts ${AGENT_WORK_COMMANDS.join(", ")} only.`);
  const ticket = TicketKeySchema.safeParse(request.ticket);
  if (!ticket.success) return refuse("The ticket is a Jira key like SHOP-482.");
  if (request.run !== undefined && !RunIdSchema.safeParse(request.run).success)
    return refuse("The run is an id like 20261209-1500-k7f3.");
  const qjHome = qajitsuHome(deps.env, deps.userHome);
  const record = (await listProjects(qjHome)).find((p) => p.slug === request.slug);
  if (record === undefined) return refuse(`No project ${request.slug}.`);
  let project: Awaited<ReturnType<typeof loadProject>>;
  try {
    project = await loadProject(dirname(record.qa_dir), {
      slug: record.slug,
      record,
      paths: projectPaths(qjHome, record.slug),
      via: "console",
    });
  } catch (error) {
    return refuse(`Project ${request.slug} does not load: ${firstLine(error)}`);
  }
  const runsRoot = runsRootOf(project, deps.userHome);
  const testsSomething =
    request.command === "run" || request.command === "resume" || request.command === "explore";
  if (!testsSomething && request.env !== undefined) return refuse(`${request.command} takes no environment.`);
  if (request.command !== "explore" && (request.goal !== undefined || request.timeBox !== undefined))
    return refuse("A goal and a time box are for explore only.");
  if (testsSomething)
    try {
      await resolveEnvironment({ config: project.config, qaDir: project.qaDir, env: request.env });
    } catch (error) {
      return refuse(firstLine(error));
    }
  let runId = request.run;
  let runDir: string | undefined;
  if (request.command === "run" || request.command === "resume") {
    runId ??= (await readRunIndex(runsRoot, ticket.data)).latest;
    if (runId === undefined) return refuse(`${ticket.data} has no run yet: fetch and plan it first.`);
    try {
      // Invariant 3: only an approved plan whose hash still matches runs; the run checks it again itself.
      await loadApprovedPlan(await openRunWorkspace(runsRoot, ticket.data, runId));
    } catch (error) {
      return refuse(firstLine(error));
    }
    runDir = join(runsRoot, ticket.data, runId);
  }
  const started = await startJob({
    qjHome,
    slug: record.slug,
    command: request.command,
    form: {
      ticket: ticket.data,
      run: runId,
      env: request.env,
      goal: request.goal,
      timeBox: request.timeBox === undefined ? undefined : String(request.timeBox),
    },
    ...(runDir === undefined ? {} : { runDir }),
    user: by,
    via: "mcp",
    env: deps.env,
    cwd: deps.userHome,
    now: deps.now ?? (() => new Date()),
    random: deps.random ?? Math.random,
    ...(deps.spawn ? { spawn: deps.spawn } : {}),
    ...(deps.processStart ? { processStart: deps.processStart } : {}),
    ...(deps.binPath ? { binPath: deps.binPath } : {}),
  });
  if (!started.ok) return refuse(started.reason);
  return {
    started: true,
    job: started.job.id,
    command: request.command,
    ticket: ticket.data,
    ...(runId === undefined ? {} : { run: runId }),
    consoleUrl: await jobUrl(qjHome, record.slug, started.job.id),
    note: NOT_A_VERDICT,
  };
}

/** What cancelling agent work did. */
export type AgentCancelResult =
  | { readonly cancelled: true; readonly how: "cancel-requested" | "stopped"; readonly note: string }
  | { readonly cancelled: false; readonly reason: string };

/**
 * Cancels a job an external agent started (REQ-GEN-16/AC4+AC5): only a job of the named project that was started
 * through MCP and still runs. A run, resume or explore holding its run is asked to stop through `control/cancel.json`
 * (its cases end cancelled, nothing is published); any other job's process group gets SIGTERM. Nothing else under
 * the run is written.
 *
 * @param deps - The QAJitsu home and the job seams.
 * @param slug - The project the job must belong to.
 * @param id - The job id.
 * @param by - The agent, as the cancel request records it.
 */
export async function cancelAgentWork(
  deps: AgentWorkDeps,
  slug: string,
  id: string,
  by: string,
): Promise<AgentCancelResult> {
  const qjHome = qajitsuHome(deps.env, deps.userHome);
  const now = deps.now ?? (() => new Date());
  const job = JobIdSchema.safeParse(id).success
    ? (await listJobs(qjHome, now, deps.processStart ?? processStartOf)).find(
        (j) => j.project === slug && j.id === id,
      )
    : undefined;
  const record = job?.job;
  if (record === undefined) return { cancelled: false, reason: `No job ${id} in project ${slug}.` };
  if (record.startedBy.via !== "mcp")
    return { cancelled: false, reason: "That job was started by a person; only they cancel it." };
  if (record.startedBy.user !== by)
    return {
      cancelled: false,
      reason: "That job was started by another agent; only it or a person cancels it.",
    };
  if (job?.liveness !== "running" && job?.liveness !== "waiting")
    return { cancelled: false, reason: "The job is not running." };
  // A run, resume or explore always stops through its run's cancel request, so it releases its environment and its
  // cases end cancelled; a signal would skip that cleanup. Only jobs that test nothing are signalled.
  if (["run", "resume", "explore"].includes(record.command)) {
    const runDir = await runOfJob(deps, slug, record);
    if (runDir !== undefined && (await writeCancelRequest(runDir, { by, at: now().toISOString() })))
      return {
        cancelled: true,
        how: "cancel-requested",
        note: "The run stops at its next step; cases not finished end cancelled, never passed.",
      };
    return {
      cancelled: false,
      reason:
        "The job's run cannot be asked to stop yet; try again in a moment, or a person cancels it in the console.",
    };
  }
  // Never the whole system (-1), this process's group or a pid nobody could own.
  if (record.pid <= 1 || record.pid === process.pid)
    return { cancelled: false, reason: "The job's process cannot be signalled." };
  try {
    (deps.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal)))(
      -record.pid,
      "SIGTERM",
    );
  } catch {
    // Gone in between.
  }
  return { cancelled: true, how: "stopped", note: "The job was stopped; it carried no test statuses." };
}

/** The run folder of a run, resume or explore job (the one it names, else the ticket's latest). */
async function runOfJob(deps: AgentWorkDeps, slug: string, record: JobRecord): Promise<string | undefined> {
  if (!["run", "resume", "explore"].includes(record.command) || record.ticket === undefined) return undefined;
  const qjHome = qajitsuHome(deps.env, deps.userHome);
  const projectRecord = (await listProjects(qjHome)).find((p) => p.slug === slug);
  if (projectRecord === undefined) return undefined;
  let root: string;
  try {
    root = runsRootOf(
      await loadProject(dirname(projectRecord.qa_dir), {
        slug,
        record: projectRecord,
        paths: projectPaths(qjHome, slug),
        via: "console",
      }),
      deps.userHome,
    );
  } catch {
    return undefined;
  }
  const runId = record.runId ?? (await readRunIndex(root, record.ticket)).latest;
  if (runId === undefined) return undefined;
  const runDir = join(root, record.ticket, runId);
  const isRun = await lstat(join(runDir, "run.json")).then(
    (info) => info.isFile(),
    () => false,
  );
  return isRun ? runDir : undefined;
}

/** Where a person approves a plan: the console's review page and the command (REQ-GEN-16/AC5). */
export interface ApprovalRequest {
  readonly ticket: string;
  readonly run: string;
  readonly version: number;
  readonly reviewUrl?: string | undefined;
  readonly command: string;
  readonly note: string;
}

/**
 * Where a person approves a run's newest plan version (REQ-GEN-16/AC5, REQ-PLAN-07/AC4): the review page of the running
 * console and the `qj approve` command for their own terminal. It changes nothing; approval stays a person's.
 *
 * @param deps - The QAJitsu home.
 * @param target - The project, ticket, run and newest plan version (read by the caller).
 */
export async function approvalRequest(
  deps: Pick<AgentWorkDeps, "env" | "userHome">,
  target: { readonly slug: string; readonly ticket: string; readonly run: string; readonly version: number },
): Promise<ApprovalRequest> {
  const info = await readConsoleInfo(qajitsuHome(deps.env, deps.userHome));
  const t = TicketKeySchema.parse(target.ticket);
  const run = RunIdSchema.parse(target.run);
  const version = z.number().int().min(1).max(9999).parse(target.version);
  return {
    ticket: t,
    run,
    version,
    reviewUrl:
      info === undefined
        ? undefined
        : `http://127.0.0.1:${String(info.port)}${info.prefix}/p/${encodeURIComponent(target.slug)}/t/${encodeURIComponent(t)}/r/${encodeURIComponent(run)}/review`,
    // The version the person reads is the one the command approves: a later draft cannot slip in under it.
    command: `qj --project ${target.slug} approve ${t} --run ${run} --version ${String(version)}`,
    note: "A person reviews and approves the plan in the console or their own terminal; this server cannot approve.",
  };
}

/** A console job as an agent sees it: what runs, never a test status. */
export interface AgentJobView {
  readonly job: string;
  readonly command: string;
  readonly ticket?: string | undefined;
  readonly run?: string | undefined;
  readonly startedBy: { readonly via: string; readonly user: string };
  readonly startedAt: string;
  /** running, waiting, ended, interrupted or not-responding. */
  readonly state?: string | undefined;
}

/**
 * A project's console jobs, newest first (REQ-GEN-16/AC4): what the agent follows after start_work.
 *
 * @param deps - The QAJitsu home and the job seams.
 * @param slug - The project.
 */
export async function agentJobs(deps: AgentWorkDeps, slug: string): Promise<AgentJobView[]> {
  const all = await listJobs(
    qajitsuHome(deps.env, deps.userHome),
    deps.now ?? (() => new Date()),
    deps.processStart ?? processStartOf,
  );
  const out: AgentJobView[] = [];
  for (const j of all)
    if (j.project === slug && j.job !== undefined)
      out.push({
        job: j.id,
        command: j.job.command,
        ticket: j.job.ticket,
        run: j.job.runId,
        // A person's name (in a team console, their sign-in) stays out of the agent's context.
        startedBy: j.job.startedBy.via === "mcp" ? j.job.startedBy : { via: "console", user: "a person" },
        startedAt: j.job.startedAt,
        state: j.liveness,
      });
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
