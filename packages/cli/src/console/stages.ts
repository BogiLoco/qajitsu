import type { ConsoleRun } from "./data.js";
import { nextStage } from "../commands/runs.js";

/** The stages a ticket goes through, in order (REQ-WEB-12/AC5). */
export const TICKET_STAGES = ["fetch", "plan", "approve", "run", "audit", "publish"] as const;

/** A stage of the ticket's pipeline. */
export type TicketStage = (typeof TICKET_STAGES)[number];

/**
 * The state of a stage in words, read from the run's records. It describes the pipeline, never a test: no stage state
 * is a test status.
 */
export type StageState =
  | "to do"
  | "done"
  | "waiting"
  | "running"
  | "interrupted"
  | "failed"
  | "cancelled"
  | "not run"
  | "not needed"
  | "not allowed";

/** One stage with its state and a short detail (plan version, stored result counts). */
export interface StageView {
  readonly stage: TicketStage;
  readonly state: StageState;
  readonly detail?: string | undefined;
}

/** The one next step the ticket page offers. */
export type NextStep =
  | { readonly kind: "start"; readonly command: "fetch" | "plan" | "run" | "resume"; readonly label: string }
  | { readonly kind: "review"; readonly label: string }
  | { readonly kind: "job"; readonly id: string; readonly label: string }
  | { readonly kind: "terminal"; readonly command: string; readonly label: string }
  | { readonly kind: "done"; readonly label: string };

/** A job of this ticket that is still alive. */
export interface LiveTicketJob {
  readonly id: string;
  readonly command: string;
}

const counts = (results: Readonly<Record<string, string>>): string | undefined => {
  const by = new Map<string, number>();
  for (const s of Object.values(results)) by.set(s, (by.get(s) ?? 0) + 1);
  return by.size === 0
    ? undefined
    : [...by]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([s, n]) => `${String(n)} ${s}`)
        .join(", ");
};

/**
 * The stages of a ticket's latest run and the one next step (REQ-WEB-12/AC5), computed by code from the run's records
 * (`run.json` checkpoints, plan versions, the stored results, the audit record, the cancel) and the ticket's live job.
 * A live job is always the next step: nothing else is started while it runs. A cancelled run is never offered for
 * publishing. Approve and publish are human decisions: they are a link to the review or the command to run, never a
 * button that does them.
 *
 * @param run - The latest run as its files hold it, or `undefined` when the ticket has no run.
 * @param job - A running or waiting job of this ticket, if any.
 */
export function ticketStages(
  run: ConsoleRun | undefined,
  job: LiveTicketJob | undefined,
): { readonly stages: readonly StageView[]; readonly next: NextStep } {
  if (run === undefined) {
    return {
      stages: TICKET_STAGES.map((stage) => ({
        stage,
        state: job?.command === "fetch" && stage === "fetch" ? "running" : "to do",
      })),
      next:
        job === undefined
          ? { kind: "start", command: "fetch", label: "Fetch the ticket" }
          : { kind: "job", id: job.id, label: `Follow the ${job.command} job` },
    };
  }
  const { record } = run;
  const done = new Set(record.checkpoints.map((c) => c.stage));
  const latestPlan = run.planVersions.at(-1);
  const interrupted = record.status === "running";
  const ranDone = done.has("run");
  const regression = record.data["regression"] !== undefined;
  const live = (stage: string): boolean => interrupted && record.stage === stage;
  const busy = (): StageState => (job === undefined ? "interrupted" : "running");

  const fetch: StageState = done.has("fetch") ? "done" : live("fetch") ? busy() : "to do";
  const plan: StageState =
    latestPlan !== undefined ? "done" : live("plan") || live("author") ? busy() : "to do";
  const approve: StageState = done.has("approve") ? "done" : latestPlan !== undefined ? "waiting" : "to do";
  const runState: StageState = run.cancelled
    ? "cancelled"
    : ranDone
      ? "done"
      : live("run")
        ? busy()
        : "to do";
  const audit: StageState = regression
    ? "not needed"
    : run.audit === "done"
      ? "done"
      : run.audit === "failed"
        ? "failed"
        : run.audit === "queued"
          ? "waiting"
          : ranDone
            ? "not run"
            : "to do";
  const publish: StageState = done.has("publish") ? "done" : run.cancelled ? "not allowed" : "to do";

  const stages: StageView[] = [
    { stage: "fetch", state: fetch },
    { stage: "plan", state: plan, detail: latestPlan === undefined ? undefined : `v${String(latestPlan)}` },
    {
      stage: "approve",
      state: approve,
      detail: run.approvedVersion === undefined ? undefined : `v${String(run.approvedVersion)}`,
    },
    { stage: "run", state: runState, detail: counts(run.results) },
    { stage: "audit", state: audit },
    { stage: "publish", state: publish },
  ];

  const next = ((): NextStep => {
    if (job !== undefined) return { kind: "job", id: job.id, label: `Follow the ${job.command} job` };
    if (record.data["closed"] !== undefined) return { kind: "done", label: "Done: the run is closed" };
    if (run.cancelled)
      return { kind: "start", command: "fetch", label: "The run was cancelled: fetch again for a new run" };
    const step = nextStage(record, run.planVersions.length);
    if (interrupted && step.next !== "done")
      return { kind: "start", command: "resume", label: `Resume (interrupted during ${record.stage})` };
    switch (step.next) {
      case "fetch-again":
        return { kind: "start", command: "fetch", label: "Fetch again: the last fetch did not complete" };
      case "plan":
        return { kind: "start", command: "plan", label: "Write the test plan" };
      case "approve":
        return { kind: "review", label: `Review plan v${String(latestPlan ?? run.planVersions.length)}` };
      case "run":
        return { kind: "start", command: "run", label: "Run the approved plan" };
      case "publish":
        return {
          kind: "terminal",
          command: `qj publish ${record.ticket} --run ${record.runId}`,
          label: "Publish the results after their preview",
        };
      case "done":
        return { kind: "done", label: "Done: the results are published" };
    }
  })();
  return { stages, next };
}
