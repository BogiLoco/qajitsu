import { join } from "node:path";
import { fileSpendLedger, SPEND_LEDGER_FILE } from "@qajitsu/core";
import { consoleRun, consoleTickets, type ConsoleProject } from "./data.js";
import { ticketStages } from "./stages.js";

/** A project on the console's home page (REQ-WEB-13/AC1). */
export interface ProjectOverview {
  readonly slug: string;
  /** Why the project's configuration does not load; undefined when it is ready. */
  readonly problem?: string | undefined;
  readonly tickets: number;
  /** Tickets whose latest run is not done (closed or published). */
  readonly inProgress: number;
  /** What waits for a person: a plan to review, results to publish. */
  readonly waiting: readonly { readonly ticket: string; readonly label: string; readonly href: string }[];
  /** The latest runs with the decision each computed (GO, NO-GO, NO DECISION) or their lifecycle. */
  readonly latest: readonly { readonly ticket: string; readonly runId: string; readonly outcome: string }[];
  /** This calendar month (UTC): what the ledger records, whether a price was unknown, and the limit. */
  readonly month: {
    readonly costUsd: number;
    readonly unknownPrices: boolean;
    readonly limitUsd?: number | undefined;
    readonly unreadable?: string | undefined;
  };
}

/** The most tickets read for one project's overview. */
const MAX_TICKETS = 200;

/**
 * A project's overview for the console's home page (REQ-WEB-13/AC1), read from its run records and spend ledger:
 * nothing is computed that a run did not record. The latest results are the decisions the runs computed, never the
 * raw statuses written before the checks.
 *
 * @param project - The project as the console lists it.
 * @param now - The clock (the month to sum).
 */
export async function projectOverview(project: ConsoleProject, now: Date): Promise<ProjectOverview> {
  const month = now.toISOString().slice(0, 7);
  if (project.runsRoot === undefined)
    return {
      slug: project.slug,
      problem: project.problem ?? "the configuration does not load",
      tickets: 0,
      inProgress: 0,
      waiting: [],
      latest: [],
      month: { costUsd: 0, unknownPrices: false },
    };
  const root = project.runsRoot;
  const tickets = (await consoleTickets(root)).slice(0, MAX_TICKETS);
  let inProgress = 0;
  const waiting: { ticket: string; label: string; href: string }[] = [];
  const latest: { ticket: string; runId: string; outcome: string }[] = [];
  for (const t of tickets) {
    if (t.latest === undefined) continue;
    const run = await consoleRun(root, t.ticket, t.latest.runId).catch(() => undefined);
    if (run === undefined) continue;
    const { next } = ticketStages(run, undefined);
    if (next.kind !== "done") inProgress += 1;
    const ticketHref = `/p/${encodeURIComponent(project.slug)}/t/${encodeURIComponent(t.ticket)}`;
    if (next.kind === "review")
      waiting.push({
        ticket: t.ticket,
        label: next.label,
        href: `${ticketHref}/r/${encodeURIComponent(t.latest.runId)}/review`,
      });
    else if (next.kind === "start" && next.command === "publish")
      waiting.push({ ticket: t.ticket, label: next.label, href: ticketHref });
    const decision = run.record.data["decision"] as { decision?: unknown } | string | undefined;
    const outcome =
      typeof decision === "string"
        ? decision
        : typeof decision?.decision === "string"
          ? decision.decision
          : run.record.status;
    if (latest.length < 5) latest.push({ ticket: t.ticket, runId: t.latest.runId, outcome });
  }
  let costUsd = 0;
  let unknownPrices = false;
  let unreadable: string | undefined;
  try {
    for (const e of await fileSpendLedger(join(root, SPEND_LEDGER_FILE)).read())
      if (e.kind === "model" && e.ts.startsWith(month)) {
        if (e.costUsd === null) unknownPrices = true;
        else costUsd += e.costUsd;
      }
  } catch (error) {
    // A broken ledger is said, never hidden (REQ-FLOW-06/AC9).
    unreadable = error instanceof Error ? error.message : String(error);
  }
  return {
    slug: project.slug,
    tickets: tickets.length,
    inProgress,
    waiting,
    latest,
    month: {
      costUsd,
      unknownPrices,
      ...(project.monthLimitUsd === undefined ? {} : { limitUsd: project.monthLimitUsd }),
      ...(unreadable === undefined ? {} : { unreadable }),
    },
  };
}
