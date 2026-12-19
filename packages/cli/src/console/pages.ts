import type { ProjectOverview } from "./overview.js";
import { recordedDecision, type ConsoleRun, type ConsoleRunEntry } from "./data.js";
import { esc, page, runTabs, seg } from "./layout.js";

export { esc, page, projectSwitcher, PROJECTS_SLOT } from "./layout.js";

/** A status badge: the name in words, coloured by status; a run's lifecycle (lower case) gets its own colour class. */
const status = (s: string): string => {
  const cls = /^[A-Z_]+$/.test(s) ? s : `run-${s.toLowerCase().replace(/[^a-z]/g, "")}`;
  return `<span class="s ${esc(cls)}">${esc(s)}</span>`;
};

/** A moment for people: date and time in UTC, the exact value kept in the element. */
const when = (iso: string): string => {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m === null
    ? esc(iso)
    : `<time datetime="${esc(iso)}" title="${esc(iso)}">${m[1] ?? ""} ${m[2] ?? ""} UTC</time>`;
};

/** The projects page. */
export function projectsPage(projects: readonly ProjectOverview[]): string {
  if (projects.length === 0)
    return page(
      "Projects",
      [],
      `<p class="muted">No projects yet: create one with <code>qj init &lt;slug&gt;</code>.</p>`,
    );
  const usd = (n: number): string => `$${n.toFixed(2)}`;
  const rows = projects
    .map((p) => {
      if (p.problem !== undefined)
        return `<tr><td>${esc(p.slug)}</td><td class="muted" colspan="3">not ready: ${esc(p.problem)}</td></tr>`;
      const waiting =
        p.waiting.length === 0
          ? `<span class="muted">nothing</span>`
          : p.waiting.map((w) => `<a href="${w.href}">${esc(w.ticket)}: ${esc(w.label)}</a>`).join("<br>");
      const latest =
        p.latest.length === 0
          ? `<span class="muted">no run yet</span>`
          : p.latest
              .map(
                (l) =>
                  `<a href="/p/${seg(p.slug)}/t/${seg(l.ticket)}/r/${seg(l.runId)}">${esc(l.ticket)}</a> ${esc(l.outcome)}`,
              )
              .join("<br>");
      const month = p.month.unreadable
        ? `<span class="muted">unknown (${esc(p.month.unreadable)})</span>`
        : `${usd(p.month.costUsd)}${p.month.unknownPrices ? " at least" : ""}${
            p.month.limitUsd === undefined ? "" : ` of ${usd(p.month.limitUsd)}`
          }`;
      return `<tr><td><a href="/p/${seg(p.slug)}"><strong>${esc(p.slug)}</strong></a><br><span class="muted">${String(p.tickets)} ticket(s), ${String(p.inProgress)} in progress</span></td><td>${waiting}</td><td>${latest}</td><td>${month}</td></tr>`;
    })
    .join("");
  const waiting = projects.reduce((n, p) => n + (p.problem === undefined ? p.waiting.length : 0), 0);
  const tiles = `<div class="tiles"><div class="tile"><span>Projects</span><strong>${String(projects.length)}</strong></div><div class="tile${waiting > 0 ? " warn" : ""}"><span>Waiting for you</span><strong>${String(waiting)}</strong></div></div>`;
  return page(
    "Projects",
    [],
    `<p class="sub">Every project on this machine: what waits for you and the latest results.</p>${tiles}<section><table><tr><th>Project</th><th>Waiting for you</th><th>Latest results</th><th>This month</th></tr>${rows}</table></section>`,
  );
}

/** A project's tickets. */
export function ticketsPage(
  slug: string,
  tickets: readonly {
    readonly ticket: string;
    readonly latest?: ConsoleRunEntry | undefined;
    readonly runs: number;
  }[],
): string {
  const rows = tickets
    .map(
      (t) =>
        `<tr><td><a href="/p/${seg(slug)}/t/${seg(t.ticket)}"><strong>${esc(t.ticket)}</strong></a></td><td>${t.latest ? status(t.latest.status) : ""}</td><td>${when(t.latest?.createdAt ?? "")}</td><td>${String(t.runs)}</td></tr>`,
    )
    .join("");
  return page(
    slug,
    [[slug, `/p/${seg(slug)}`]],
    tickets.length === 0
      ? `<section><p class="muted">No runs yet: start with <code>qj fetch &lt;TICKET&gt;</code>.</p></section>`
      : `<section><h2>Tickets</h2><table><tr><th>Ticket</th><th>Latest run</th><th>Started</th><th>Runs</th></tr>${rows}</table></section>`,
  );
}

