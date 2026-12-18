import type { JobLiveness } from "@qajitsu/core";
import type { ConsoleJob } from "./jobs.js";
import { esc, page } from "./pages.js";
import { questionChoices, type JobQuestion } from "./questions.js";
import type { ManualPending } from "./data.js";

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
        `<li><a href="/jobs/${seg(j.project)}/${seg(j.id)}">${esc(j.project)}: ${esc(label(j))}</a> <span class="muted">${esc(jobStateText(j))}</span>${
          // A running run with a known run links straight to its live view (REQ-WEB-12/AC2).
          holding(j) &&
          j.job?.ticket !== undefined &&
          j.job.runId !== undefined &&
          ["run", "resume", "explore"].includes(j.job.command)
            ? ` <a href="/p/${seg(j.project)}/t/${seg(j.job.ticket)}/r/${seg(j.job.runId)}/live">live</a>`
            : ""
        }</li>`,
    )
    .join("");
  return `<aside class="jobs"><strong>Jobs</strong> <span class="muted">(${String(running.length)} running)</span><ul>${items}</ul></aside>`;
}

/** What an action does, in the words of the matching qj command's help (REQ-WEB-18/AC4). */
const WHAT: Readonly<Record<string, string>> = {
  Fetch: "Read the ticket, its pull requests and the code at the change's commit into a new run.",
  Plan: "Analyse the change and write a test plan for a person to approve.",
  Run: "Execute the approved plan against an environment: results, evidence and reports.",
  Resume: "Continue a run from its last checkpoint.",
  Explore: "An agent explores the app towards a goal: observations and a review report, no statuses.",
  "Publish…": "Preview the results comment, then publish it to the ticket after you confirm.",
  "File bugs…": "Report FAILED cases as bugs: similar open bugs first, created or linked after you confirm.",
  "Add a note": "Attach a note to the ticket; it shows next to the ticket's open work.",
  "Promote to regression…": "Propose the run's PASSED cases to the tests repository as a pull request.",
  "Record feedback": "Record what a FAILED case really was.",
  "Record an escaped defect": "Record a defect the run did not catch.",
  "Verify the certificate": "Check the run's signature, Merkle root and every file.",
  "Export the run's files": "Write report.html, junit.xml, the matrix and the evidence zip.",
  "Reproduce without agents": "Run a certified run again without agents and compare every case.",
  "Run the regression packs": "Run the promoted regression packs again, without agents or models.",
  "Release readiness": "Readiness over every ticket of a fix version or sprint.",
  "Build the application map": "Tested and never-tested screens and endpoints over every run.",
  Search: "Search the documents agents can use, with cited sources.",
  "Add documents": "Add a file or folder of the project to the knowledge base.",
  "Add .qa/knowledge": "Add the project's .qa/knowledge folder.",
  Remove: "Remove documents from the knowledge base.",
  "Check the project": "Check that this machine and project are ready.",
  Recommendations: "Look at the application's repository and recommend what to install for its tests.",
  "Test connections": "Check access to Jira, every code host and the toolchain sources.",
  "Check tools": "The tools this project needs and the plan to install the missing ones.",
};
const what = (title: string): string => {
  const text = WHAT[title];
  return text === undefined ? "" : `<h4>${esc(title.replace(/…$/, ""))}</h4><p class="what">${esc(text)}</p>`;
};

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
    `<form method="post" action="${base}">${token}<input type="hidden" name="command" value="${command}">${what(title)}${fields}<button type="submit">${title}</button></form>`;
  return `<section><h2>Work on this ticket</h2><div class="actions">
${form("fetch", "Fetch", `<label>Ref <input name="ref" placeholder="repo=branch" size="18"></label> <label>or PR/MR <input name="pr" placeholder="https://…" size="28"></label> `)}
${form("plan", "Plan", runSelect)}
${form("run", "Run", `${runSelect}<label>Environment <input name="env" placeholder="profile or URL" size="18"></label> `)}
${runs.length === 0 ? "" : form("resume", "Resume", runSelect)}
${form("explore", "Explore", `<label>Goal <input name="goal" required minlength="3" maxlength="1000" placeholder="checkout around the terms change" size="36"></label> ${runSelect}<label>Environment <input name="env" placeholder="profile or URL" size="14"></label> <label>Minutes <input name="timeBox" type="number" min="1" max="240" placeholder="10" size="4"></label> `)}
${runs.length === 0 ? "" : form("publish", "Publish…", runSelect)}
${runs.length === 0 ? "" : form("bug", "File bugs…", `${runSelect}<label>Cases <input name="cases" placeholder="all FAILED, or TC-01,TC-03" size="22" pattern="TC-[0-9]{2,4}(,TC-[0-9]{2,4})*"></label> `)}
${form("note", "Add a note", `<label>Note <input name="note" required maxlength="2000" size="40" placeholder="waiting for the fix in 2.4.1"></label> `)}
</div>
${runs.length === 0 ? "" : workflowForms(form, runSelect, runs)}
<p class="muted">Each runs in the background as the matching qj command; you can leave the page. Publish, bugs and promote show what they would send and ask first.</p></section>`;
}

