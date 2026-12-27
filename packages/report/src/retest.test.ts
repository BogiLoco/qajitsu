import { describe, expect, it } from "vitest";
import { renderRetestHtml, renderRetestMarkdown, type RetestModel } from "./retest.js";

const model: RetestModel = {
  date: "2026-12-27 12:00",
  environment: "local",
  cases: [
    {
      ticket: "DEMO-1",
      caseId: "TC-01",
      title: "Total <b>rounded</b> | once",
      bugs: ["DEMO-90"],
      history: [
        { version: "app 1.0", status: "FAILED", runId: "r1" },
        { version: "app 1.1", status: "PASSED", runId: "r2" },
      ],
      outcome: "FIXED",
      reason: "failed before and passes now",
    },
    {
      ticket: "DEMO-2",
      caseId: "TC-03",
      title: "Back keeps the cart",
      bugs: [],
      history: [{ version: "unknown version", status: "FAILED", runId: "r3" }],
      outcome: "STILL FAILING",
      reason: "fails as before",
    },
  ],
  problems: [{ ticket: "DEMO-3", problem: "publish gates failed" }],
};

describe("retest report (REQ-VER-25)", () => {
  it("REQ-VER-25/AC4: open failures come first, with bugs, every version tested and what could not be retested", () => {
    const text = renderRetestMarkdown(model);
    expect(text).toContain(
      "**2 known failure(s) retested: 1 STILL FAILING, 1 FIXED; 1 ticket(s) could not be retested.**",
    );
    expect(text).toContain("| DEMO-90 | app 1.0: FAILED → app 1.1: PASSED | failed before and passes now |");
    expect(text.indexOf("STILL FAILING | DEMO-2")).toBeLessThan(text.indexOf("FIXED | DEMO-1"));
    expect(text).toContain("- DEMO-3: publish gates failed");
    const html = renderRetestHtml(model);
    expect(html).toContain('<td class="bad">STILL FAILING</td>');
    expect(html).toContain("Total &lt;b&gt;rounded&lt;/b&gt; | once");
    expect(html).toContain("<li>DEMO-3: publish gates failed</li>");
    expect(renderRetestMarkdown({ ...model, cases: [], problems: [] })).toContain(
      "**0 known failure(s) retested: none.**",
    );
  });
});
