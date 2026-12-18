import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  AuditRecordSchema,
  listProjects,
  listTickets,
  projectPaths,
  qajitsuHome,
  readRunIndex,
  resolveWorkspaceRoot,
  RUN_CANCELLED_EVENT,
  RunIdSchema,
  RunRecordSchema,
  TicketKeySchema,
  type RunRecord,
  type TicketKey,
} from "@qajitsu/core";
import { z } from "zod";
import { loadProject } from "../project.js";

/** A project as the console lists it. */
export interface ConsoleProject {
  readonly slug: string;
  readonly qaDir: string;
  /** The project's runs root, or why it could not be read. */
  readonly runsRoot?: string | undefined;
  /** The project's limit of a calendar month in USD (`budget.month.max_cost_usd`), when it has one. */
  readonly monthLimitUsd?: number | undefined;
  readonly problem?: string | undefined;
}

/** One run in a ticket's list. */
export interface ConsoleRunEntry {
  readonly runId: string;
  readonly createdAt: string;
  readonly status: string;
}

/** What a run's page shows: read from its files, nothing computed (REQ-WEB-01/AC2). */
/**
 * The decision a run recorded (GO, NO-GO or NO DECISION), as `qj run` wrote it in `run.json` data: a string, or an
 * object with a `decision` string.
 *
 * @param data - The run record's data.
 * @returns The decision, or undefined when the run recorded none.
 */
export function recordedDecision(data: Readonly<Record<string, unknown>>): string | undefined {
  const value = data["decision"];
  if (typeof value === "string") return value;
  if (
    typeof value === "object" &&
    value !== null &&
    "decision" in value &&
    typeof value.decision === "string"
  )
    return value.decision;
  return undefined;
}

export interface ConsoleRun {
  readonly record: RunRecord;
  /** Case statuses as the run computed and stored them (`run.json` data.results). */
  readonly results: Readonly<Record<string, string>>;
  readonly matrixMd?: string | undefined;
  readonly hasReport: boolean;
  readonly evidence: readonly {
    readonly path: string;
    readonly kind: string;
    readonly sha256: string;
    readonly bytes: number;
  }[];
  /** Plan versions on disk, newest last, and the approved one. */
  readonly planVersions: readonly number[];
  readonly approvedVersion?: number | undefined;
  readonly audit?: string | undefined;
  readonly publishedUrl?: string | undefined;
  /**
   * A person cancelled the run: its `control/cancel.json` or a `run.cancelled` event in its journal, the two sources
   * the `run-not-cancelled` gate reads (REQ-WEB-12/AC4).
   */
  readonly cancelled: boolean;
  /** Manual steps the run waits for (`manual/<TC>.<S>.pending.json` without an answer, REQ-EXEC-11). */
  readonly manual: readonly ManualPending[];
}

/** A manual step waiting for a person's outcome. */
export interface ManualPending {
  readonly caseId: string;
  readonly stepId: string;
  readonly action: string;
  readonly instructions: string;
  readonly expected: string;
}

const ManualPendingSchema = z.object({
  caseId: z.string().regex(/^TC-\d{2,4}$/),
  stepId: z.string().regex(/^S\d{1,3}$/),
  action: z.string().max(4000),
  instructions: z.string().max(20_000),
  expected: z.string().max(20_000),
});

const pendingManual = async (dir: string): Promise<ManualPending[]> => {
  const names = (await readdir(join(dir, "manual")).catch(() => [] as string[])).sort();
  const out: ManualPending[] = [];
  for (const name of names) {
    const base = /^(TC-\d{2,4}\.S\d{1,3})\.pending\.json$/.exec(name)?.[1];
    if (base === undefined || names.includes(`${base}.answer.json`)) continue;
    // A pending file that is a link is never read.
    const file = join(dir, "manual", name);
    const info = await lstat(file).catch(() => undefined);
    if (info?.isFile() !== true) continue;
    const parsed = ManualPendingSchema.safeParse(await json(file));
    if (parsed.success)
      out.push({
        caseId: parsed.data.caseId,
        stepId: parsed.data.stepId,
        action: parsed.data.action,
        instructions: parsed.data.instructions,
        expected: parsed.data.expected,
      });
  }
  return out;
};

/**
 * The registered projects with their runs roots (REQ-WEB-01/AC1): a project whose configuration does not load is
 * listed with the reason.
 *
 * @param env - The environment (`QAJITSU_HOME`).
 * @param userHome - The user's home: the default QAJitsu home and `~` in configured paths.
 */
export async function consoleProjects(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
): Promise<ConsoleProject[]> {
  const qjHome = qajitsuHome(env, userHome);
  const out: ConsoleProject[] = [];
  for (const record of await listProjects(qjHome)) {
    try {
      const project = await loadProject(dirname(record.qa_dir), {
        slug: record.slug,
        record,
        paths: projectPaths(qjHome, record.slug),
        via: "console",
      });
      out.push({
        slug: record.slug,
        qaDir: record.qa_dir,
        runsRoot: resolveWorkspaceRoot({
          configured: project.config.workspace.root,
          home: userHome,
          cwd: project.qaDir,
        }),
        ...(project.config.budget.month?.max_cost_usd === undefined
          ? {}
          : { monthLimitUsd: project.config.budget.month.max_cost_usd }),
      });
    } catch (error) {
      out.push({
        slug: record.slug,
        qaDir: record.qa_dir,
        problem: error instanceof Error ? error.message.split("\n")[0] : "the configuration does not load",
      });
    }
  }
  return out;
}