/** Promote, feedback and the certificate of a run (REQ-WEB-15/AC2+AC4), as the CLI commands with their checks. */
function workflowForms(
  form: (command: string, title: string, fields: string) => string,
  runSelect: string,
  runs: readonly string[],
): string {
  // Verify and reproduce name one run: the newest is preselected, never "latest" resolved later.
  const oneRun = `<label>Run <select name="run">${runs.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join("")}</select></label> `;
  const kinds = ["product-bug", "test-bug", "environment", "data"]
    .map((k) => `<option value="${k}">${k}</option>`)
    .join("");
  return `<details><summary>After the run</summary><div class="actions">
${form("promote", "Promote to regression…", `${runSelect}<label>Cases <input name="cases" placeholder="every PASSED, or TC-01,TC-03" size="22" pattern="TC-[0-9]{2,4}(,TC-[0-9]{2,4})*"></label> <label><input type="checkbox" name="variant" value="dry-run"> dry run (write the pack only)</label> `)}
${form("feedback", "Record feedback", `${runSelect}<input type="hidden" name="variant" value="case"><label>FAILED case <input name="caseId" required pattern="TC-[0-9]{2,4}" size="7" placeholder="TC-02"></label> <label>was <select name="kind">${kinds}</select></label> <label>Note <input name="note" maxlength="2000" size="24"></label> `)}
${form("feedback", "Record an escaped defect", `${runSelect}<input type="hidden" name="variant" value="escaped"><label>Defect <input name="escaped" required pattern="[A-Z][A-Z0-9_]+-[0-9]+" size="10" placeholder="SHOP-512"></label> <label>Note <input name="note" maxlength="2000" size="24"></label> `)}
</div></details>
<details><summary>Certificate</summary><div class="actions">
${form("verify-report", "Verify the certificate", oneRun)}
${form("export", "Export the run's files", runSelect)}
${form("reproduce", "Reproduce without agents", `${oneRun}<label>Environment <input name="env" placeholder="profile or URL" size="14"></label> `)}</div></details>`;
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
  question?: JobQuestion,
  liveRun?: string,
  answerSent = false,
): string {
  const title = `${job.job?.command ?? "Job"}${job.job?.ticket ? ` ${job.job.ticket}` : ""}`;
  const crumbs: [string, string][] = [[job.project, `/p/${seg(job.project)}`]];
  if (job.job?.ticket) crumbs.push([job.job.ticket, `/p/${seg(job.project)}/t/${seg(job.job.ticket)}`]);
  // A page that waits for a person's answer never reloads under their hand.
  const refresh = holding(job) && question === undefined ? `<meta http-equiv="refresh" content="3">` : "";
  const rows = [
    ["State", jobStateText(job)],
    ["Command", `qj ${job.job?.command ?? ""} ${(job.job?.args ?? []).join(" ")}`],
    [
      "Started",
      `${job.job?.startedAt ?? ""} by ${job.job?.startedBy.user ?? "?"} (${job.job?.startedBy.via === "mcp" ? "an external agent through MCP" : "console"})`,
    ],
    ["Job", job.id],
  ]
    .map(([k, v]) => `<tr><th>${esc(k ?? "")}</th><td>${esc(v ?? "")}</td></tr>`)
    .join("");
  const results = job.job?.ticket
    ? `<p class="muted">Results and statuses are on the <a href="/p/${seg(job.project)}/t/${seg(job.job.ticket)}">ticket's runs</a>, as the run computed them.</p>${
        liveRun === undefined
          ? ""
          : `<p><a href="/p/${seg(job.project)}/t/${seg(job.job.ticket)}/r/${seg(liveRun)}/live">Live view of the run</a></p>`
      }`
    : "";
  // REQ-WEB-12/AC1+AC4: a running job can be cancelled; a run's cases then end cancelled and nothing is published.
  const cancel =
    csrf !== undefined && holding(job)
      ? `<form method="post" action="/jobs/${seg(job.project)}/${seg(job.id)}/cancel"><input type="hidden" name="csrf" value="${esc(csrf)}">${
          job.liveness === "not-responding" ? `<input type="hidden" name="confirm" value="1">` : ""
        }<button type="submit">Cancel</button></form>`
      : "";
  // REQ-WEB-13/AC6: after a tools plan (setup --check) that ended well, installing exactly that plan, confirmed.
  // REQ-WEB-13/AC2: a project qj init registered is checked next: doctor, its recommendations, the tools.
  const registered =
    csrf !== undefined && job.job?.command === "init" && job.state?.end?.code === 0
      ? `<section class="question"><h2>Next: check ${esc(job.project)}</h2><p><a href="/p/${seg(job.project)}">Open the project</a></p>${healthForms(job.project, csrf)}</section>`
      : "";
  const install =
    csrf !== undefined &&
    job.job?.command === "setup" &&
    job.job.args.join(" ") === "--check" &&
    job.state?.end?.code === 0
      ? `<section class="question"><h2>Install</h2><form method="post" action="/p/${seg(job.project)}/jobs"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="command" value="setup"><input type="hidden" name="variant" value="install"><input type="hidden" name="plan" value="${esc(job.id)}"><label><input type="checkbox" name="confirm" value="1" required> I read the plan below: install these tools and accept the licences it lists</label> <button type="submit">Install these tools</button></form><p class="muted">Steps that need administrator rights (sudo) cannot ask for a password here and fail with what to run in a terminal; on a machine with password-less sudo they run as root. Nothing is installed if the plan changed since this check.</p></section>`
      : "";
  // REQ-WEB-12/AC4: a run whose job's process died is offered to resume, as qj resume would: it starts a new job.
  const resume =
    job.liveness === "interrupted" &&
    csrf !== undefined &&
    liveRun !== undefined &&
    job.job?.ticket !== undefined &&
    (job.job.command === "run" || job.job.command === "resume")
      ? `<p>The job's process is gone; the run can go on from its last checkpoint.</p><form method="post" action="/p/${seg(job.project)}/t/${seg(job.job.ticket)}/jobs"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="command" value="resume"><input type="hidden" name="run" value="${esc(liveRun)}"><button type="submit">Resume</button></form>`
      : "";
  const body = `<table>${rows}</table>${registered}${install}${
    answerSent ? `<p class="muted">Answer sent; the job takes it within a second.</p>` : ""
  }${csrf === undefined || question === undefined ? "" : questionSection(job, question, csrf)}${cancel}${resume}${results}<h2>Output</h2>${
    scan === "unscanned"
      ? `<p class="muted">The log could not be scanned for credentials and is not shown.</p>`
      : ""
  }<pre>${esc(log ?? "")}</pre>`;
  return page(title, crumbs, body, refresh);
}

