import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { ExploreSessionSchema, RunIdSchema, TicketKeySchema, type RunEvent } from "@qajitsu/core";
import { readRunEvents } from "./agent-activity.js";

/** Session ids of exploratory sessions: `S01`, `S02`, ... */
export const SESSION_ID = /^S\d{2,3}$/;

/** A past or running exploratory session in a project's list (REQ-WEB-14/AC4). */
export interface ConsoleExploreSession {
  readonly ticket: string;
  readonly runId: string;
  readonly id: string;
  readonly goal: string;
  readonly startedAt: string;
  /** Unset while it runs. */
  readonly endedAt?: string;
  readonly endReason?: string;
  readonly observations: number;
}

/** What the live page of a session shows (REQ-WEB-14/AC2): computed from the run's journal as it is written. */
export interface ExploreLive {
  readonly id: string;
  readonly goal: string;
  readonly running: boolean;
  readonly endReason?: string;
  /** The actions so far, the newest last. */
  readonly actions: readonly {
    readonly id: string;
    readonly action: string;
    readonly target: string;
    readonly ok: boolean;
    readonly error?: string;
    readonly url: string;
    /** The screenshot after it, a path under the session's evidence folder. */
    readonly screenshot?: string;
  }[];
  /** Observations as they were recorded; never a status. */
  readonly observations: readonly {
    readonly id: string;
    readonly title: string;
    readonly kind: string;
    readonly severity: string;
    readonly description?: string;
    readonly expected?: string;
    readonly actual?: string;
    readonly steps: readonly string[];
  }[];
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Reads a small JSON file without following a link. */
async function readJson(file: string): Promise<unknown> {
  const handle = await open(
    file,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  ).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 8 * 1024 * 1024) return undefined;
    return JSON.parse((await handle.readFile()).toString("utf8")) as unknown;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/** The events of one session: from its `explore.start` to its `explore.end` (a run holds one session at a time). */
function sessionEvents(events: readonly RunEvent[], id: string): RunEvent[] | undefined {
  const start = events.findIndex(
    (e) =>
      e.event === "explore.start" &&
      str((e.details as Record<string, unknown> | undefined)?.["session"]) === id,
  );
  if (start < 0) return undefined;
  const out: RunEvent[] = [];
  for (const e of events.slice(start)) {
    if (e !== events[start] && e.event === "explore.start") break;
    out.push(e);
    if (e.event === "explore.end") break;
  }
  return out;
}

/**
 * A session as it runs or ran (REQ-WEB-14/AC2+AC3): its actions and observations from the journal, the observations'
 * details from `session.json` once it ended. Reads files only.
 *
 * @param runDir - The run's folder.
 * @param id - The session, e.g. S01.
 * @returns undefined for a session the run does not have
 */
export async function exploreLive(runDir: string, id: string): Promise<ExploreLive | undefined> {
  if (!SESSION_ID.test(id)) return undefined;
  const events = sessionEvents(await readRunEvents(runDir), id);
  const record = ExploreSessionSchema.safeParse(await readJson(join(runDir, "explore", id, "session.json")));
  if (events === undefined && !record.success) return undefined;
  const d = (e: RunEvent): Record<string, unknown> => (e.details ?? {}) as Record<string, unknown>;
  const start = events?.[0];
  const end = events?.find((e) => e.event === "explore.end");
  const actions = record.success
    ? record.data.actions.map((a) => ({
        id: a.id,
        action: a.action,
        target: a.target,
        ok: a.ok,
        ...(a.error === undefined ? {} : { error: a.error }),
        url: a.url,
        ...(a.screenshot === undefined ? {} : { screenshot: a.screenshot }),
      }))
    : (events ?? [])
        .filter((e) => e.event === "explore.action")
        .map((e) => ({
          id: str(d(e)["id"]),
          action: str(d(e)["action"]),
          target: str(d(e)["target"]),
          ok: d(e)["ok"] === true,
          ...(typeof d(e)["error"] === "string" ? { error: str(d(e)["error"]) } : {}),
          url: str(d(e)["url"]),
          ...(typeof d(e)["screenshot"] === "string" ? { screenshot: str(d(e)["screenshot"]) } : {}),
        }));
  const observations = record.success
    ? record.data.observations.map((o) => ({ ...o }))
    : (events ?? [])
        .filter((e) => e.event === "explore.observation")
        .map((e) => ({
          id: str(d(e)["id"]),
          title: str(d(e)["title"]),
          kind: str(d(e)["kind"]),
          severity: str(d(e)["severity"]),
          steps: Array.isArray(d(e)["steps"]) ? (d(e)["steps"] as unknown[]).map(str) : [],
        }));
  const endReason = record.success
    ? record.data.endReason
    : end === undefined
      ? undefined
      : str(d(end)["endReason"]);
  return {
    id,
    goal: record.success ? record.data.goal : str(start === undefined ? undefined : d(start)["goal"]),
    running: !record.success && end === undefined,
    ...(endReason === undefined ? {} : { endReason }),
    actions,
    observations,
  };
}

/**
 * A project's exploratory sessions, the newest first (REQ-WEB-14/AC4): goal, when, how it ended and how many
 * observations. Sessions of command-line tools are listed too.
 *
 * @param root - The project's runs root.
 */
export async function exploreSessions(root: string): Promise<ConsoleExploreSession[]> {
  const sessions: ConsoleExploreSession[] = [];
  // Plain folders only, never a link: nothing outside the project's runs is read.
  const folder = async (path: string): Promise<boolean> =>
    (await lstat(path).catch(() => undefined))?.isDirectory() === true;
  for (const ticket of await readdir(root).catch(() => [] as string[])) {
    if (!TicketKeySchema.safeParse(ticket).success || !(await folder(join(root, ticket)))) continue;
    for (const runId of await readdir(join(root, ticket)).catch(() => [] as string[])) {
      if (!RunIdSchema.safeParse(runId).success || !(await folder(join(root, ticket, runId)))) continue;
      const dir = join(root, ticket, runId, "explore");
      if (!(await folder(dir))) continue;
      for (const id of (await readdir(dir).catch(() => [] as string[])).filter((s) => SESSION_ID.test(s))) {
        if (!(await folder(join(dir, id)))) continue;
        const raw = (await readJson(join(dir, id, "session.json"))) as Record<string, unknown> | undefined;
        if (raw !== undefined) {
          sessions.push({
            ticket,
            runId,
            id,
            goal: str(raw["goal"]),
            startedAt: str(raw["startedAt"]),
            ...(typeof raw["endedAt"] === "string" ? { endedAt: raw["endedAt"] } : {}),
            ...(typeof raw["endReason"] === "string" ? { endReason: raw["endReason"] } : {}),
            observations: Array.isArray(raw["observations"]) ? raw["observations"].length : 0,
          });
          continue;
        }
        const live = await exploreLive(join(root, ticket, runId), id);
        if (live === undefined) continue;
        const started = sessionEvents(await readRunEvents(join(root, ticket, runId)), id)?.[0]?.ts ?? "";
        sessions.push({
          ticket,
          runId,
          id,
          goal: live.goal,
          startedAt: started,
          ...(live.endReason === undefined ? {} : { endReason: live.endReason }),
          observations: live.observations.length,
        });
      }
    }
  }
  return sessions.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** How long a session took, in whole minutes and seconds, or "running". */
export const sessionDuration = (s: ConsoleExploreSession): string => {
  if (s.endedAt === undefined) return s.endReason === undefined ? "running" : "";
  const ms = Date.parse(s.endedAt) - Date.parse(s.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const sec = Math.round(ms / 1000);
  return `${String(Math.floor(sec / 60))} min ${String(sec % 60)} s`;
};

/**
 * The screenshot after an action of a session (REQ-WEB-14/AC2+AC3): a PNG of the session's evidence folder, named as
 * an action's screenshot; only a regular file inside that folder, never a link.
 *
 * @param runDir - The run's folder.
 * @param id - The session.
 * @param name - The file name, e.g. A03.png.
 */
export async function sessionScreenshot(
  runDir: string,
  id: string,
  name: string,
): Promise<Buffer | undefined> {
  if (!SESSION_ID.test(id) || !/^A\d{2,3}\.png$/.test(name)) return undefined;
  const folder = await realpath(join(runDir, "explore", id, "evidence")).catch(() => undefined);
  const run = await realpath(runDir).catch(() => undefined);
  if (folder === undefined || run === undefined || !folder.startsWith(`${run}${sep}`)) return undefined;
  const handle = await open(
    join(folder, name),
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  ).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 20 * 1024 * 1024) return undefined;
    return await handle.readFile();
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}
