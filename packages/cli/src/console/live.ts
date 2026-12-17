import { constants as fsConstants } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  maskCredentials,
  loadApprovedPlan,
  openRunWorkspace,
  parseEventLines,
  processAlive,
  readHolder,
  TicketKeySchema,
} from "@qajitsu/core";
import { z } from "zod";
import { computeWatchProgress, type WatchProgress } from "../commands/watch.js";
import { readRunVerdict } from "./verdict-view.js";

/**
 * The live progress of a run for the console (REQ-WEB-05, REQ-OBS-09, ADR-0020): computed from the run's journal as
 * `qj watch` computed it, outcomes preliminary while it runs. Statuses appear only once the run wrote its results,
 * and then from the verdict computed now from its files (the auditor's and canary's downgrades included), never from
 * the raw statuses in `run.json`. Nothing here writes anything.
 *
 * @param env - The environment (`QAJITSU_HOME`).
 * @param userHome - The user's home.
 * @param target - The project's runs root, slug, ticket and run.
 * @param now - The clock (epoch ms).
 * @param finals - Verdicts already computed, by run folder: a finished run is computed once.
 * @returns The progress, or `undefined` when the run has no approved plan to follow yet.
 */
export async function liveProgress(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  target: { readonly root: string; readonly slug: string; readonly ticket: string; readonly runId: string },
  now: number,
  finals: Map<string, ReadonlyMap<string, string>>,
  mask: (text: string) => string = maskCredentials,
): Promise<LiveView | undefined> {
  const ticket = TicketKeySchema.safeParse(target.ticket);
  if (!ticket.success) return undefined;
  const ws = await openRunWorkspace(target.root, ticket.data, target.runId).catch(() => undefined);
  if (ws === undefined) return undefined;
  const plan = await loadApprovedPlan(ws).then(
    (p) => p.plan,
    () => undefined,
  );
  if (plan === undefined) return undefined;
  const { events } = parseEventLines(
    await readFile(ws.path("journal", "events.jsonl"), "utf8").catch(() => ""),
  );
  let final = finals.get(ws.dir);
  if (final === undefined && ws.record.data["results"] !== undefined) {
    const v = await readRunVerdict(env, userHome, target.slug, target.ticket, target.runId);
    if (!("problem" in v)) {
      final = new Map(v.cases.map((c) => [c.caseId, c.status]));
      finals.set(ws.dir, final);
    }
  }
  const holder = await readHolder(ws.path("run.lock"));
  const screenshots = new Set<string>();
  const frames = new Set<string>();
  for (const c of plan.cases) {
    const info = await lstat(ws.path("live", `${c.id}.png`)).catch(() => undefined);
    if (info?.isFile() === true) screenshots.add(c.id);
    const frame = await lstat(ws.path("live", `${c.id}.frame.png`)).catch(() => undefined);
    if (frame?.isFile() === true) frames.add(c.id);
  }
  // Every text masked as a value, before it is rendered or serialized (never the finished document or JSON).
  // REQ-WEB-05/AC2: the latest API calls of each case, as the runtime reported them (masked there, masked again).
  const calls: LiveViewCall[] = [];
  for (const c of plan.cases) {
    const file = ws.path("live", `${c.id}.calls.json`);
    const info = await lstat(file).catch(() => undefined);
    if (info?.isFile() !== true || info.size > 1024 * 1024) continue;
    const parsed = LiveCallsSchema.safeParse(
      await readFile(file, "utf8").then(
        (t) => JSON.parse(t) as unknown,
        () => undefined,
      ),
    );
    if (parsed.success)
      for (const call of parsed.data.slice(-MAX_CALLS_PER_CASE)) calls.push({ caseId: c.id, ...call });
  }
  // REQ-WEB-05/AC2: the latest output of each case's sandbox (masked by the runner, masked again here).
  const output: { caseId: string; lines: string[] }[] = [];
  for (const c of plan.cases) {
    const file = ws.path("live", `${c.id}.output.log`);
    const info = await lstat(file).catch(() => undefined);
    if (info?.isFile() !== true || info.size > 256 * 1024) continue;
    const lines = (await readFile(file, "utf8").catch(() => ""))
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "")
      .slice(-MAX_OUTPUT_LINES);
    // Control characters, terminal escapes and direction overrides never reach the page: text cannot hide or reorder.
    if (lines.length > 0) output.push({ caseId: c.id, lines: lines.map((l) => printable(l).slice(0, 2000)) });
  }
  const progress = maskStrings(mask, {
    ...computeWatchProgress({
      ticket: ws.ticket,
      runId: ws.runId,
      plan,
      events,
      running: holder !== undefined && processAlive(holder),
      final,
      screenshots,
      now,
    }),
    calls,
    output,
  });
  // REQ-WEB-05/AC6: a case with a live frame shows it; otherwise its latest step screenshot, labelled as such.
  return { ...progress, cases: progress.cases.map((c) => ({ ...c, live: frames.has(c.id) })) };
}

/** The most calls of one case the live view shows. */
const MAX_CALLS_PER_CASE = 10;

const LiveCallsSchema = z.array(
  z.strictObject({
    stepId: z.string().max(20),
    method: z.string().max(10),
    url: z.string().max(4000),
    status: z.number().int(),
    durationMs: z.number().nonnegative(),
    kind: z.literal("page").optional(),
  }),
);

