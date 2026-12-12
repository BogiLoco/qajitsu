import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";

/** The most of a log the console reads: its end. */
const MAX_LOG_BYTES = 2 * 1024 * 1024;
/** The most lines a filtered view shows. */
const MAX_LINES = 2000;

/** Levels a person filters by. */
export type LogLevel = "error" | "warn" | "info";

/** One line of a run's log as the console shows it. */
export interface LogLine {
  readonly level: LogLevel;
  readonly text: string;
}

const NAME = /^[\w.-]{1,100}\.(log|txt|jsonl)$/;

/**
 * The logs of a run (REQ-WEB-05/AC3): QAJitsu's own log (`qajitsu.log`), the services of a built environment and the
 * hooks, as regular files of `<run>/logs/` (never a link).
 */
export async function runLogFiles(runDir: string): Promise<string[]> {
  const dir = join(runDir, "logs");
  const folder = await lstat(dir).catch(() => undefined);
  if (folder?.isDirectory() !== true) return [];
  const out: string[] = [];
  for (const name of (await readdir(dir).catch(() => [] as string[])).sort()) {
    if (!NAME.test(name)) continue;
    const info = await lstat(join(dir, name)).catch(() => undefined);
    if (info?.isFile() === true) out.push(name);
  }
  return out;
}

/**
 * Reads the end of one log of a run (at most 2 MB), without following a link, from the opened file only.
 *
 * @returns The text, or `undefined` for a name that is not one of the run's logs.
 */
export async function readRunLog(runDir: string, name: string): Promise<string | undefined> {
  if (!NAME.test(name)) return undefined;
  const handle = await open(
    join(runDir, "logs", name),
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  ).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1) return undefined;
    const length = Math.min(info.size, MAX_LOG_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, info.size - length);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

/** pino's numeric levels. */
const levelOf = (n: unknown): LogLevel =>
  typeof n === "number" ? (n >= 50 ? "error" : n >= 40 ? "warn" : "info") : "info";

/**
 * The lines of a log a person asked for (REQ-WEB-05/AC3): QAJitsu's JSON lines by their level and fields, other logs by
 * their words; filtered by the lowest level, a case and a text (any case), the newest last.
 *
 * @param text - The log's text.
 * @param filter - The lowest level, a case id and a text to look for.
 */
export function filterLog(
  text: string,
  filter: {
    readonly level?: LogLevel | undefined;
    readonly caseId?: string | undefined;
    readonly q?: string | undefined;
  },
): LogLine[] {
  const rank = { info: 0, warn: 1, error: 2 } as const;
  const q = filter.q?.toLowerCase();
  const lines: LogLine[] = [];
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    let level: LogLevel = /\berror\b|\bfatal\b/i.test(raw)
      ? "error"
      : /\bwarn(ing)?\b/i.test(raw)
        ? "warn"
        : "info";
    let shown = raw;
    let caseOf: string | undefined;
    if (raw.startsWith("{"))
      try {
        const json = JSON.parse(raw) as Record<string, unknown>;
        level = levelOf(json["level"]);
        caseOf = typeof json["caseId"] === "string" ? json["caseId"] : undefined;
        const msg = typeof json["msg"] === "string" ? json["msg"] : "";
        const time = typeof json["time"] === "number" ? new Date(json["time"]).toISOString() : "";
        const rest = Object.fromEntries(
          Object.entries(json).filter(([k]) => !["level", "msg", "time", "pid", "hostname"].includes(k)),
        );
        shown =
          `${time} ${level.toUpperCase()} ${msg}${Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : ""}`.trim();
      } catch {
        // Not JSON after all: the line as it is.
      }
    if (filter.level !== undefined && rank[level] < rank[filter.level]) continue;
    if (filter.caseId !== undefined && caseOf !== filter.caseId && !raw.includes(filter.caseId)) continue;
    if (q !== undefined && q !== "" && !shown.toLowerCase().includes(q)) continue;
    lines.push({ level, text: shown });
  }
  return lines.slice(-MAX_LINES);
}
