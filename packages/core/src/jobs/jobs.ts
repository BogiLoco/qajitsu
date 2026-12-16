import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ConfigError } from "../errors.js";
import { RunIdSchema, TicketKeySchema } from "../identifiers.js";
import { ProjectSlugSchema } from "../projects/registry.js";

/** Id of a console job: `YYYYMMDD-HHMMSS-xxxx` (UTC time plus 4 random base-36 characters; ADR-0020). */
export const JobIdSchema = z
  .string()
  .regex(/^\d{8}-\d{6}-[a-z0-9]{4}$/, "Expected a job id like 20261206-201503-k7f3");

/** Commands the console runs as jobs (REQ-WEB-12/AC1). Short actions (approve, revise, edit, answer) are not jobs. */
export const JobCommandSchema = z.enum([
  "fetch",
  "plan",
  "run",
  "resume",
  "explore",
  "publish",
  "bug",
  // Workflows of a ticket or run (REQ-WEB-15/AC2+AC4).
  "promote",
  "feedback",
  "note",
  "verify-report",
  "reproduce",
  "export",
  "baseline",
  // Project workflows (REQ-WEB-15/AC1).
  "regression",
  "release",
  "map",
  "knowledge",
  // A run's environment built locally, held up while the job runs (REQ-WEB-06/AC3).
  "env",
  // Project jobs, without a ticket (REQ-WEB-13/AC2+AC5+AC6).
  "doctor",
  "init",
  "setup",
]);

/** A command the console runs as a job. */
export type JobCommand = z.infer<typeof JobCommandSchema>;

/**
 * `job.json`, written once by the console when it starts a job (REQ-WEB-12/AC1, ADR-0020): the command, its arguments
 * and who started it. Never environment variables or secret values; extra fields are refused.
 */
export const JobRecordSchema = z.strictObject({
  schema: z.literal(1),
  id: JobIdSchema,
  project: ProjectSlugSchema,
  command: JobCommandSchema,
  /** Arguments after the command, as given to the CLI (`--opt=value`). */
  args: z.array(z.string().max(2000)).max(64),
  ticket: TicketKeySchema.optional(),
  runId: RunIdSchema.optional(),
  startedBy: z.strictObject({
    /** `console`: a person in the console; `mcp`: an external agent through the MCP server (REQ-GEN-16/AC4). */
    via: z.enum(["console", "mcp"]),
    user: z.string().min(1).max(200),
  }),
  startedAt: z.iso.datetime(),
  pid: z.number().int().positive(),
});

/** A console job's record. */
export type JobRecord = z.infer<typeof JobRecordSchema>;

/**
 * `state.json`, written by the job's own process (REQ-WEB-12/AC4): its pid, a heartbeat, the number of the question it
 * waits on, and at the end its exit code. It describes a process, never a test.
 */
export const JobStateSchema = z.strictObject({
  pid: z.number().int().positive(),
  /** When the job's process started, so a pid the system gave to another process is never taken for the job. */
  processStartedAt: z.iso.datetime(),
  heartbeatAt: z.iso.datetime(),
  waiting: z.number().int().nonnegative().optional(),
  end: z.strictObject({ code: z.number().int(), at: z.iso.datetime() }).optional(),
});

/** A console job's state. */
export type JobState = z.infer<typeof JobStateSchema>;

/** `ask/<n>.json`: a question the job asks a person (REQ-WEB-12/AC6). Prompt and context are masked. */
export const JobQuestionSchema = z.strictObject({
  n: z.number().int().nonnegative(),
  prompt: z.string().max(4000),
  /** The answers the command accepts; empty when it takes any short text. */
  answers: z.array(z.string().max(200)).max(20),
  context: z.string().max(200_000),
});

/** A question of a job. */
export type JobQuestion = z.infer<typeof JobQuestionSchema>;

/** `ask/<n>.reply.json`: a person's answer to question `n` (REQ-WEB-12/AC6). */
export const JobReplySchema = z.strictObject({
  n: z.number().int().nonnegative(),
  answer: z.string().max(200),
  by: z.string().min(1).max(200),
});

