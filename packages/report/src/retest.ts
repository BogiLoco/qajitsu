/** One retested case (REQ-VER-25/AC4); statuses and outcome are computed by code. */
export interface RetestCaseRow {
  readonly ticket: string;
  readonly caseId: string;
  readonly title: string;
  /** Bugs filed for the failure. */
  readonly bugs: readonly string[];
  /** Status on each version, oldest first; the last one is this retest. */
  readonly history: readonly { readonly version: string; readonly status: string; readonly runId: string }[];
  readonly outcome: "FIXED" | "STILL FAILING" | "RETURNED" | "NOT VERIFIED";
  readonly reason: string;
}

/** A retest of known failures (REQ-VER-25). */
export interface RetestModel {
  readonly date: string;
  readonly environment: string;
  readonly cases: readonly RetestCaseRow[];
  /** Tickets whose failures could not be retested, with the reason. */
  readonly problems: readonly { readonly ticket: string; readonly problem: string }[];
}

const OUTCOMES = ["STILL FAILING", "RETURNED", "NOT VERIFIED", "FIXED"] as const;

const headline = (m: RetestModel): string => {
  const counts = OUTCOMES.map((o) => [m.cases.filter((c) => c.outcome === o).length, o] as const)
    .filter(([n]) => n > 0)
    .map(([n, o]) => `${String(n)} ${o}`);
  return `${String(m.cases.length)} known failure(s) retested: ${counts.join(", ") || "none"}${m.problems.length > 0 ? `; ${String(m.problems.length)} ticket(s) could not be retested` : ""}.`;
};

const HEAD = ["Outcome", "Ticket", "Case", "Title", "Bugs", "Versions", "Why"];
const cells = (c: RetestCaseRow): string[] => [
  c.outcome,
  c.ticket,
  c.caseId,
  c.title,
  c.bugs.join(", ") || "–",
  c.history.map((h) => `${h.version}: ${h.status}`).join(" → "),
  c.reason,
];
/** The cases that need attention first. */
const sorted = (m: RetestModel): RetestCaseRow[] =>
  [...m.cases].sort((a, b) => OUTCOMES.indexOf(a.outcome) - OUTCOMES.indexOf(b.outcome));

const FOOTER =
  "Statuses are computed by QAJitsu from runner output; the specs are the ones that failed, unchanged. A retest covers only known failures, not the whole ticket.";

const md = (s: string): string => s.replace(/\s+/g, " ").replace(/\|/g, "\\|").replace(/</g, "&lt;");
const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Markdown report of a retest (REQ-VER-25/AC4).
 *
 * @param m - The retest model.
 */
export function renderRetestMarkdown(m: RetestModel): string {
  return `${[
    "# QAJitsu retest of known failures",
    "",
    `${m.date} · environment ${m.environment}`,
    "",
    `**${headline(m)}**`,
    "",
    ...(m.cases.length > 0
      ? [
          `| ${HEAD.join(" | ")} |`,
          `| ${HEAD.map(() => "---").join(" | ")} |`,
          ...sorted(m).map((c) => `| ${cells(c).map(md).join(" | ")} |`),
          "",
        ]
      : []),
    ...(m.problems.length > 0
      ? ["## Could not be retested", "", ...m.problems.map((p) => `- ${p.ticket}: ${md(p.problem)}`), ""]
      : []),
    FOOTER,
  ].join("\n")}\n`;
}

/**
 * Static HTML report of a retest, without scripts (REQ-VER-25/AC4).
 *
 * @param m - The retest model.
 */
export function renderRetestHtml(m: RetestModel): string {
  const color = { FIXED: "ok", "STILL FAILING": "bad", RETURNED: "bad", "NOT VERIFIED": "open" } as const;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>QAJitsu retest</title>
<style>body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#1d2330}table{border-collapse:collapse}td,th{border:1px solid #dde1e7;padding:4px 8px;text-align:left;vertical-align:top}.ok{background:#d8f3dc}.bad{background:#ffd6d6}.open{background:#fff1c2}</style>
</head><body>
<h1>QAJitsu retest of known failures</h1>
<p>${esc(`${m.date} · environment ${m.environment}`)}</p>
<p><strong>${esc(headline(m))}</strong></p>
<table><thead><tr>${HEAD.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>
${sorted(m)
  .map(
    (c) =>
      `<tr>${cells(c)
        .map((v, i) => `<td${i === 0 ? ` class="${color[c.outcome]}"` : ""}>${esc(v)}</td>`)
        .join("")}</tr>`,
  )
  .join("\n")}
</tbody></table>
${m.problems.length > 0 ? `<h2>Could not be retested</h2><ul>${m.problems.map((p) => `<li>${esc(`${p.ticket}: ${p.problem}`)}</li>`).join("")}</ul>` : ""}
<p>${esc(FOOTER)}</p>
</body></html>
`;
}