/**
 * The question a job waits on, as a form (REQ-WEB-12/AC6): what the command printed before asking (the publish
 * preview, the bug and similar open bugs) and the answers it takes. Nothing is confirmed until a person presses one.
 */
function questionSection(job: ConsoleJob, question: JobQuestion, csrf: string): string {
  const action = `/jobs/${seg(job.project)}/${seg(job.id)}/answer`;
  const hidden = `<input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="n" value="${String(question.n)}">`;
  const form = questionChoices(question.prompt);
  const listed = question.answers.map((a) => ({ answer: a, label: a }));
  const buttons = (choices: readonly { answer: string; label: string }[]) =>
    choices
      .map(
        (c) =>
          `<form method="post" action="${action}">${hidden}<input type="hidden" name="answer" value="${esc(c.answer)}"><button type="submit">${esc(c.label)}</button></form>`,
      )
      .join("");
  const controls =
    listed.length > 0
      ? buttons(listed)
      : form.kind === "choice"
        ? `${buttons(form.choices)}${
            form.link
              ? `<form method="post" action="${action}">${hidden}<label>Link to <input name="answer" value="l " pattern="l [A-Z][A-Z0-9_]+-[0-9]+" size="16"></label> <button type="submit">Link</button></form>`
              : ""
          }`
        : `<form method="post" action="${action}">${hidden}<input name="answer" maxlength="200" size="40" autofocus> <button type="submit">Answer</button></form>`;
  return `<section class="question"><h2>The job asks</h2><pre>${esc(question.context)}</pre><p><strong>${esc(question.prompt)}</strong></p>${controls}</section>`;
}

/**
 * Manual steps a run waits for, as forms (REQ-WEB-12/AC6, REQ-EXEC-11): what to do and what to check, from the approved
 * plan, and passed or failed with an optional note, which runs `qj answer` as the person who started the console.
 * The outcome is the person's observation; the step's status is still computed by the run.
 */
