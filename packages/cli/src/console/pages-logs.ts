import type { LogLevel, LogLine } from "./logs.js";
import { esc, page } from "./pages.js";

const seg = (s: string): string => encodeURIComponent(s);

/**
 * A run's logs (REQ-WEB-05/AC3): the run's log files, the chosen one's lines filtered by level, case and text, and a
 * download of the whole file. Everything shown is masked by the caller.
 */
export function logsPage(
  slug: string,
  ticket: string,
  runId: string,
  view: {
    readonly files: readonly string[];
    readonly file?: string | undefined;
    readonly lines: readonly LogLine[];
    readonly level?: LogLevel | undefined;
    readonly caseId?: string | undefined;
    readonly q?: string | undefined;
  },
): string {
  const base = `/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(runId)}`;
  if (view.files.length === 0)
    return page(
      `${ticket} · ${runId} · logs`,
      [
        [slug, `/p/${seg(slug)}`],
        [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
        [runId, base],
        ["logs", `${base}/logs`],
      ],
      `<p class="muted">This run has no logs yet.</p>`,
    );
  const option = (value: string, label: string, selected: boolean) =>
    `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;
  const form = `<form method="get" action="${base}/logs"><label>Log <select name="file">${view.files
    .map((f) => option(f, f, f === view.file))
    .join(
      "",
    )}</select></label> <label>Level <select name="level">${option("", "all", view.level === undefined)}${option("warn", "warnings and errors", view.level === "warn")}${option("error", "errors", view.level === "error")}</select></label> <label>Case <input name="case" size="8" value="${esc(view.caseId ?? "")}" placeholder="TC-01"></label> <label>Text <input name="q" size="20" value="${esc(view.q ?? "")}"></label> <button type="submit">Show</button></form>`;
  const lines =
    view.file === undefined
      ? ""
      : `<p><a href="${base}/logs/${seg(view.file)}">Download ${esc(view.file)}</a> · ${String(view.lines.length)} line(s)</p><pre>${view.lines
          .map((l) => `<span class="log-${l.level}">${esc(l.text)}</span>`)
          .join("\n")}</pre>`;
  return page(
    `${ticket} · ${runId} · logs`,
    [
      [slug, `/p/${seg(slug)}`],
      [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
      [runId, base],
      ["logs", `${base}/logs`],
    ],
    `${form}${lines}`,
  );
}
