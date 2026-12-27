import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ConfigError,
  QajitsuError,
  TicketKeySchema,
  approvePlan,
  createRunWorkspace,
  listTickets,
  readRunIndex,
  updateRunIndex,
  writePlanVersion,
  type TicketKey,
} from "@qajitsu/core";
import {
  renderRetestHtml,
  renderRetestMarkdown,
  type RetestCaseRow,
  type RetestModel,
} from "@qajitsu/report";
import { createMasker, type Masker } from "@qajitsu/steps";
import { evaluateRetest, type TestedVersion } from "@qajitsu/verifier";
import { createCliSecretResolver, type RuntimePorts } from "../adapters.js";
import { loadProject } from "../project.js";
import { openSession, registerConfiguredSecrets, type ModelPorts, type RunSession } from "../session.js";
import type { CommandIO } from "./fetch.js";
import { isPartialRun, RetestRunSchema } from "./pack.js";
import { runRun, type RunPorts } from "./run.js";
import { rootOf } from "./runs.js";
import { computeVerdict } from "./verdict.js";
import { verifiedSpec } from "./verified-spec.js";

/** Options of `qajitsu retest`. */
export interface RetestOptions {
  /** Comma-separated ticket keys (default: every ticket of the project). */
  readonly tickets?: string | undefined;
  readonly env?: string | undefined;
  readonly user?: string | undefined;
}

type Verdict = Awaited<ReturnType<typeof computeVerdict>>;
type Ports = RuntimePorts & ModelPorts & RunPorts;

/** A run with the verdict code computes from its records now. */
interface JudgedRun {
  readonly session: RunSession;
  readonly verdict: Verdict;
}

