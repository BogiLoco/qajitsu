import { constants as fsConstants } from "node:fs";
import { open } from "node:fs/promises";
import { jobPaths } from "@qajitsu/core";
import type { ConsoleJob } from "./jobs.js";

/** The most of a file the console reads: its tail. */
const TAIL_BYTES = 200 * 1024;

/** An environment started locally from the console (`qj env up` as a job), with what its output says (REQ-WEB-06). */
export interface LocalEnvJob {
  readonly id: string;
  readonly ticket?: string | undefined;
  readonly runId?: string | undefined;
  readonly startedAt: string;
  readonly startedBy: string;
  /** running, waiting, ended, interrupted or not-responding. */
  readonly liveness?: string | undefined;
  /** The exit code once it ended: 0 started and stopped, 2 did not start (BLOCKED), 3 errors. */
  readonly code?: number | undefined;
  /** The base URL it printed once up. */
  readonly baseUrl?: string | undefined;
  /** Why it did not start, and the log lines it named (REQ-WEB-06/AC4, REQ-ENV-04). */
  readonly blocked?: { readonly reason: string; readonly logs: readonly string[] } | undefined;
}

/** The tail of a file, read without following a link; undefined when it is not a readable regular file. */
async function tail(file: string): Promise<string | undefined> {
  const handle = await open(
    file,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  ).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile()) return undefined;
    const length = Math.min(info.size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, info.size - length);
    return buffer.toString("utf8");
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/**
 * What an `env up` job's output says: the base URL once up, or why the environment did not start with the logs it
 * named (the lines `qj env up` prints, REQ-ENV-04). Pure.
 *
 * @param output - The job's output (masked by the job as it was written).
 */
export function parseEnvUpOutput(output: string): Pick<LocalEnvJob, "baseUrl" | "blocked"> {
  const lines = output.split("\n");
  const up = lines
    .map((l) => /^Environment \S+ is up; base URL (\S+)$/.exec(l)?.[1])
    .findLast((u) => u !== undefined);
  const at = lines.findLastIndex((l) => l.startsWith("The environment did not start: "));
  if (at < 0) return up === undefined ? {} : { baseUrl: up };
  const reason = (lines[at] ?? "").slice("The environment did not start: ".length);
  const logs: string[] = [];
  for (const l of lines.slice(at + 1)) {
    const m = /^ {2}log: (.*)$/.exec(l);
    if (m?.[1] === undefined) break;
    logs.push(m[1]);
  }
  return { blocked: { reason, logs } };
}

/**
 * The project's environments started from the console (REQ-WEB-06/AC3+AC4): every `env up` job, newest first, with
 * its state, the base URL once up, and the reason of a start that failed.
 *
 * @param qjHome - The QAJitsu home.
 * @param slug - The project.
 * @param jobs - The console's jobs with their liveness.
 */
export async function localEnvJobs(
  qjHome: string,
  slug: string,
  jobs: readonly ConsoleJob[],
): Promise<LocalEnvJob[]> {
  const out: LocalEnvJob[] = [];
  for (const j of jobs) {
    const record = j.job;
    if (j.project !== slug || record?.command !== "env") continue;
    const output = (await tail(jobPaths(qjHome, slug, j.id).output)) ?? "";
    out.push({
      id: j.id,
      ticket: record.ticket,
      runId: record.runId,
      startedAt: record.startedAt,
      startedBy: record.startedBy.user,
      liveness: j.liveness,
      code: j.state?.end?.code,
      ...parseEnvUpOutput(output),
    });
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
