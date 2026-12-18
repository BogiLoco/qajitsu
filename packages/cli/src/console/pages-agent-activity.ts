import type { AgentToolCall } from "./agent-activity.js";
import { esc, page } from "./pages.js";

const seg = (s: string): string => encodeURIComponent(s);

/**
 * A run's agent activity (REQ-WEB-16): the agents' tool calls in order with role, tool, arguments, outcome and
 * duration; denied calls marked with their rule, and a filter that shows only them. Every text is shown as text
 * (masked by the caller): ticket, page and tool text never runs as markup.
 *
 * @param slug - The project.
 * @param ticket - The ticket.
 * @param runId - The run.
 * @param calls - The calls, masked.
 * @param deniedOnly - Whether only denied calls are shown.
 */
export function agentActivityPage(
  slug: string,
  ticket: string,
  runId: string,
  calls: readonly AgentToolCall[],
  deniedOnly: boolean,
): string {
  const base = `/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(runId)}`;
  const shown = deniedOnly ? calls.filter((c) => c.outcome === "denied") : calls;
  const denied = calls.filter((c) => c.outcome === "denied").length;
  const rows = shown
    .map(
      (c, i) =>
        `<tr${c.outcome === "denied" ? ' class="gap"' : ""}><td>${String(i + 1)}</td><td>${esc(c.at)}</td><td>${esc(c.stage)}</td><td>${esc(c.role)}</td><td><code>${esc(c.tool)}</code></td><td><pre>${esc(c.args)}</pre></td><td>${
          c.outcome === "denied"
            ? `denied: ${esc(c.rule ?? "")}`
            : c.result === undefined
              ? "allowed, no result"
              : `<pre>${esc(c.result)}</pre>`
        }</td><td>${c.durationMs === undefined ? "" : `${esc(String(c.durationMs))} ms`}</td></tr>`,
    )
    .join("");
  const filter = deniedOnly
    ? `<p>Showing denied calls only · <a href="${base}/agents">Show all</a></p>`
    : `<p>${String(calls.length)} tool calls, ${String(denied)} denied · <a href="${base}/agents?denied=1">Show denied only</a></p>`;
  return page(
    `${ticket} · ${runId} · agent activity`,
    [
      [slug, `/p/${seg(slug)}`],
      [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
      [runId, base],
      ["agent activity", `${base}/agents`],
    ],
    `<p class="muted">The agents' tool calls as the guard journaled them, masked. Agents plan and write tests; nothing here is a result.</p>${filter}${
      shown.length === 0
        ? `<p class="muted">${deniedOnly ? "No denied calls." : "No tool calls in this run's journal."}</p>`
        : `<table><thead><tr><th>#</th><th>Time</th><th>Stage</th><th>Agent</th><th>Tool</th><th>Arguments</th><th>Outcome</th><th>Duration</th></tr></thead><tbody>${rows}</tbody></table>`
    }`,
  );
}