/** An API call of a case as the live view shows it (REQ-WEB-05/AC2). */
export interface LiveViewCall {
  readonly caseId: string;
  readonly stepId: string;
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly durationMs: number;
  /** `page` for a request of the case's browser; an API call has none. */
  readonly kind?: "page" | undefined;
}

/**
 * What the live view shows: the run's progress with, per case, whether a live frame is there (REQ-WEB-05/AC6), and
 * the latest API calls of its cases (AC2).
 */
export type LiveView = Omit<WatchProgress, "cases"> & {
  readonly cases: readonly (WatchProgress["cases"][number] & { readonly live: boolean })[];
  readonly calls: readonly LiveViewCall[];
  /**
   * The latest lines each case's sandbox printed (REQ-WEB-05/AC2): untrusted text from the test code, by case, never a
   * status.
   */
  readonly output: readonly { readonly caseId: string; readonly lines: readonly string[] }[];
};

/** A line without terminal escapes, control characters or direction overrides. */
const printable = (line: string): string =>
  line
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");

/** The most output lines of one case the live view shows. */
const MAX_OUTPUT_LINES = 40;

/** Masks every string in a value, keys left as they are. */
export function maskStrings<T>(mask: (text: string) => string, value: T): T {
  if (typeof value === "string") return mask(value) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => maskStrings(mask, v)) as T;
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, maskStrings(mask, v as unknown)]),
    ) as T;
  return value;
}

/**
 * A case's latest live screenshot (`<run>/live/<case>.png`, written masked by the trusted parent, never evidence):
 * only a regular file, never a link.
 */
export async function liveScreenshot(
  runDir: string,
  caseId: string,
  kind: "screenshot" | "frame" = "screenshot",
): Promise<Buffer | undefined> {
  if (!/^TC-\d{2,4}$/.test(caseId)) return undefined;
  const folder = await lstat(join(runDir, "live")).catch(() => undefined);
  if (folder?.isDirectory() !== true) return undefined;
  // Opened without following a link and read from that handle: a file swapped in between is never served.
  const handle = await open(
    join(runDir, "live", kind === "frame" ? `${caseId}.frame.png` : `${caseId}.png`),
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  ).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > 20 * 1024 * 1024) return undefined;
    return await handle.readFile();
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/**
 * The console's one script (ADR-0020 decision 6), served from its own origin: it follows a run's live stream and
 * writes what it gets into the page as text, never as HTML. Without it the page refreshes itself.
 */
export const LIVE_JS = `"use strict";
(() => {
  const root = document.getElementById("live");
  if (!root || typeof EventSource !== "function") return;
  const text = (sel, value) => { const el = root.querySelector(sel); if (el) el.textContent = value; };
  const source = new EventSource(root.dataset.events);
  source.addEventListener("progress", (message) => {
    let p;
    try { p = JSON.parse(message.data); } catch { return; }
    // The script runs and the stream answers: a reader can tell the page follows the run.
    text("[data-live=link]", "live updates on");
    text("[data-live=state]", p.state);
    text("[data-live=elapsed]", Math.round(p.elapsedMs / 1000) + " s");
    text("[data-live=last]", p.lastEvent ? p.lastEvent.event + " at " + p.lastEvent.at : "–");
    text("[data-live=quiet]", p.state === "running" && p.quietMs > 60000 ? "no event for " + Math.round(p.quietMs / 1000) + " s" : "");
    for (const c of p.cases) {
      const row = root.querySelector('tr[data-case="' + CSS.escape(c.id) + '"]');
      if (!row) continue;
      const cell = (name, value) => { const el = row.querySelector("[data-col=" + name + "]"); if (el) el.textContent = value; };
      cell("state", c.state + (c.attempt ? " (attempt " + c.attempt + ")" : ""));
      cell("step", c.step ? c.step.id + ": " + c.step.action : "");
      cell("outcome", c.status ? c.status : c.preliminary ? "preliminary: " + c.preliminary : "");
      const img = row.querySelector("img");
      if (img && (c.live || c.screenshot)) {
        img.hidden = false;
        img.src = (c.live ? img.dataset.frame : img.dataset.src) + "?t=" + Date.now();
      }
      cell("screen", c.live ? "live" : c.screenshot ? "latest screenshot" : "");
    }
    const calls = root.querySelector("tbody[data-live=calls]");
    if (calls && Array.isArray(p.calls)) {
      calls.replaceChildren(...p.calls.map((c) => {
        const tr = document.createElement("tr");
        for (const v of [c.caseId, c.stepId, c.method + (c.kind === "page" ? " (page)" : ""), c.url, c.status === 0 ? "failed" : String(c.status), Math.round(c.durationMs) + " ms"]) {
          const td = document.createElement("td");
          td.textContent = v;
          tr.appendChild(td);
        }
        return tr;
      }));
    }
    const out = root.querySelector("[data-live=output]");
    if (out && Array.isArray(p.output)) {
      out.replaceChildren(...p.output.map((o) => {
        const block = document.createElement("div");
        const name = document.createElement("h4");
        name.textContent = o.caseId;
        const pre = document.createElement("pre");
        pre.textContent = o.lines.join("\\n");
        block.append(name, pre);
        return block;
      }));
    }
    if (p.state === "finished" || p.state === "stopped") source.close();
  });
})();
`;