/** The latest full run of a ticket and its earlier retests, oldest first. */
interface TicketRuns {
  readonly source: RunSession;
  readonly retests: readonly RunSession[];
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const versionOf = (run: JudgedRun): TestedVersion => {
  const app = (run.session.ws.record.data["app"] ?? {}) as Record<string, unknown>;
  return {
    appSha256: text(app["sha256"]),
    appVersion: text(app["version"]),
    deployedSha: run.verdict.environment.deployedSha,
  };
};

/** The version as the report shows it. */
const versionLabel = (v: TestedVersion): string =>
  [
    v.appVersion === undefined && v.appSha256 === undefined
      ? ""
      : `app ${[v.appVersion, v.appSha256?.slice(0, 8)].filter((x) => x !== undefined).join(" ")}`,
    v.deployedSha === undefined ? "" : `deployed ${v.deployedSha.slice(0, 12)}`,
  ]
    .filter(Boolean)
    .join(", ") || "unknown version";

/** Finds the ticket's latest executed full run and the retests made of it. */
async function ticketRuns(
  root: string,
  ticket: TicketKey,
  io: CommandIO,
  ports: Ports,
  masker: Masker,
): Promise<TicketRuns | undefined> {
  const index = await readRunIndex(root, ticket);
  const retests: RunSession[] = [];
  for (const entry of [...index.runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const session = await openSession(ticket, entry.runId, io.cwd, ports, masker).catch(() => undefined);
    const data = session?.ws.record.data;
    if (session === undefined || data?.["results"] === undefined || data["closed"] !== undefined) continue;
    if (data["retest"] !== undefined) retests.unshift(session);
    else if (!isPartialRun(data))
      return {
        source: session,
        retests: retests.filter(
          (r) => RetestRunSchema.safeParse(r.ws.record.data["retest"]).data?.of === session.ws.runId,
        ),
      };
  }
  return undefined;
}

/** Runs the failed cases of one ticket again and compares them with what failed. */
async function retestTicket(
  runs: TicketRuns,
  options: RetestOptions,
  io: CommandIO,
  ports: Ports,
  masker: Masker,
): Promise<{ readonly rows: RetestCaseRow[]; readonly environment?: string; readonly problem?: string }> {
  const { source } = runs;
  const { ws } = source;
  const before: JudgedRun = { session: source, verdict: await computeVerdict(source, ports.now) };
  const status = new Map(before.verdict.cases.map((c) => [c.caseId, c.status]));
  const failed = before.verdict.plan.cases.filter((c) => status.get(c.id) === "FAILED");
  if (!before.verdict.ok)
    return {
      rows: [],
      problem: `run ${ws.runId} cannot be trusted, its gates fail: ${before.verdict.failed.map((g) => g.gate).join(", ")}`,
    };
  if (failed.length === 0) return { rows: [] };

  // REQ-VER-25/AC1+AC2: the spec that failed, proven by the hash in the journal; a case without one is BLOCKED.
  const specs = new Map<string, { text: string; sha: string }>();
  const blocked: Record<string, string> = {};
  for (const c of failed) {
    const result = before.verdict.results.get(c.id);
    try {
      if (!result) throw new Error(`${c.id} has no results file`);
      specs.set(c.id, await verifiedSpec(source, result, "failed"));
    } catch (error) {
      blocked[c.id] = message(error);
    }
  }

  const latest = (await readRunIndex(ws.root, ws.ticket)).latest;
  const next = await createRunWorkspace({
    root: ws.root,
    ticket: ws.ticket,
    now: ports.now,
    random: ports.random,
  });
  // REQ-VER-25/AC6: the ticket's latest run stays the full one.
  await updateRunIndex(ws.root, ws.ticket, (index) => ({ ...index, latest }));
  for (const name of ["ticket.json", "ticket.md"])
    await copyFile(ws.path("ticket", name), next.path("ticket", name));
  const { approval } = before.verdict;
  await next.update({
    data: {
      ...next.record.data,
      ...(ports.project ? { project: ports.project.slug } : {}),
      // The same mode as a regression pack: no agent, no model, only specs with a known hash.
      regression: { pack: `retest of ${ws.runId}`, promotedFrom: ws.runId, blocked },
      retest: { of: ws.runId },
    },
  });
  await writePlanVersion(next, {
    summary: `Retest of the failed cases of run ${ws.runId}, plan v${String(approval.version)} approved by ${approval.approver}.`,
    cases: failed,
    open_questions: [],
    out_of_scope: [],
    selection: [],
    existing_coverage: [],
  });
  await approvePlan(next, { approver: `${approval.approver} (retest of ${ws.runId})`, now: ports.now });
  for (const [id, spec] of specs) await writeFile(next.path("specs", `${id}.spec.ts`), spec.text);

  io.write(`\n== Retest ${ws.ticket}: ${failed.map((c) => c.id).join(", ")}, run ${next.runId} ==\n`);
  const code = await runRun(ws.ticket, { run: next.runId, env: options.env, user: options.user }, io, ports);
  if (code === 3)
    return {
      rows: [],
      problem: `the retest ${next.runId} could not complete; see qj logs ${ws.ticket} --run ${next.runId}`,
    };
  const after: JudgedRun = await openSession(ws.ticket, next.runId, io.cwd, ports, masker).then(
    async (session) => ({ session, verdict: await computeVerdict(session, ports.now) }),
  );
  if (!after.verdict.ok)
    return {
      rows: [],
      problem: `the retest ${next.runId} cannot be trusted, its gates fail: ${after.verdict.failed.map((g) => g.gate).join(", ")}`,
    };
  const earlier: JudgedRun[] = [];
  for (const session of runs.retests) {
    const verdict = await computeVerdict(session, ports.now).catch(() => undefined);
    if (verdict?.ok === true) earlier.push({ session, verdict });
  }

  const bugs = (ws.record.data["bugs"] ?? []) as readonly { caseId?: unknown; key?: unknown }[];
  const rows: RetestCaseRow[] = [];
  for (const c of failed) {
    const statusIn = (run: JudgedRun): string =>
      run.verdict.cases.find((x) => x.caseId === c.id)?.status ?? "missing";
    const result = after.verdict.results.get(c.id);
    const now = statusIn(after);
    const ran =
      result && now === "PASSED"
        ? await verifiedSpec(after.session, result, "passed").catch(() => undefined)
        : undefined;
    const judged = evaluateRetest({
      before: statusIn(before),
      earlier: earlier.map(statusIn),
      after: now,
      specBefore: specs.get(c.id)?.sha ?? "missing",
      specAfter: ran?.sha ?? "not proven",
      versionBefore: versionOf(before),
      versionAfter: versionOf(after),
    });
    const verdictNow = after.verdict.cases.find((x) => x.caseId === c.id);
    const first = verdictNow?.failures[0];
    const detail =
      blocked[c.id] ??
      (first
        ? `${first.stepId} ${first.field}: expected ${JSON.stringify(first.expected)}, actual ${JSON.stringify(first.actual)}`
        : verdictNow?.error);
    rows.push({
      ticket: ws.ticket,
      caseId: c.id,
      title: c.title,
      bugs: bugs.flatMap((b) => (b.caseId === c.id && typeof b.key === "string" ? [b.key] : [])),
      history: [before, ...earlier, after].map((run) => ({
        version: versionLabel(versionOf(run)),
        status: statusIn(run),
        runId: run.session.ws.runId,
      })),
      outcome: judged.outcome,
      reason: masker
        .maskText(judged.reason + (now !== "PASSED" && detail ? ` (${detail})` : ""))
        .slice(0, 400),
    });
  }
  return { rows, environment: after.verdict.environment.name };
}

/** The tickets to look at: the given keys, else every ticket with runs. */
async function chosenTickets(root: string, raw: string | undefined): Promise<TicketKey[]> {
  if (raw === undefined) return listTickets(root);
  const keys = raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => TicketKeySchema.safeParse(t));
  const valid = keys.flatMap((k) => (k.success ? [k.data] : []));
  if (valid.length === 0 || valid.length !== keys.length)
    throw new ConfigError("TICKET_KEY_INVALID", "--tickets takes ticket keys like SHOP-482,SHOP-490.", {});
  return [...new Set(valid)];
}

/**
 * `qajitsu retest [--tickets T1,T2] [--env <profile>]`: runs every case that FAILED in the latest full run of each
 * ticket again, on the version installed or deployed now (REQ-VER-25). The approved cases and the specs that failed are
 * used unchanged and no model takes part. Code compares the runner's statuses: FIXED, STILL FAILING, RETURNED or NOT
 * VERIFIED with the reason. The report goes to `exports/retest/<time>/`.
 *
 * @returns 0 everything fixed or nothing had failed, 1 a case fails, 2 something could not be verified, 3 on errors.
 */
export async function runRetest(options: RetestOptions, io: CommandIO, ports: Ports): Promise<number> {
  const masker = ports.masker ?? createMasker();
  try {
    const project = await loadProject(io.cwd, ports.project);
    await registerConfiguredSecrets(project, createCliSecretResolver(project, ports, masker));
    const root = rootOf(project, ports);
    const cases: RetestCaseRow[] = [];
    const problems: { ticket: string; problem: string }[] = [];
    let environment = options.env ?? project.config.environments.default ?? "-";
    for (const ticket of await chosenTickets(root, options.tickets)) {
      try {
        const runs = await ticketRuns(root, ticket, io, ports, masker);
        if (runs === undefined) {
          // Without --tickets a ticket that was only planned is no news; asked for by name, it is.
          if (options.tickets !== undefined) problems.push({ ticket, problem: "no executed run to retest" });
          continue;
        }
        const done = await retestTicket(runs, options, io, ports, masker);
        cases.push(...done.rows);
        if (done.problem !== undefined) problems.push({ ticket, problem: done.problem });
        environment = done.environment ?? environment;
      } catch (error) {
        problems.push({ ticket, problem: masker.maskText(message(error)) });
      }
    }
    if (cases.length === 0 && problems.length === 0) {
      io.write("No case failed in the latest runs: nothing to retest.\n");
      return 0;
    }
    const now = ports.now().toISOString();
    const model: RetestModel = {
      date: now.slice(0, 16).replace("T", " "),
      environment,
      cases,
      problems,
    };
    const outDir = join(
      project.project ? project.project.paths.exports : join(root, "exports"),
      "retest",
      now.replace(/[-:]/g, "").slice(0, 15),
    );
    await mkdir(outDir, { recursive: true });
    const markdown = masker.maskText(renderRetestMarkdown(model));
    await writeFile(join(outDir, "retest.md"), markdown);
    await writeFile(join(outDir, "report.html"), masker.maskText(renderRetestHtml(model)));
    io.write(`\n${markdown}\nReport: ${join(outDir, "report.html")}\n`);
    if (cases.some((c) => c.outcome === "STILL FAILING" || c.outcome === "RETURNED")) return 1;
    return problems.length > 0 || cases.some((c) => c.outcome !== "FIXED") ? 2 : 0;
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(masker.maskText(`Error${code}: ${message(error)}\n`));
    return 3;
  }
}
