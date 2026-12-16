import { constants as fsConstants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { parseEventLines, type RunEvent } from "@qajitsu/core";

/** One tool call of an agent as the console shows it (REQ-WEB-16/AC1). Text only, masked before it is shown. */
export interface AgentToolCall {
  readonly at: string;
  readonly stage: string;
  readonly role: string;
  readonly tool: string;
  /** The arguments as the guard journaled them (masked and cut there), as JSON text. */
  readonly args: string;
  readonly outcome: "allowed" | "denied";
  /** The result summary of an allowed call, once it returned. */
  readonly result?: string;
  /** The rule that denied a call: its code and reason (REQ-WEB-16/AC2). */
  readonly rule?: string;
  /** From the call to its result, when it returned. */
  readonly durationMs?: number;
}

/** The most bytes of a journal the view reads (its newest part). */
const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;

/** Every string in a value masked, before the value becomes text (JSON escapes would hide a secret from the masker). */
const maskDeep = (value: unknown, mask: (text: string) => string): unknown => {
  if (typeof value === "string") return mask(value);
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, mask));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [mask(k), maskDeep(v, mask)]));
  return value;
};

/**
 * The agents' tool calls of a run in order (REQ-WEB-16/AC1+AC2): a projection of the journal's `tool_allowed`,
 * `tool_result` and `tool_denied` events, each result paired with the newest open call of the same agent and tool.
 * The journal itself is never served (ADR-0019).
 *
 * @param events - The run's journal events.
 * @param mask - Masks each string of a call before it becomes text (the journal masked them already; this is again).
 */
export function agentActivity(
  events: readonly RunEvent[],
  mask: (text: string) => string = (t) => t,
): AgentToolCall[] {
  const text = (value: unknown): string => {
    const masked = maskDeep(value, mask);
    return masked === undefined ? "" : typeof masked === "string" ? masked : JSON.stringify(masked);
  };
  const calls: (AgentToolCall & { result?: string; durationMs?: number })[] = [];
  const open: { index: number; key: string; at: number }[] = [];
  for (const e of events) {
    if (e.actor.kind !== "agent" || !["tool_allowed", "tool_result", "tool_denied"].includes(e.event))
      continue;
    const d = (e.details ?? {}) as Record<string, unknown>;
    const tool = text(d["tool"]);
    const key = `${e.stage}\u0000${e.actor.name}\u0000${tool}`;
    if (e.event === "tool_allowed") {
      open.push({ index: calls.length, key, at: Date.parse(e.ts) });
      calls.push({
        at: e.ts,
        stage: e.stage,
        role: e.actor.name,
        tool,
        args: text(d["args"]),
        outcome: "allowed",
      });
    } else if (e.event === "tool_denied") {
      const code = text(d["code"]);
      const reason = text(d["reason"]);
      calls.push({
        at: e.ts,
        stage: mask(e.stage),
        role: mask(e.actor.name),
        tool,
        args: text(d["args"]),
        outcome: "denied",
        rule: reason === "" ? code : `${code}: ${reason}`,
      });
    } else {
      const i = open.map((o) => o.key).lastIndexOf(key);
      const pending = i < 0 ? undefined : open.splice(i, 1)[0];
      const call = pending === undefined ? undefined : calls[pending.index];
      if (pending === undefined || call === undefined) continue;
      const took = Date.parse(e.ts) - pending.at;
      calls[pending.index] = {
        ...call,
        result: text(d["result"]),
        ...(Number.isFinite(took) && took >= 0 ? { durationMs: took } : {}),
      };
    }
  }
  return calls;
}

/**
 * Reads a run's journal for the activity view: only a regular file, never a link, its newest 8 MB.
 *
 * @param runDir - The run's folder.
 * @returns the events, none when there is no journal
 */
export async function readRunEvents(runDir: string): Promise<RunEvent[]> {
  const handle = await open(
    join(runDir, "journal", "events.jsonl"),
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  ).catch(() => undefined);
  if (handle === undefined) return [];
  try {
    const info = await handle.stat();
    if (!info.isFile()) return [];
    const length = Math.min(info.size, MAX_JOURNAL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, info.size - length);
    return parseEventLines(buffer.toString("utf8")).events;
  } finally {
    await handle.close();
  }
}
