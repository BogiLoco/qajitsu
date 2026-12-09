import type { JobLiveness } from "@qajitsu/core";
import type { ConsoleJob } from "./jobs.js";
import { esc, page } from "./pages.js";

const seg = (s: string): string => encodeURIComponent(s);

/** What a job is doing, in words. A job's state describes a process, never a test (INV-1): no status names here. */
export function jobStateText(job: ConsoleJob): string {
  const code = job.state?.end?.code;
  if (code !== undefined) return code === 0 ? "ended (exit 0)" : `failed (exit ${String(code)})`;
  const words: Record<JobLiveness, string> = {
    running: "running",
    waiting: "waiting for you",
    ended: "ended",
    interrupted: "interrupted (its process is gone)",
    "not-responding": "not responding",
  };
  return job.liveness === undefined ? (job.problem ?? "unknown") : words[job.liveness];
}

const holding = (job: ConsoleJob): boolean =>
  job.state?.end === undefined &&
  (job.liveness === "running" || job.liveness === "waiting" || job.liveness === "not-responding");

const label = (job: ConsoleJob): string =>
  `${job.job?.command ?? "job"}${job.job?.ticket ? ` ${job.job.ticket}` : ""}`;

/**
 * The job tray on every page (REQ-WEB-12/AC2): jobs still running first, then the latest that ended, each a link to
 * its page.
 */
export function jobTray(jobs: readonly ConsoleJob[], max = 6): string {
  const running = jobs.filter(holding);
  const recent = jobs
    .filter((j) => !holding(j))
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .slice(0, Math.max(0, max - running.length));
  const shown = [...running, ...recent];
  if (shown.length === 0) return "";
  const items = shown
    .map(
      (j) =>
        `<li><a href="/jobs/${seg(j.project)}/${seg(j.id)}">${esc(j.project)}: ${esc(label(j))}</a> <span class="muted">${esc(jobStateText(j))}</span></li>`,
    )
    .join("");
  return `<aside class="jobs"><strong>Jobs</strong> <span class="muted">(${String(running.length)} running)</span><ul>${items}</ul></aside>`;
}

/**
 * The forms that start work on a ticket (REQ-WEB-12/AC1): fetch (a ref or a pull request), plan, run and resume, as the
 * CLI commands with the same checks. Values are checked again when the job starts.
 */
export function jobForms(slug: string, ticket: string, runs: readonly string[], csrf: string): string {
  const base = `/p/${seg(slug)}/t/${seg(ticket)}/jobs`;
  const token = `<input type="hidden" name="csrf" value="${esc(csrf)}">`;
  const runSelect =
    runs.length === 0
      ? ""
      : `<label>Run <select name="run"><option value="">latest</option>${runs
          .map((r) => `<option value="${esc(r)}">${esc(r)}</option>`)
          .join("")}</select></label> `;
  const form = (command: string, title: string, fields: string) =>
    `<form method="post" action="${base}">${token}<input type="hidden" name="command" value="${command}">${fields}<button type="submit">${title}</button></form>`;
  return `<section><h2>Start</h2>
${form("fetch", "Fetch", `<label>Ref <input name="ref" placeholder="repo=branch" size="18"></label> <label>or PR/MR <input name="pr" placeholder="https://…" size="28"></label> `)}
${form("plan", "Plan", runSelect)}
${form("run", "Run", `${runSelect}<label>Environment <input name="env" placeholder="profile or URL" size="18"></label> `)}
${runs.length === 0 ? "" : form("resume", "Resume", runSelect)}
<p class="muted">Each runs in the background as the matching qj command; you can leave the page.</p></section>`;
}

/**
 * A job's page (REQ-WEB-12/AC2+AC7): what it runs, who started it, its state in words, and its log (masked again for
 * display). While it runs the page refreshes itself; nothing on it is a test status.
 */
export function jobPage(
  job: ConsoleJob,
  log: string | undefined,
  scan: string | undefined,
  csrf?: string,
): string {
  const title = `${job.job?.command ?? "Job"}${job.job?.ticket ? ` ${job.job.ticket}` : ""}`;
  const crumbs: [string, string][] = [[job.project, `/p/${seg(job.project)}`]];
  if (job.job?.ticket) crumbs.push([job.job.ticket, `/p/${seg(job.project)}/t/${seg(job.job.ticket)}`]);
  const refresh = holding(job) ? `<meta http-equiv="refresh" content="3">` : "";
  const rows = [
    ["State", jobStateText(job)],
    ["Command", `qj ${job.job?.command ?? ""} ${(job.job?.args ?? []).join(" ")}`],
    ["Started", `${job.job?.startedAt ?? ""} by ${job.job?.startedBy.user ?? "?"} (console)`],
    ["Job", job.id],
  ]
    .map(([k, v]) => `<tr><th>${esc(k ?? "")}</th><td>${esc(v ?? "")}</td></tr>`)
    .join("");
  const results = job.job?.ticket
    ? `<p class="muted">Results and statuses are on the <a href="/p/${seg(job.project)}/t/${seg(job.job.ticket)}">ticket's runs</a>, as the run computed them.</p>`
    : "";
  // REQ-WEB-12/AC1+AC4: a running job can be cancelled; a run's cases then end cancelled and nothing is published.
  const cancel =
    csrf !== undefined && holding(job)
      ? `<form method="post" action="/jobs/${seg(job.project)}/${seg(job.id)}/cancel"><input type="hidden" name="csrf" value="${esc(csrf)}">${
          job.liveness === "not-responding" ? `<input type="hidden" name="confirm" value="1">` : ""
        }<button type="submit">Cancel</button></form>`
      : "";
  const body = `<table>${rows}</table>${cancel}${results}<h2>Output</h2>${
    scan === "unscanned"
      ? `<p class="muted">The log could not be scanned for credentials and is not shown.</p>`
      : ""
  }<pre>${esc(log ?? "")}</pre>`;
  return page(title, crumbs, body, refresh);
}
