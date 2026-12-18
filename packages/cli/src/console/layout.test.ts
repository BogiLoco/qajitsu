import { describe, expect, it } from "vitest";
import type { ConsoleRun } from "./data.js";
import { jobForms } from "./pages-jobs.js";
import { stagesSection } from "./pages-stages.js";
import { page, projectSwitcher, runPage } from "./pages.js";

const run = (over: Partial<ConsoleRun> = {}): ConsoleRun => ({
  record: {
    schema: 1,
    ticket: "DEMO-1",
    runId: "20261218-1521-f4c4" as ConsoleRun["record"]["runId"],
    createdAt: "2026-12-18T15:21:00.216Z",
    updatedAt: "2026-12-18T15:21:01.725Z",
    status: "completed",
    stage: "run",
    repos: {},
    checkpoints: [],
    data: { decision: "NO-GO" },
  },
  results: { "TC-01": "FAILED", "TC-02": "PASSED" },
  hasReport: true,
  evidence: [{ path: "TC-01/attempt-1/S1-01.json", kind: "response", sha256: "a".repeat(64), bytes: 1200 }],
  planVersions: [1],
  approvedVersion: 1,
  cancelled: false,
  manual: [],
  ...over,
});

// The matrix text claims TC-01 PASSED: the page must still show the status the run computed.
const MATRIX = `**2 cases: 1 PASSED, 1 FAILED**

| TC | Title | Requirement | Type | Status | Steps OK | Evidence | Hint (suggestion) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| TC-01 | Cart total is rounded once | AC1 | API | PASSED | 0/1 | 2 file(s) | product-bug: the value differs |
| TC-02 | Second code replaces the first | quote | API | PASSED | 2/2 | 3 file(s) |  |

**Decision: NO-GO (policy v1): TC-01 FAILED (high)**`;

