import { QajitsuError, processAlive, qajitsuHome, type Plan, type RunEvent } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import type { RuntimePorts } from "../adapters.js";
import { createSigninToken, readConsoleInfo, signinUrl } from "../console/signin.js";
import { openSession, type ModelPorts } from "../session.js";
import type { CommandIO } from "./fetch.js";
import type { RunPorts } from "./run.js";

/** One case on the watch page. */
export interface WatchCase {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly state: "waiting" | "running" | "done";
  readonly attempt?: number | undefined;
  /** Step running now, with its action from the plan. */
  readonly step?: { readonly id: string; readonly action: string } | undefined;
  /** Outcome of the last finished attempt: preliminary, not a status. */
  readonly preliminary?: string | undefined;
  /** Computed status, only once the run has finished. */
  readonly status?: string | undefined;
  readonly screenshot: boolean;
}

/** What `qj watch` shows (REQ-OBS-09/AC2). */
export interface WatchProgress {
  readonly ticket: string;
  readonly runId: string;
  /** `stopped`: the run is not running any more and never finished; never shown as passed. */
  readonly state: "not started" | "running" | "finished" | "stopped";
  readonly elapsedMs: number;
  readonly lastEvent?: { readonly at: string; readonly event: string } | undefined;
  /** No event for this long while running: shown as possibly stalled. */
  readonly quietMs: number;
  readonly cases: readonly WatchCase[];
}

/**
 * Computes the progress of a run from its journal (REQ-OBS-09/AC3+AC4). Only the runner's events are read; outcomes
 * are preliminary until the run finished, then the computed statuses are shown. A run that is neither running nor
 * finished is `stopped`.
 *
 * @param input - Plan, journal events, whether the run process is alive, finished statuses and live screenshots.
 */
export function computeWatchProgress(input: {
  readonly ticket: string;
  readonly runId: string;
  readonly plan: Plan;
  readonly events: readonly RunEvent[];
  readonly running: boolean;
  /** Computed statuses by case once the run finished. */
  readonly final?: ReadonlyMap<string, string> | undefined;
  readonly screenshots: ReadonlySet<string>;
  readonly now: number;
}): WatchProgress {
  const run = input.events.filter((e) => e.stage === "run");
  const start = run.find((e) => e.event === "stage.start");
  const finished = input.final !== undefined || run.some((e) => e.event === "stage.end");
  const cases = new Map<
    string,
    { state: WatchCase["state"]; attempt?: number; step?: string | undefined; preliminary?: string }
  >();
  for (const e of run) {
    const d = (e.details ?? {}) as Record<string, unknown>;
    const caseId = typeof d["caseId"] === "string" ? d["caseId"] : undefined;
    if (caseId === undefined) continue;
    const attempt = typeof d["attempt"] === "number" ? d["attempt"] : undefined;
    const current = cases.get(caseId) ?? { state: "waiting" as const };
    if (e.event === "case.attempt.start")
      cases.set(caseId, { ...current, state: "running", ...(attempt ? { attempt } : {}), step: undefined });
    else if (e.event === "step.start" && typeof d["step"] === "string")
      cases.set(caseId, { ...current, state: "running", step: d["step"] });
    else if (e.event === "case.attempt.end")
      cases.set(caseId, { ...current, state: "done", step: undefined, preliminary: String(d["outcome"]) });
    else if (e.event === "case.blocked" || e.event === "case.not_run")
      cases.set(caseId, {
        ...current,
        state: "done",
        preliminary: e.event === "case.blocked" ? "blocked" : "not run",
      });
  }
  const last = input.events.at(-1);
  const lastAt = last ? Date.parse(last.ts) : input.now;
  return {
    ticket: input.ticket,
    runId: input.runId,
    state: finished ? "finished" : input.running ? "running" : start ? "stopped" : "not started",
    elapsedMs: start ? (finished && last ? lastAt : input.now) - Date.parse(start.ts) : 0,
    ...(last ? { lastEvent: { at: last.ts, event: last.event } } : {}),
    quietMs: finished ? 0 : Math.max(0, input.now - lastAt),
    cases: input.plan.cases.map((c) => {
      const s = cases.get(c.id);
      const step = s?.step;
      const status = input.final?.get(c.id);
      return {
        id: c.id,
        title: c.title,
        type: c.type,
        state: finished ? "done" : (s?.state ?? "waiting"),
        ...(s?.attempt ? { attempt: s.attempt } : {}),
        ...(step && !finished
          ? { step: { id: step, action: c.steps.find((x) => x.id === step)?.action ?? "" } }
          : {}),
        ...(s?.preliminary ? { preliminary: s.preliminary } : {}),
        ...(status ? { status } : {}),
        screenshot: input.screenshots.has(c.id),
      };
    }),
  };
}

/**
 * `qajitsu watch <TICKET> [--run <id>]` (REQ-WEB-05/AC8, REQ-OBS-09/AC2, ADR-0020 decision 9): prints a one-time
 * sign-in address of the run's live view in the console running on this machine: cases, the step running now, the
 * latest screen, outcomes preliminary until the run computed its statuses. It has no server of its own any more.
 *
 * @returns 0 with the address printed, 3 when no console runs or on errors.
 */
export async function runWatch(
  rawKey: string,
  options: { readonly run?: string | undefined },
  io: CommandIO,
  ports: RuntimePorts & ModelPorts & RunPorts,
): Promise<number> {
  const masker = ports.masker ?? createMasker();
  try {
    const session = await openSession(rawKey, options.run, io.cwd, ports, masker);
    const slug = ports.project?.slug;
    const home = qajitsuHome(ports.env, ports.home);
    const info = await readConsoleInfo(home);
    if (info === undefined || !processAlive(info.pid)) {
      io.writeError(
        "No QAJitsu console is running on this machine; start one with 'qj console', then run qj watch again.\n",
      );
      return 3;
    }
    if (slug === undefined)
      throw new QajitsuError(
        "WATCH_NO_PROJECT",
        "The run's project is not registered; run 'qj init' first.",
        {},
      );
    const next = `/p/${slug}/t/${session.ws.ticket}/r/${session.ws.runId}/live`;
    // The running console checks the token against its own clock, so it is made with the wall clock as
    // `qj console --signin-url` makes it.
    const url = signinUrl(info, await createSigninToken(home, new Date(), info), next);
    io.write(
      `Live view of ${session.ws.ticket} run ${session.ws.runId} (a one-time sign-in address, valid 60 s):\n${url}\n`,
    );
    return 0;
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(
      masker.maskText(`Error${code}: ${error instanceof Error ? error.message : String(error)}\n`),
    );
    return 3;
  }
}