/** A ticket's runs. */
export function runsPage(
  slug: string,
  ticket: string,
  runs: readonly ConsoleRunEntry[],
  actions = "",
  pipeline = "",
): string {
  const rows = runs
    .map(
      (r) =>
        `<tr><td><a href="/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(r.runId)}">${esc(r.runId)}</a></td><td>${status(r.status)}</td><td>${when(r.createdAt)}</td></tr>`,
    )
    .join("");
  return page(
    ticket,
    [
      [slug, `/p/${seg(slug)}`],
      [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
    ],
    `${pipeline}<section><h2>Runs</h2><table><tr><th>Run</th><th>Status</th><th>Started</th></tr>${rows}</table></section>${actions}`,
  );
}

const size = (bytes: number): string =>
  bytes >= 1e6
    ? `${(bytes / 1e6).toFixed(1)} MB`
    : bytes >= 1e3
      ? `${(bytes / 1e3).toFixed(1)} kB`
      : `${String(bytes)} B`;

/** The rows of the matrix's table by case id, each as its cells by column name (text only, escaped when shown). */
function matrixRows(markdown: string | undefined): {
  readonly columns: readonly string[];
  readonly rows: ReadonlyMap<string, ReadonlyMap<string, string>>;
} {
  const lines = (markdown ?? "").split("\n").filter((l) => l.trim().startsWith("|"));
  const cells = (line: string): string[] =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      // The matrix writes a pipe inside a cell as \|: only an unescaped pipe ends a cell.
      .split(/(?<!\\)\|/)
      .map((c) => c.trim().replace(/\\\|/g, "|"));
  const [head, , ...body] = lines;
  if (head === undefined) return { columns: [], rows: new Map() };
  const columns = cells(head);
  const rows = new Map<string, ReadonlyMap<string, string>>();
  for (const line of body) {
    const values = cells(line);
    const id = values[0];
    if (id !== undefined) rows.set(id, new Map(columns.map((c, i) => [c, values[i] ?? ""])));
  }
  return { columns, rows };
}

/**
 * The lines of the matrix around its table, as the verdict wrote them: the causes of the decision (shown only when the
 * matrix names the decision the run recorded, so a stale matrix never contradicts it) and the note that a plan was
 * approved by a model only (REQ-PLAN-10/AC5).
 */
function matrixNotes(
  markdown: string | undefined,
  decision: string | undefined,
): { readonly cause?: string; readonly approval: readonly string[] } {
  const lines = (markdown ?? "").split("\n").map((l) => l.trim());
  const approval = lines
    .filter((l) => /^_Plan v\d+ was approved by a model only/.test(l))
    .map((l) => l.replace(/^_|_$/g, ""));
  const head = decision === undefined ? undefined : `**Decision: ${decision}`;
  const line =
    head === undefined
      ? undefined
      : lines.find((l) => l.startsWith(head) && /^[\s(:*]/.test(l.slice(head.length)));
  const cause = line
    ?.slice(head?.length ?? 0)
    .replace(/\*\*$/, "")
    .trim();
  return cause === undefined || cause === "" ? { approval } : { cause, approval };
}

/** The results card: every case the run computed, with the matrix's columns beside it; the status is the run's. */
function resultsSection(run: ConsoleRun, reportHref: string | undefined): string {
  const results = Object.entries(run.results);
  if (results.length === 0)
    return `<section><h2>Results (computed by the run)</h2><p class="muted">No results yet.</p></section>`;
  const { columns, rows } = matrixRows(run.matrixMd);
  // The status column of the matrix is never shown: a case's status comes from the run's results (REQ-WEB-18/AC3).
  const extra = columns.filter((c, i) => i > 0 && c !== "Status");
  const body = results
    .map(([id, s]) => {
      const row = rows.get(id);
      return `<tr><td>${esc(id)}</td><td>${status(s)}</td>${extra.map((c) => `<td>${esc(row?.get(c) ?? "")}</td>`).join("")}</tr>`;
    })
    .join("");
  return `<section><h2>Results (computed by the run)</h2><table><tr><th>Case</th><th>Status</th>${extra.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>${body}</table>${
    reportHref === undefined ? "" : `<p><a href="${reportHref}">Full report</a></p>`
  }</section>`;
}

/** The tiles over a run: cases per status, counted from the run's results, and its evidence files. */
function runTiles(run: ConsoleRun): string {
  const counts = new Map<string, number>();
  for (const s of Object.values(run.results)) counts.set(s, (counts.get(s) ?? 0) + 1);
  const order = ["PASSED", "FAILED", "FLAKY", "NEEDS_REVIEW", "BLOCKED", "NOT_RUN"];
  const shown = [
    ...order.filter((s) => s === "PASSED" || s === "FAILED" || (counts.get(s) ?? 0) > 0),
    ...[...counts.keys()].filter((s) => !order.includes(s)),
  ];
  const tile = (label: string, n: number, cls = ""): string =>
    `<div class="tile${cls === "" ? "" : ` ${esc(cls)}`}"><span>${esc(label)}</span><strong>${String(n)}</strong></div>`;
  return `<div class="tiles">${tile("Cases", Object.keys(run.results).length)}${shown
    .map((s) => tile(s, counts.get(s) ?? 0, ["FLAKY", "NEEDS_REVIEW"].includes(s) ? "warn" : s))
    .join("")}${tile("Evidence files", run.evidence.length)}</div>`;
}

/** A run: what it computed and stored, with links to its report, evidence and plans (REQ-WEB-01/AC1+AC2, REQ-WEB-18/AC3). */
export function runPage(slug: string, ticket: string, run: ConsoleRun, waiting = ""): string {
  const base = `/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(run.record.runId)}`;
  const report = run.hasReport ? `${base}/files/report/report.html` : undefined;
  const decision = recordedDecision(run.record.data);
  const notes = matrixNotes(run.matrixMd, decision);
  const banner =
    (decision === undefined
      ? ""
      : `<div class="decision ${decision === "GO" ? "go" : decision === "NO-GO" ? "nogo" : "other"}">Decision: ${esc(decision)}${notes.cause === undefined ? "" : `<span class="cause">${esc(notes.cause)}</span>`}</div>`) +
    notes.approval.map((n) => `<p class="decision other">${esc(n)}</p>`).join("");
  const facts = [
    ["Status", status(run.record.status)],
    ["Stage", esc(run.record.stage)],
    ["Started", when(run.record.createdAt)],
    ["Updated", when(run.record.updatedAt)],
    ...(run.approvedVersion === undefined ? [] : [["Approved plan", `v${String(run.approvedVersion)}`]]),
    ...(run.audit === undefined ? [] : [["Audit", esc(run.audit)]]),
    ...(run.publishedUrl === undefined
      ? []
      : [
          [
            "Published",
            /^https?:\/\//.test(run.publishedUrl)
              ? `<a href="${esc(run.publishedUrl)}" rel="noreferrer">${esc(run.publishedUrl)}</a>`
              : esc(run.publishedUrl),
          ],
        ]),
  ]
    .map(([k, v]) => `<tr><th>${esc(k ?? "")}</th><td>${v ?? ""}</td></tr>`)
    .join("");
  const plans = run.planVersions
    .map(
      (v) =>
        `<a href="${base}/plan/${String(v)}">v${String(v)}</a>${v === run.approvedVersion ? " (approved)" : ""}`,
    )
    .join(" · ");
  const evidence = run.evidence
    .map(
      (e) =>
        `<tr><td><a href="${base}/files/evidence/${e.path.split("/").map(seg).join("/")}">${esc(e.path)}</a></td><td>${esc(e.kind)}</td><td>${size(e.bytes)}</td><td><code>${esc(e.sha256.slice(0, 16))}…</code></td></tr>`,
    )
    .join("");
  const main =
    resultsSection(run, report) +
    `<section><h2>Evidence (${String(run.evidence.length)} files, by SHA-256)</h2>${
      run.evidence.length === 0
        ? `<p class="muted">No evidence yet.</p>`
        : `<table><tr><th>File</th><th>Kind</th><th>Size</th><th>SHA-256</th></tr>${evidence}</table>`
    }</section>`;
  const side =
    `<section><h2>Details</h2><table class="facts">${facts}</table></section>` +
    `<section><h2>Plans</h2>${plans === "" ? `<p class="muted">No plan yet.</p>` : `<p>${plans}</p><p><a href="${base}/review">Review the plan</a></p>`}</section>`;
  const crumbs = [
    [slug, `/p/${seg(slug)}`],
    [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
    [run.record.runId, base],
  ] as const;
  return page(
    `${ticket} · ${run.record.runId}`,
    crumbs,
    `<p class="sub">${status(run.record.status)}<span>Stage ${esc(run.record.stage)}</span><span>Started ${when(run.record.createdAt)}</span></p>${banner}${runTiles(run)}${runTabs(crumbs, report)}${waiting}<div class="cols"><div>${main}</div><div>${side}</div></div>`,
    "",
    false,
  );
}

/** A plan version as the plan stage wrote it. */
export function planPage(
  slug: string,
  ticket: string,
  runId: string,
  version: number,
  markdown: string,
): string {
  const base = `/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(runId)}`;
  return page(
    `${ticket} · plan v${String(version)}`,
    [
      [slug, `/p/${seg(slug)}`],
      [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
      [runId, base],
      [`plan v${String(version)}`, `${base}/plan/${String(version)}`],
    ],
    `<pre>${esc(markdown)}</pre>`,
  );
}

/** A page for something that is not there. */
export function notFoundPage(what: string): string {
  return page("Not found", [], `<p class="muted">${esc(what)}</p>`);
}
