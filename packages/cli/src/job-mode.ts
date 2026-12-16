import { randomBytes } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { lstat, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  ConfigError,
  JobIdSchema,
  JobReplySchema,
  ProjectSlugSchema,
  QajitsuError,
  qajitsuHome,
  type JobState,
} from "@qajitsu/core";
import { createMasker, type Masker } from "@qajitsu/steps";
import { processStartOf } from "./console/jobs.js";
import { openPrivateFile } from "./private-file.js";

/** How often a job writes its heartbeat (ADR-0020, decisions for stage A1). */
export const JOB_HEARTBEAT_MS = 5_000;

/** The most output kept as the context of the next question. */
const CONTEXT_CHARS = 200_000;

/** The CLI in a job the console started (`QAJITSU_JOB_DIR`, ADR-0020). */
export interface JobMode {
  /** The job's id (its folder name). */
  readonly id: string;
  /**
   * The one masker of this process. The CLI passes it to every command (`ports.masker`), which registers the secrets it
   * resolves in it, so the job's output and questions are masked with them.
   */
  readonly masker: Masker;
  /** Writes masked output to stdout, which the console captures into the job's log. */
  readonly write: (text: string) => void;
  /** Writes masked output to stderr. */
  readonly writeError: (text: string) => void;
  /** Asks a person through the console and waits for the reply; with `answers`, only one of them is taken. */
  readonly ask: (question: string, answers?: readonly string[]) => Promise<string>;
  /** Masks the job's log with the secrets this process knows, then records the exit code once. */
  readonly finish: (code: number) => Promise<void>;
  /** Records the exit code at once, for a process that is exiting (no awaiting possible). */
  readonly finishNow: (code: number) => void;
  /** Stops the heartbeat. */
  readonly stop: () => void;
}

const uid = (): number | undefined => (typeof process.getuid === "function" ? process.getuid() : undefined);

/** Writes a file atomically, readable by its owner only. */
const writePrivate = async (path: string, text: string): Promise<void> => {
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, text, { mode: 0o600, flag: "wx" });
  await rename(temp, path);
};

/**
 * The job folder must be `<qjHome>/projects/<slug>/jobs/<id>`: real folders (no link on the way) of this user, none of
 * them writable by others, and the job folder itself closed to others.
 */
async function checkJobDir(jobDir: string, qjHome: string): Promise<string> {
  const refuse = (): never => {
    throw new ConfigError("JOB_DIR_INVALID", `${jobDir} is not a job folder of this QAJitsu home.`, {
      jobDir,
    });
  };
  const id = basename(jobDir);
  const slug = basename(dirname(dirname(jobDir)));
  if (!JobIdSchema.safeParse(id).success || !ProjectSlugSchema.safeParse(slug).success) refuse();
  const home = await realpath(qjHome).catch(() => undefined);
  if (home === undefined) return refuse();
  const parts = [
    join(home, "projects"),
    join(home, "projects", slug),
    join(home, "projects", slug, "jobs"),
    join(home, "projects", slug, "jobs", id),
  ];
  const me = uid();
  for (const [i, part] of parts.entries()) {
    const info = await lstat(part).catch(() => undefined);
    const closed = i === parts.length - 1 ? 0o077 : 0o022;
    if (
      info === undefined ||
      !info.isDirectory() ||
      (info.mode & closed) !== 0 ||
      (me !== undefined && info.uid !== me)
    )
      refuse();
  }
  if ((await realpath(jobDir).catch(() => undefined)) !== parts[parts.length - 1]) refuse();
  return id;
}

/**
 * Turns on job mode for a CLI process the console started (REQ-WEB-12, ADR-0020): a heartbeat in `state.json` with this
 * process's pid and start time, output masked with one masker, questions asked through `ask/<n>.json` and answered
 * by `ask/<n>.reply.json`, and at the end the exit code. The state describes the process, never a test. The job's log
 * is written by the console from this process's output; the console scans it again when the job has ended.
 *
 * @throws {ConfigError} `JOB_DIR_INVALID` when `jobDir` is not a private job folder of `qjHome`.
 */
