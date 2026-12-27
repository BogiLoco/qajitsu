import { readFile } from "node:fs/promises";
import { createLocalEvidenceStore } from "@qajitsu/adapter-evidence-local";
import {
  ConfigError,
  QajitsuError,
  maskCredentials,
  readTicketSnapshot,
  ExploreSessionSchema,
  type ExploreSession,
} from "@qajitsu/core";
import { renderObservationReport } from "@qajitsu/report";
import { createMasker } from "@qajitsu/steps";
import type { RuntimePorts } from "../adapters.js";
import { openSession, type ModelPorts } from "../session.js";
import { bugTrackerFor, fileBug, filedAlready, recordFiledBug, type BugOptions } from "./bug.js";
import type { CommandIO } from "./fetch.js";

/** Options of `qajitsu explore bug`. */
export interface ExploreBugOptions extends Pick<BugOptions, "run" | "link" | "yes" | "forceNew"> {
  readonly session: string;
  readonly observation: string;
}

/** A recorded page as its path only; an address that does not parse is left out. */
const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    return "(page)";
  }
};

/** One bug reported from an observation, kept in `run.json` (`exploreBugs`). */
interface ExploreBugRecord {
  readonly observation: string;
  readonly key: string;
  readonly url?: string | undefined;
  readonly created: boolean;
  readonly at: string;
  readonly by: string;
}

/**
 * How to replay an observation: where its session ran, for a mobile session the app and device (REQ-EXEC-70/AC1).
 *
 * @param record - The session.
 */
export function replayHint(
  record: Pick<ExploreSession, "id" | "run" | "environment"> & {
    readonly mobile?: ExploreSession["mobile"] | undefined;
  },
): string {
  const m = record.mobile;
  const where = m
    ? `in ${m.app}${m.version === undefined ? "" : ` ${m.version}`} on ${m.device} (${m.platform === "ios" ? "iOS" : "Android"}), environment ${record.environment.baseUrl}`
    : `on ${record.environment.baseUrl}`;
  return `Replay the steps above ${where}; the session's report is explore/${record.id}/report.html in run ${record.run}.`;
}

/**
 * `qajitsu explore bug <TICKET> --session S01 --observation O1`: reports an observation of an exploratory session as a
 * bug (REQ-WEB-14/AC3) with the confirmation of `qj bug` (REQ-PUB-07): similar open bugs first, then create, link or
 * skip. The report is rendered by code from the session's record: the explorer's description labelled as its words,
 * the actions it cites as the session recorded them, and their screenshots by hash. An observation carries no status
 * and reporting it changes none.
 *
 * @returns 0 done, 2 nothing filed (skipped), 3 refused or errors.
 */
export async function runExploreBug(
  rawKey: string,
  options: ExploreBugOptions,
  io: CommandIO,
  ports: RuntimePorts & ModelPorts,
  user: string,
): Promise<number> {
  const masker = ports.masker ?? createMasker();
  try {
    const session = await openSession(rawKey, options.run, io.cwd, ports, masker);
    const { ws, events } = session;
    if (ws.record.data["bench"] !== undefined)
      throw new ConfigError(
        "BENCH_RUN_NOT_REPORTABLE",
        `Run ${ws.runId} is a benchmark run with seeded bugs.`,
        {},
      );
    if (!/^S\d{2,3}$/.test(options.session))
      throw new ConfigError("EXPLORE_SESSION_NOT_FOUND", `No exploratory session ${options.session}.`, {});
    const notFound = (): never => {
      throw new ConfigError("EXPLORE_SESSION_NOT_FOUND", `No exploratory session ${options.session}.`, {});
    };
    const raw = JSON.parse(
      await readFile(ws.path("explore", options.session, "session.json"), "utf8").catch(notFound),
    ) as { kind?: unknown };
    if (raw.kind === "cli")
      throw new ConfigError(
        "EXPLORE_CLI_BUG",
        "A command-line session's observation becomes a regression test proposal: qajitsu explore promote.",
        {},
      );
    const record = ExploreSessionSchema.parse(raw);
    // A session record copied from elsewhere is not this run's: its label and evidence would not be either.
    if (record.id !== options.session || record.ticket !== ws.ticket || record.run !== ws.runId)
      throw new ConfigError(
        "EXPLORE_SESSION_MISMATCH",
        `explore/${options.session}/session.json does not belong to this run.`,
        {},
      );
    const observation = record.observations.find((o) => o.id === options.observation);
    if (!observation)
      throw new ConfigError(
        "OBSERVATION_NOT_FOUND",
        `Session ${record.id} has no observation ${options.observation}.`,
        { available: record.observations.map((o) => o.id) },
      );
    const label = `${record.id}/${observation.id}`;
    const mask = (t: string): string => maskCredentials(masker.maskText(t));
    const previous = (ws.record.data["exploreBugs"] as ExploreBugRecord[] | undefined) ?? [];
    const already = previous.find((b) => b.observation === label);
    if (already) {
      io.write(`${label}: already reported as ${already.key}.\n`);
      return 0;
    }
    const actions = new Map(record.actions.map((a) => [a.id, a]));
    const cited = observation.steps.flatMap((id) => {
      const a = actions.get(id);
      return a === undefined ? [] : [a];
    });
    const manifest = await createLocalEvidenceStore(ws.path("explore", record.id, "evidence")).manifest();
    const shots = new Set(cited.flatMap((a) => (a.screenshot === undefined ? [] : [a.screenshot])));
    const report = renderObservationReport(
      {
        ticket: ws.ticket,
        runId: ws.runId,
        session: record.id,
        goal: record.goal,
        observation,
        // Only the page's path: a query or fragment may carry a token (a reset link, an OAuth code, a signed URL).
        steps: cited.map((a) => ({
          id: a.id,
          action: a.action,
          target: a.target,
          ok: a.ok,
          url: pathOf(a.url),
        })),
        environment: record.environment,
        repos: Object.fromEntries(Object.entries(ws.record.repos).map(([k, v]) => [k, v.sha])),
        evidence: manifest
          .filter((e) => shots.has(e.path))
          .map((e) => ({ path: `explore/${record.id}/evidence/${e.path}`, sha256: e.sha256 })),
        reproduce: replayHint(record),
      },
      mask,
    );
    const ticket = await readTicketSnapshot(ws.path("ticket", "ticket.json"));
    const filed = await fileBug({
      label,
      report,
      words: `${observation.title} ${observation.actual}`,
      stillOpen: async () => !(await filedAlready(ws, "exploreBugs", (b) => b["observation"] === label)),
      components: ticket.components,
      options,
      session,
      tracker: bugTrackerFor(session, ports),
      io,
    });
    if (filed === undefined) return 2;
    const entry: ExploreBugRecord = { observation: label, ...filed, at: ports.now().toISOString(), by: user };
    await recordFiledBug(ws, "exploreBugs", entry);
    events.emit("publish", { kind: "user", name: user }, filed.created ? "bug.created" : "bug.linked", entry);
    return 0;
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(
      masker.maskText(`Error${code}: ${error instanceof Error ? error.message : String(error)}\n`),
    );
    return 3;
  }
}