/** A person's reply to a job's question. */
export type JobReply = z.infer<typeof JobReplySchema>;

/** The journal event of a person's cancel (REQ-WEB-12/AC4): the gate `run-not-cancelled` fails every run that has it. */
export const RUN_CANCELLED_EVENT = "run.cancelled";

/** `<run>/control/cancel.json`: a person asked to cancel the run (REQ-WEB-12/AC4). It carries no status. */
export const RunCancelSchema = z.strictObject({ by: z.string().min(1).max(200), at: z.iso.datetime() });

/** A cancel request of a run. */
export type RunCancel = z.infer<typeof RunCancelSchema>;

/** `<run>/control/step.json`: pause, next step and pace for a run or explore session (REQ-WEB-05/AC7). */
export const StepControlSchema = z.strictObject({
  paused: z.boolean(),
  /** A counter: each increase lets exactly one step through while paused. */
  next: z.number().int().min(0).max(1_000_000_000),
  /** A wait before every step, for a slower pace. */
  paceMs: z.number().int().min(0).max(10_000),
  /** Who set the controls last, and when (journaled with each hold). */
  by: z.string().min(1).max(200).optional(),
  at: z.iso.datetime().optional(),
});

/** Step controls of a run. */
export type StepControl = z.infer<typeof StepControlSchema>;

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/**
 * Creates a job id. Time and randomness are injected so tests are deterministic.
 *
 * @param now - Current time; the UTC date and time to the second are used.
 * @param random - Function returning numbers in [0, 1), e.g. `Math.random`.
 * @returns A job id such as `20261206-201503-k7f3`.
 */