/** A project's tickets with their latest run, newest first. */
export async function consoleTickets(
  runsRoot: string,
): Promise<
  { readonly ticket: TicketKey; readonly latest?: ConsoleRunEntry | undefined; readonly runs: number }[]
> {
  const out = [];
  for (const ticket of await listTickets(runsRoot)) {
    const index = await readRunIndex(runsRoot, ticket);
    const latest = index.runs.at(-1);
    out.push({
      ticket,
      runs: index.runs.length,
      ...(latest
        ? { latest: { runId: latest.runId, createdAt: latest.createdAt, status: latest.status } }
        : {}),
    });
  }
  return out.sort((a, b) => (b.latest?.createdAt ?? "").localeCompare(a.latest?.createdAt ?? ""));
}

/** A ticket's runs, newest first. */
export async function consoleRuns(runsRoot: string, ticket: string): Promise<ConsoleRunEntry[]> {
  const key = TicketKeySchema.parse(ticket);
  return (await readRunIndex(runsRoot, key)).runs
    .map((r) => ({ runId: r.runId, createdAt: r.createdAt, status: r.status }))
    .reverse();
}

const json = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

/**
 * One run as its files hold it (REQ-WEB-01/AC1+AC2): the record, the statuses the run computed, the matrix and
 * report it wrote, the evidence manifest, the plan versions and the audit and publish records. Nothing is computed.
 *
 * @param runsRoot - The project's runs root.
 * @param ticket - The ticket key.
 * @param runId - The run id.
 */
export async function consoleRun(
  runsRoot: string,
  ticket: string,
  runId: string,
): Promise<ConsoleRun | undefined> {
  const dir = join(runsRoot, TicketKeySchema.parse(ticket), RunIdSchema.parse(runId));
  const record = RunRecordSchema.safeParse(await json(join(dir, "run.json")));
  if (!record.success) return undefined;
  const data = record.data.data;
  const results =
    typeof data["results"] === "object" && data["results"] !== null
      ? Object.fromEntries(
          Object.entries(data["results"] as Record<string, unknown>).filter(
            (e): e is [string, string] => typeof e[1] === "string",
          ),
        )
      : {};
  const manifest = await json(join(dir, "evidence", "manifest.json"));
  const evidence = Array.isArray(manifest)
    ? manifest.flatMap((m: unknown) => {
        const e = m as { path?: unknown; kind?: unknown; sha256?: unknown; bytes?: unknown };
        return typeof e.path === "string" && typeof e.sha256 === "string"
          ? [
              {
                path: e.path,
                kind: typeof e.kind === "string" ? e.kind : "",
                sha256: e.sha256,
                bytes: Number(e.bytes ?? 0),
              },
            ]
          : [];
      })
    : [];
  const planFiles = await readdir(join(dir, "plan")).catch(() => [] as string[]);
  const planVersions = planFiles
    .map((f) => /^plan\.v(\d+)\.yaml$/.exec(f)?.[1])
    .filter((v): v is string => v !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
  const approved = data["approval"] as { version?: unknown } | undefined;
  const audit = AuditRecordSchema.safeParse(await json(join(dir, "checks", "audit.json")));
  const publish = data["publish"] as { url?: unknown } | undefined;
  return {
    record: record.data,
    results,
    matrixMd: await readFile(join(dir, "report", "matrix.md"), "utf8").catch(() => undefined),
    hasReport: await stat(join(dir, "report", "report.html"))
      .then((i) => i.isFile())
      .catch(() => false),
    evidence,
    planVersions,
    ...(typeof approved?.version === "number" ? { approvedVersion: approved.version } : {}),
    ...(audit.success ? { audit: audit.data.status } : {}),
    ...(typeof publish?.url === "string" ? { publishedUrl: publish.url } : {}),
    cancelled:
      (await lstat(join(dir, "control", "cancel.json")).then(
        (i) => i.isFile(),
        () => false,
      )) ||
      (await readFile(join(dir, "journal", "events.jsonl"), "utf8").catch(() => "")).includes(
        `"event":"${RUN_CANCELLED_EVENT}"`,
      ),
    manual: record.data.status === "running" ? await pendingManual(dir) : [],
  };
}

/** A plan version's Markdown as the plan stage wrote it (`plan/plan.v<n>.md`). */
export async function consolePlan(
  runsRoot: string,
  ticket: string,
  runId: string,
  version: number,
): Promise<string | undefined> {
  if (!Number.isInteger(version) || version < 1) return undefined;
  const dir = join(runsRoot, TicketKeySchema.parse(ticket), RunIdSchema.parse(runId), "plan");
  return readFile(join(dir, `plan.v${String(version)}.md`), "utf8").catch(() => undefined);
}