export function manualSection(
  slug: string,
  ticket: string,
  runId: string,
  steps: readonly ManualPending[],
  csrf: string | undefined,
  mask: (text: string) => string,
): string {
  if (steps.length === 0) return "";
  const action = `/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(runId)}/answer`;
  const items = steps
    .map((m) => {
      const form =
        csrf === undefined
          ? `<p><code>qj answer ${esc(ticket)} ${esc(m.caseId)} ${esc(m.stepId)} --passed|--failed --run ${esc(runId)}</code></p>`
          : `<form method="post" action="${action}"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="case" value="${esc(m.caseId)}"><input type="hidden" name="step" value="${esc(m.stepId)}"><label>Note <input name="note" maxlength="2000" size="40"></label> <button type="submit" name="outcome" value="passed">Passed</button> <button type="submit" name="outcome" value="failed">Failed</button></form>`;
      return `<li><strong>${esc(m.caseId)} ${esc(m.stepId)}</strong>: ${esc(mask(m.action))}<br>Do: ${esc(mask(m.instructions))}<br>Expected: ${esc(mask(m.expected))}${form}</li>`;
    })
    .join("");
  return `<section class="question"><h2>Waiting for a person</h2><ul>${items}</ul></section>`;
}

/**
 * A project's health (REQ-WEB-13/AC2+AC5+AC6): `qj doctor`, its recommendations, the connection test (`--online`) and
 * the plan of the tools `qj setup` would install, each as a job. Installing comes only from a setup plan's page.
 */
export function healthForms(slug: string, csrf: string): string {
  const action = `/p/${seg(slug)}/jobs`;
  const form = (command: string, variant: string, label: string) =>
    `<form method="post" action="${action}"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="command" value="${command}"><input type="hidden" name="variant" value="${variant}">${what(label)}<button type="submit">${esc(label)}</button></form>`;
  return `${workflowSection(action, csrf)}<section><h2>Health</h2><div class="actions">${form("doctor", "", "Check the project")}${form("doctor", "recommend", "Recommendations")}${form("doctor", "online", "Test connections")}${form("setup", "check", "Check tools")}</div><p class="muted">Each runs as the matching qj command. Installing tools is offered on the page of a tools check, after its plan.</p></section>`;
}

/**
 * A project's workflows (REQ-WEB-15/AC1): regression packs, release readiness, the application map and the knowledge
 * base, each started as the matching qj command; publishing a report still shows it and asks first.
 */
function workflowSection(action: string, csrf: string): string {
  const form = (command: string, title: string, fields: string) =>
    `<form method="post" action="${action}"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="command" value="${command}">${what(title)}${fields}<button type="submit">${esc(title)}</button></form>`;
  const publish = `<label>Publish to <input name="publishTo" placeholder="SHOP-500 (asks first)" size="16" pattern="[A-Z][A-Z0-9_]+-[0-9]+"></label> `;
  return `<section><h2>Workflows</h2><div class="actions">
${form("regression", "Run the regression packs", `<label>Environment <input name="env" placeholder="profile or URL" size="14"></label> <label>Packs <input name="packs" placeholder="all, or SHOP-482,SHOP-490" size="20"></label> <label>Ref <input name="ref" placeholder="default branch" size="12"></label> ${publish}`)}
${form("release", "Release readiness", `<label>Fix version or sprint <input name="name" required maxlength="80" placeholder="2.4.0" size="14"></label> <label><input type="checkbox" name="variant" value="sprint"> it is a sprint</label> ${publish}`)}
${form("map", "Build the application map", "")}
</div><details><summary>Knowledge base</summary><div class="actions">
${form("knowledge", "Search", `<input type="hidden" name="variant" value="search"><label>Text <input name="query" required maxlength="1000" size="30"></label> <label>Tag <input name="tag" size="10"></label> <label>Results <input name="limit" type="number" min="1" max="99" placeholder="5" size="3"></label> `)}
${form("knowledge", "Add documents", `<input type="hidden" name="variant" value="add"><label>File or folder in the project <input name="query" required maxlength="1000" size="30" placeholder="docs/payments"></label> <label>Tag <input name="tag" size="10"></label> `)}
${form("knowledge", "Add .qa/knowledge", `<input type="hidden" name="variant" value="qa-knowledge">`)}
${form("knowledge", "Remove", `<input type="hidden" name="variant" value="remove"><label>Source or file <input name="query" required maxlength="1000" size="30"></label> <label><input type="checkbox" name="confirm" value="1" required> remove these documents</label> `)}
</div></details>
<p class="muted">Each runs in the background as the matching qj command and shows its output on the job's page. Sending documents to a cloud embedding model and publishing a report ask first.</p></section>`;
}
