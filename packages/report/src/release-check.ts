/** One check of a release build; the result is computed by the verifier. */
export interface ReleaseCheckLine {
  readonly id: string;
  readonly title: string;
  readonly result: "OK" | "PROBLEM" | "NOT CHECKED";
  readonly observed: string;
  readonly expected: string;
}

/** A release check (REQ-VER-26/AC6). */
export interface ReleaseCheckModel {
  readonly date: string;
  readonly verdict: "READY" | "NOT READY" | "INCOMPLETE";
  /** The checked file; undefined when the build made none. */
  readonly file?:
    { readonly name: string; readonly sha256: string; readonly version?: string | undefined } | undefined;
  /** Where the file comes from, e.g. `build of app@0123456789ab`. */
  readonly source: string;
  readonly checks: readonly ReleaseCheckLine[];
}

const ORDER = ["PROBLEM", "NOT CHECKED", "OK"] as const;
const md = (s: string): string => s.replace(/\s+/g, " ").replace(/\|/g, "\\|").replace(/</g, "&lt;");

/** What a release check does not say (REQ-VER-26/AC7). */
export const RELEASE_CHECK_SCOPE =
  "This check covers the package only: how the file is built, signed and configured, and that it starts. It does not test features and changes no test status; the readiness of the tested tickets is `qj release`.";

/**
 * Markdown report of a release check, what needs attention first (REQ-VER-26/AC5..AC7).
 *
 * @param m - The checked file and its checks.
 */
export function renderReleaseCheckMarkdown(m: ReleaseCheckModel): string {
  const count = (r: ReleaseCheckLine["result"]): string =>
    `${String(m.checks.filter((c) => c.result === r).length)} ${r}`;
  const sorted = [...m.checks].sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result));
  return `${[
    "# QAJitsu release check",
    "",
    `**${m.verdict}**: ${ORDER.map(count).join(", ")}`,
    "",
    `- Date: ${m.date}`,
    `- Source: ${md(m.source)}`,
    ...(m.file
      ? [
          `- File: ${md(m.file.name)}, version ${md(m.file.version ?? "unknown")}`,
          `- SHA-256: ${m.file.sha256}`,
        ]
      : ["- File: none"]),
    "",
    "| Result | Check | Observed | Expected |",
    "| --- | --- | --- | --- |",
    ...sorted.map((c) => `| ${[c.result, c.title, c.observed, c.expected].map(md).join(" | ")} |`),
    "",
    RELEASE_CHECK_SCOPE,
  ].join("\n")}\n`;
}