export function createJobId(now: Date, random: () => number): string {
  const date = `${String(now.getUTCFullYear())}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  const time = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let suffix = "";
  for (let i = 0; i < 4; i += 1)
    suffix += alphabet.charAt(Math.min(alphabet.length - 1, Math.floor(random() * alphabet.length)));
  return JobIdSchema.parse(`${date}-${time}-${suffix}`);
}

/** Files of one job in the project home (ADR-0020). */
export interface JobPaths {
  readonly dir: string;
  /** `job.json`, written by the console. */
  readonly record: string;
  /** `state.json`, written by the job. */
  readonly state: string;
  /** The job's output. */
  readonly output: string;
  /** Questions and replies. */
  readonly ask: string;
}

/**
 * Where a job's files live: `<qjHome>/projects/<slug>/jobs/<id>/`.
 *
 * @throws {ConfigError} `JOB_ID_INVALID` when the slug or the id is not valid, so no path can leave the jobs folder.
 */
export function jobPaths(qjHome: string, slug: string, id: string): JobPaths {
  if (!ProjectSlugSchema.safeParse(slug).success || !JobIdSchema.safeParse(id).success)
    throw new ConfigError("JOB_ID_INVALID", `Not a job: ${JSON.stringify(`${slug}/${id}`)}.`, {});
  const dir = join(qjHome, "projects", slug, "jobs", id);
  return {
    dir,
    record: join(dir, "job.json"),
    state: join(dir, "state.json"),
    output: join(dir, "output.log"),
    ask: join(dir, "ask"),
  };
}

/** What a job is doing, as far as the console can tell (REQ-WEB-12/AC2+AC4). Never a test status. */
export type JobLiveness = "running" | "waiting" | "ended" | "interrupted" | "not-responding";

/** How long a job may go without a heartbeat (or, before its first, after it started) and still count as alive. */
export const JOB_HEARTBEAT_TIMEOUT_MS = 30_000;

/** How far apart two readings of a process start time may be and still name the same process. */
const START_TOLERANCE_MS = 2_000;

/** How far ahead of the console's clock a time written by the job may be. */
const CLOCK_SKEW_MS = 5_000;

/**
 * Whether a job runs (ADR-0020, decisions for stage A1). Ended when its state records an end. Otherwise it is alive
 * only while the process holding its pid started when the job's process did (a pid the system gave to another process
 * is never taken for the job), its state names that pid, and its heartbeat is under 30 seconds old. A live process
 * with a stale heartbeat, or one from the future or from before the job started, is not responding; anything else is
 * interrupted.
 *
 * @param input - The job's record, its state if any, the time, and the start time (ms) of the process that holds a pid
 *   now, or undefined when no process holds it.
 */
export function jobLiveness(input: {
  readonly job: JobRecord;
  readonly state?: JobState | undefined;
  readonly now: Date;
  readonly processStart: (pid: number) => number | undefined;
}): JobLiveness {
  const { job, state } = input;
  const now = input.now.getTime();
  if (state?.end !== undefined) return "ended";
  const started = Date.parse(job.startedAt);
  const holder = input.processStart(job.pid);
  if (holder === undefined || started > now + CLOCK_SKEW_MS) return "interrupted";
  if (state === undefined) return now - started <= JOB_HEARTBEAT_TIMEOUT_MS ? "running" : "interrupted";
  if (state.pid !== job.pid) return "interrupted";
  if (Math.abs(holder - Date.parse(state.processStartedAt)) > START_TOLERANCE_MS) return "interrupted";
  const beat = Date.parse(state.heartbeatAt);
  if (beat > now + CLOCK_SKEW_MS || beat < started - CLOCK_SKEW_MS || now - beat > JOB_HEARTBEAT_TIMEOUT_MS)
    return "not-responding";
  return state.waiting === undefined ? "running" : "waiting";
}

/** One job as read from disk: its record and state, or the problem that kept them from being read. */
export interface StoredJob {
  readonly project: string;
  readonly id: string;
  readonly job?: JobRecord;
  readonly state?: JobState;
  readonly problem?: string;
}

const isMissing = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

/** Reads and validates a JSON file; undefined only when it does not exist. */
const readJson = async <T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> => {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  return schema.parse(JSON.parse(text));
};

/** Lists a folder; empty only when it does not exist. */
const list = async (dir: string): Promise<string[]> => {
  try {
    return await readdir(dir);
  } catch (error) {
    if (isMissing(error)) return [];
    throw new ConfigError("JOBS_UNREADABLE", `QAJitsu cannot list ${dir}; jobs there cannot be counted.`, {
      dir,
    });
  }
};

/**
 * Every job of every project in the QAJitsu home, sorted by project and id (REQ-WEB-12/AC2+AC4). A job whose files
 * cannot be read is listed with the problem, never dropped or guessed; folders that are not job ids are skipped.
 *
 * @param qjHome - The QAJitsu home.
 * @throws {ConfigError} `JOBS_UNREADABLE` when a folder exists but cannot be listed: its jobs cannot be counted, so the
 *   console's limits must not see zero.
 */
export async function readJobs(qjHome: string): Promise<StoredJob[]> {
  const out: StoredJob[] = [];
  const projects = await list(join(qjHome, "projects"));
  for (const project of projects.filter((p) => ProjectSlugSchema.safeParse(p).success).sort()) {
    const ids = await list(join(qjHome, "projects", project, "jobs"));
    for (const id of ids.filter((i) => JobIdSchema.safeParse(i).success).sort()) {
      const paths = jobPaths(qjHome, project, id);
      let job: JobRecord | undefined;
      try {
        job = await readJson(paths.record, JobRecordSchema);
      } catch {
        out.push({ project, id, problem: "job.json cannot be read" });
        continue;
      }
      if (job === undefined) {
        out.push({ project, id, problem: "job.json is missing" });
        continue;
      }
      // A record copied into another job's folder would point the console at another job's process.
      if (job.project !== project || job.id !== id) {
        out.push({ project, id, problem: "job.json does not match its folder" });
        continue;
      }
      try {
        const state = await readJson(paths.state, JobStateSchema);
        out.push(state === undefined ? { project, id, job } : { project, id, job, state });
      } catch {
        out.push({ project, id, job, problem: "state.json cannot be read" });
      }
    }
  }
  return out;
}