export async function enterJobMode(options: {
  readonly jobDir: string;
  readonly qjHome: string;
  readonly masker: Masker;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly now?: () => Date;
  readonly pid?: number;
  /**
   * When this process started. By default as the system reports it ({@link processStart}), the reading the console
   * compares with; when it cannot tell, now minus this process's uptime.
   */
  readonly processStartedAt?: Date;
  /** The system's start time of a process (`ps`); injected by tests. */
  readonly processStart?: (pid: number) => Promise<number | "unknown" | undefined>;
  readonly heartbeatMs?: number;
  readonly pollMs?: number;
}): Promise<JobMode> {
  const id = await checkJobDir(options.jobDir, options.qjHome);
  const now = options.now ?? (() => new Date());
  const pid = options.pid ?? process.pid;
  const reported =
    options.processStartedAt === undefined ? await (options.processStart ?? processStartOf)(pid) : undefined;
  const started =
    options.processStartedAt ??
    (typeof reported === "number" ? new Date(reported) : new Date(Date.now() - process.uptime() * 1000));
  const statePath = join(options.jobDir, "state.json");
  const askDir = join(options.jobDir, "ask");
  const { masker } = options;
  let waiting: number | undefined;
  let context = "";
  let next = 0;
  let ended = false;

  const stateText = (end?: JobState["end"]): string =>
    `${JSON.stringify({
      pid,
      processStartedAt: started.toISOString(),
      heartbeatAt: now().toISOString(),
      ...(waiting === undefined ? {} : { waiting }),
      ...(end === undefined ? {} : { end }),
    })}\n`;
  // Every state write goes through one queue, so a heartbeat in flight never lands over a newer state or the end.
  let queue: Promise<void> = Promise.resolve();
  const writeState = (): Promise<void> => {
    queue = queue
      .then(async () => {
        if (!ended) await writePrivate(statePath, stateText());
      })
      .catch(() => undefined);
    return queue;
  };
  const writeEndNow = (code: number): void => {
    if (ended) return;
    ended = true;
    waiting = undefined;
    const temp = `${statePath}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(temp, stateText({ code, at: now().toISOString() }), { mode: 0o600, flag: "wx" });
    renameSync(temp, statePath);
  };
  await writeState();
  const timer = setInterval(() => {
    void writeState();
  }, options.heartbeatMs ?? JOB_HEARTBEAT_MS);
  timer.unref();

  const out = (sink: (text: string) => void) => (text: string) => {
    const masked = masker.maskText(text);
    context = (context + masked).slice(-CONTEXT_CHARS);
    sink(masked);
  };
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const remove = (path: string) => rm(path, { force: true }).catch(() => undefined);

  const ask = async (question: string, answers: readonly string[] = []): Promise<string> => {
    const n = next;
    next += 1;
    await mkdir(askDir, { recursive: true, mode: 0o700 });
    const replyPath = join(askDir, `${String(n)}.reply.json`);
    // A reply left from before this question was asked never answers it.
    await remove(replyPath);
    await writePrivate(
      join(askDir, `${String(n)}.json`),
      `${JSON.stringify({ n, prompt: masker.maskText(question), answers: [...answers], context: masker.maskText(context) })}\n`,
    );
    context = "";
    waiting = n;
    await writeState();
    for (;;) {
      await sleep(options.pollMs ?? 500);
      const found = await openPrivateFile(replyPath);
      if (found === "missing") continue;
      if (found === "refused") {
        // A reply file others could read or write, or a link, is never taken: removed, so a proper one can be written.
        await remove(replyPath);
        continue;
      }
      let json: unknown;
      try {
        json = JSON.parse(found.text);
      } catch {
        // Possibly still being written: read again on the next round.
        continue;
      }
      const parsed = JobReplySchema.safeParse(json);
      const reply = parsed.success ? parsed.data : undefined;
      if (reply?.n !== n || (answers.length > 0 && !answers.includes(reply.answer))) {
        // Not an answer to this question: removed, so the console can reply again.
        await remove(replyPath);
        continue;
      }
      waiting = undefined;
      await writeState();
      return reply.answer;
    }
  };

  return {
    id,
    masker,
    write: out(options.stdout),
    writeError: out(options.stderr),
    ask,
    finish: async (code: number) => {
      clearInterval(timer);
      await queue;
      // Only this process knows the secret values: tools it started may have printed some past its writers. Lines a
      // tool still writes after this are lost, never left raw; the console scans the log for credentials again.
      const log = await openPrivateFile(join(options.jobDir, "output.log"), 64 * 1024 * 1024).catch(
        () => "refused" as const,
      );
      if (typeof log !== "string") {
        const masked = masker.maskText(log.text);
        if (masked !== log.text)
          await writePrivate(join(options.jobDir, "output.log"), masked).catch(() => undefined);
      }
      writeEndNow(code);
    },
    finishNow: (code: number) => {
      clearInterval(timer);
      writeEndNow(code);
    },
    stop: () => {
      clearInterval(timer);
    },
  };
}

/**
 * Job mode as the CLI's entry point starts it: on when `QAJITSU_JOB_DIR` is set. A folder that is not a job folder of
 * this QAJitsu home stops the CLI with a plain error line (exit 3), never a stack trace.
 *
 * @returns The job, nothing outside job mode, or the error line to print before exiting with 3.
 */
export async function jobModeFromEnv(options: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}): Promise<{ readonly job?: JobMode; readonly error?: string }> {
  const jobDir = options.env["QAJITSU_JOB_DIR"];
  if (jobDir === undefined || jobDir === "") return {};
  try {
    return {
      job: await enterJobMode({
        jobDir,
        qjHome: qajitsuHome(options.env, options.home),
        masker: createMasker(),
        stdout: options.stdout,
        stderr: options.stderr,
      }),
    };
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    return { error: `Error${code}: ${error instanceof Error ? error.message : String(error)}\n` };
  }
}