describe("console layout (REQ-WEB-18)", () => {
  it("REQ-WEB-18/AC1: a project page has a sidebar with the project's sections and a top bar with the path", () => {
    const html = page(
      "DEMO-1",
      [
        ["demo", "/p/demo"],
        ["DEMO-1", "/p/demo/t/DEMO-1"],
      ],
      "<p>x</p>",
    );
    const side = html.slice(html.indexOf('<aside class="side">'), html.indexOf("</aside>"));
    for (const href of [
      "/p/demo",
      "/p/demo/explore",
      "/p/demo/envs",
      "/p/demo/settings",
      "/p/demo/cost",
      "/p/demo/secrets",
    ])
      expect(side).toContain(`href="${href}"`);
    expect(side).toContain('href="/"');
    expect(html).toMatch(/<header class="top">.*href="\/p\/demo".*href="\/p\/demo\/t\/DEMO-1".*<\/header>/s);
  });

  it("REQ-WEB-18/AC1: a page outside a project has no project section; the project list goes in the sidebar", () => {
    const html = page("Projects", [], "");
    expect(html).not.toContain('href="/p/');
    expect(html.indexOf("<!--projects-->")).toBeLessThan(html.indexOf("</aside>"));
    expect(html.indexOf("<!--projects-->")).toBeGreaterThan(html.indexOf('<aside class="side">'));
    const list = projectSwitcher(["demo", "other"], "demo");
    expect(list).toContain('<nav class="switcher">');
    expect(list).toContain('href="/p/other"');
  });

  it("REQ-WEB-18/AC2: a status is a badge with its name, coloured per status in light and dark mode", () => {
    const html = runPage("demo", "DEMO-1", run());
    expect(html).toContain('<span class="s FAILED">FAILED</span>');
    expect(html).toContain('<span class="s PASSED">PASSED</span>');
    const style = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
    for (const s of ["PASSED", "FAILED", "FLAKY", "NEEDS_REVIEW", "BLOCKED", "NOT_RUN"])
      expect(style).toContain(`.${s}`);
    expect(style).toMatch(/prefers-color-scheme:\s*dark[^}]*--pass/);
  });

  it("REQ-WEB-18/AC3: a run page leads with the decision, the computed counts and tabs to its views", () => {
    const html = runPage("demo", "DEMO-1", run({ matrixMd: MATRIX }));
    const base = "/p/demo/t/DEMO-1/r/20261218-1521-f4c4";
    expect(html).toMatch(/class="decision nogo"[^>]*>[^<]*NO-GO/);
    expect(html).toMatch(/class="tile[^"]*"><span>Cases<\/span><strong>2<\/strong>/);
    expect(html).toMatch(/<span>PASSED<\/span><strong>1<\/strong>/);
    expect(html).toMatch(/<span>FAILED<\/span><strong>1<\/strong>/);
    const tabs = html.slice(
      html.indexOf('<nav class="tabs">'),
      html.indexOf("</nav>", html.indexOf('<nav class="tabs">')),
    );
    for (const t of ["", "/live", "/logs", "/agents", "/baselines", "/review"])
      expect(tabs).toContain(`href="${base}${t}"`);
    expect(tabs).toMatch(/class="on" aria-current="page">Overview</);
    expect(html).toContain(`href="${base}/files/report/report.html">Full report</a>`);
    // The decision leads: it comes before the results table.
    expect(html.indexOf("NO-GO")).toBeLessThan(html.indexOf("<table"));
  });

  it("REQ-WEB-18/AC3: the decision shown is the one the run recorded, not the matrix text", () => {
    const html = runPage(
      "demo",
      "DEMO-1",
      run({ matrixMd: MATRIX.replace("Decision: NO-GO", "Decision: GO") }),
    );
    expect(html).toMatch(/class="decision nogo"[^>]*>[^<]*NO-GO/);
    expect(html).not.toContain("Decision: GO");
    const none = runPage("demo", "DEMO-1", run({ matrixMd: MATRIX, record: { ...run().record, data: {} } }));
    expect(none).not.toContain('class="decision');
  });

  it("REQ-WEB-18/AC3: every page of a run has its tabs with the open view marked", () => {
    const base = "/p/demo/t/DEMO-1/r/r1";
    const html = page(
      "logs",
      [
        ["demo", "/p/demo"],
        ["DEMO-1", "/p/demo/t/DEMO-1"],
        ["r1", base],
        ["logs", `${base}/logs`],
      ],
      "<p>x</p>",
    );
    expect(html).toMatch(/<h1>logs<\/h1><nav class="tabs">/);
    expect(html).toContain(`href="${base}/logs" class="on" aria-current="page">Logs</a>`);
    expect(page("t", [["demo", "/p/demo"]], "")).not.toContain('class="tabs"');
  });

  it("REQ-WEB-18/AC1: a project section is marked in the sidebar", () => {
    const html = page(
      "demo · cost",
      [
        ["demo", "/p/demo"],
        ["cost", "/p/demo/cost"],
      ],
      "",
    );
    const side = html.slice(html.indexOf('<aside class="side">'), html.indexOf("</aside>"));
    expect(side).toMatch(/href="\/p\/demo\/cost" class="on"/);
    expect(side).not.toMatch(/href="\/p\/demo" class="on"/);
  });

  it("REQ-WEB-18/AC3: the matrix is a table and a case's status comes from the run's results, not the matrix text", () => {
    const html = runPage("demo", "DEMO-1", run({ matrixMd: MATRIX }));
    expect(html).not.toContain("| --- |");
    const row = html.slice(
      html.indexOf("<td>TC-01</td>"),
      html.indexOf("</tr>", html.indexOf("<td>TC-01</td>")),
    );
    expect(row).toContain("Cart total is rounded once");
    expect(row).toContain('<span class="s FAILED">FAILED</span>');
    expect(row).not.toContain("PASSED");
  });

  it("REQ-WEB-18/AC3: an escaped pipe in a title keeps the columns aligned", () => {
    const html = runPage(
      "demo",
      "DEMO-1",
      run({ matrixMd: MATRIX.replace("Cart total is rounded once", "Cart \\| empty state") }),
    );
    const row = html.slice(
      html.indexOf("<td>TC-01</td>"),
      html.indexOf("</tr>", html.indexOf("<td>TC-01</td>")),
    );
    expect(row).toContain("<td>Cart | empty state</td><td>AC1</td><td>API</td><td>0/1</td>");
    expect(row).not.toContain("PASSED");
  });

  it("REQ-WEB-18/AC3: a run with a report and no results still links its report as a tab", () => {
    const html = runPage("demo", "DEMO-1", run({ results: {} }));
    const tabs = html.slice(
      html.indexOf('<nav class="tabs">'),
      html.indexOf("</nav>", html.indexOf('<nav class="tabs">')),
    );
    expect(tabs).toContain(
      'href="/p/demo/t/DEMO-1/r/20261218-1521-f4c4/files/report/report.html">Full report</a>',
    );
    expect(runPage("demo", "DEMO-1", run({ hasReport: false }))).not.toContain("report.html");
  });

  it("REQ-WEB-18/AC3: the banner shows the matrix's causes only for the decision the run recorded", () => {
    expect(runPage("demo", "DEMO-1", run({ matrixMd: MATRIX }))).toContain(
      "(policy v1): TC-01 FAILED (high)",
    );
    const stale = runPage(
      "demo",
      "DEMO-1",
      run({ matrixMd: MATRIX.replace("Decision: NO-GO", "Decision: GO") }),
    );
    expect(stale).not.toContain("policy v1");
    const object = runPage(
      "demo",
      "DEMO-1",
      run({ record: { ...run().record, data: { decision: { decision: "GO" } } } }),
    );
    expect(object).toMatch(/class="decision go"[^>]*>Decision: GO/);
  });

  it("REQ-WEB-18/AC3: a plan approved by a model only is said so on the run page", () => {
    const note =
      "Plan v1 was approved by a model only (anthropic/x, 2026-12-18T15:00:00Z): no person approved it; steps <b>";
    const html = runPage("demo", "DEMO-1", run({ matrixMd: `${MATRIX}\n\n_${note}_\n` }));
    expect(html).toContain("was approved by a model only");
    expect(html).toContain("steps &lt;b&gt;");
  });

  it("REQ-WEB-18/AC3: a case in the results but missing from the matrix is still listed with its status", () => {
    const html = runPage(
      "demo",
      "DEMO-1",
      run({ matrixMd: MATRIX, results: { "TC-01": "FAILED", "TC-02": "PASSED", "TC-03": "BLOCKED" } }),
    );
    expect(html).toMatch(/<td>TC-03<\/td>.*<span class="s BLOCKED">BLOCKED<\/span>/s);
    expect(html).toMatch(/<span>Cases<\/span><strong>3<\/strong>/);
  });

  it("REQ-WEB-18/AC3: matrix text is escaped, never markup", () => {
    const html = runPage(
      "demo",
      "DEMO-1",
      run({ matrixMd: MATRIX.replace("Cart total is rounded once", "<img src=x onerror=alert(1)>") }),
    );
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });

  it("REQ-WEB-18/AC4: actions sit in cards; rarely used groups are folded", () => {
    const html = jobForms("demo", "DEMO-1", ["r1"], "tok");
    expect(html).toContain('<div class="actions">');
    expect(html).toMatch(/<details><summary>After the run<\/summary>/);
    expect(html).toMatch(/<details><summary>Certificate<\/summary>/);
    expect(html).not.toMatch(/<details open><summary>(After the run|Certificate)/);
  });

  it("REQ-WEB-18/AC4: the next step of a ticket is the primary action", () => {
    const html = stagesSection(
      "demo",
      "DEMO-1",
      "r1",
      { stages: [], next: { kind: "start", command: "plan", label: "Plan the tests" } },
      "tok",
    );
    expect(html).toMatch(/<button type="submit" class="primary">Plan the tests<\/button>/);
  });

  it("REQ-WEB-18/AC5: no script, and a narrow window stacks the sidebar above the content", () => {
    const html = runPage("demo", "DEMO-1", run({ matrixMd: MATRIX }));
    expect(html).not.toMatch(/<script/i);
    expect(html).toMatch(/@media \(max-width:\s*\d+px\)\{[^}]*\.side/);
  });
});
