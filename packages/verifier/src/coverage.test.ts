import { readFileSync } from "node:fs";
import { PlanSchema } from "@qajitsu/core";
import { describe, expect, it } from "vitest";
import { checkPlanCoverage, coverageMatrix, endpointReach, formatCoverageGaps } from "./coverage.js";

const criteria = [
  "GET /cart returns total = sum of (unit price × quantity) for all lines, rounded once to 2 decimals.",
  "POST /cart/discount with a valid code reduces the total by the code's percentage.",
  "Applying a second code replaces the first; codes never stack.",
  "An unknown code returns 404 with error code DISCOUNT_NOT_FOUND and leaves the total unchanged.",
];
const draft = JSON.parse(
  readFileSync(new URL("../../../fixtures/plans/demo-1-draft.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const plan = (edit: (p: Record<string, unknown>) => void = () => undefined) => {
  const p = structuredClone(draft);
  edit(p);
  return PlanSchema.parse({ schema: 1, ticket: "DEMO-1", version: 1, ...p });
};
const endpoints = [
  { method: "GET", path: "/cart" },
  { method: "POST", path: "/orders/{id}/cancel" },
];

describe("coverage computed by code (REQ-PLAN-14)", () => {
  it("REQ-PLAN-14/AC1+AC2: criteria are covered by a case's ac source, a quote of them, an existing test or an exclusion with a reason; endpoints by a case that calls them", () => {
    const covered = plan((p) => {
      p["out_of_scope"] = [
        "AC2: the percentage is checked by the pricing service's own tests",
        "POST /orders/{id}/cancel: not part of this change's behaviour",
      ];
      p["existing_coverage"] = [{ repo: "tests", file: "a.spec.ts", title: "unknown code", covers: ["AC4"] }];
    });
    expect(checkPlanCoverage(covered, { acceptanceCriteria: criteria, endpoints })).toEqual([]);
  });

  it("REQ-PLAN-14/AC1+AC2+AC3: what no case covers is listed with what to do", () => {
    // The fixture excludes AC2 and AC4 on purpose; without those exclusions they are gaps.
    const gaps = checkPlanCoverage(
      plan((p) => {
        p["out_of_scope"] = [];
      }),
      { acceptanceCriteria: criteria, endpoints },
    );
    expect(gaps.map((g) => g.id)).toEqual(["AC2", "AC4", "POST /orders/{id}/cancel"]);
    expect(formatCoverageGaps(gaps)).toBe(
      [
        '  ? AC2 "POST /cart/discount with a valid code reduces the total by the code\'s percentage."',
        '  ? AC4 "An unknown code returns 404 with error code DISCOUNT_NOT_FOUND and leaves the total unchanged."',
        "  ? POST /orders/{id}/cancel changed in the diff",
        '  Add a case, or exclude each on purpose in out_of_scope with a reason, e.g. "AC2: why".',
      ].join("\n"),
    );
  });

  it("REQ-PLAN-14/AC1: an exclusion needs a reason; a bare id or a mention in passing does not count", () => {
    const gaps = checkPlanCoverage(
      plan((p) => {
        p["out_of_scope"] = ["AC2", "Discount codes like in AC4 are fun", "GET /cart-items — not changed"];
      }),
      { acceptanceCriteria: criteria, endpoints: [] },
    );
    expect(gaps.map((g) => g.id)).toEqual(["AC2", "AC4"]);
  });

  it("REQ-PLAN-14/AC2: a templated endpoint is covered by a call with a real id; a call to another endpoint is not", () => {
    const withCancel = plan((p) => {
      const cases = p["cases"] as { steps: { action: string }[] }[];
      const step = cases[0]?.steps[0];
      if (step) step.action = "POST /orders/42/cancel";
    });
    expect(checkPlanCoverage(withCancel, { acceptanceCriteria: [], endpoints }).map((g) => g.id)).toEqual([
      "GET /cart",
    ]);
  });

  it("REQ-PLAN-14/AC2: a changed page is covered by a web case that opens it; an API case or another page does not count (dogfood 2026-10-25)", () => {
    const web = (type: string, action: string) =>
      PlanSchema.parse({
        schema: 1,
        ticket: "DEMO-11",
        version: 1,
        summary: "s",
        cases: [
          {
            id: "TC-01",
            title: "Notes",
            type,
            priority: "high",
            source: [{ kind: "ac", id: "AC1" }],
            evidence: ["screenshot"],
            steps: [{ id: "S1", action, expect: { description: "d", texts: ["Notes"] } }],
          },
        ],
      });
    const pages = [{ path: "/app/notes" }];
    const gaps = (type: string, action: string) =>
      checkPlanCoverage(web(type, action), { acceptanceCriteria: [], endpoints: pages }).map((g) => g.id);
    expect(gaps("web", "Navigate to Notes Page (/app/notes)")).toEqual([]);
    expect(gaps("web", "Open /app/notes, go offline")).toEqual([]);
    expect(gaps("web", "Open /app/notes-archive")).toEqual(["/app/notes"]);
    expect(gaps("api", "Open /app/notes")).toEqual(["/app/notes"]);
  });

  it("REQ-EVD-09/AC2: which case reached which changed endpoint, from recorded requests only", () => {
    const reached = new Map([
      [
        "TC-01",
        [
          { method: "POST", path: "/orders/42/cancel" },
          { method: "GET", path: "/app/notes" },
        ],
      ],
      ["TC-02", [{ method: "GET", path: "/orders/42" }]],
      ["TC-03", []],
    ]);
    expect(
      endpointReach(
        [
          { method: "POST", path: "/orders/{id}/cancel" },
          { method: "GET", path: "/orders/:id" },
          { path: "/app/notes" },
          { method: "DELETE", path: "/orders/{id}" },
        ],
        reached,
      ),
    ).toEqual([
      { id: "POST /orders/{id}/cancel", cases: ["TC-01"] },
      { id: "GET /orders/:id", cases: ["TC-02"] },
      { id: "/app/notes", cases: ["TC-01"] },
      { id: "DELETE /orders/{id}", cases: [] },
    ]);
  });
});

describe("the coverage matrix for the reviewer (REQ-WEB-07/AC2)", () => {
  it("REQ-WEB-07/AC2 + REQ-PLAN-14: each criterion with the cases that cover it, an existing test or its exclusion, by the same rules", () => {
    const p = plan((x) => {
      x["out_of_scope"] = ["AC4: the 404 is covered by the pricing service's own tests"];
    });
    const rows = coverageMatrix(p, { acceptanceCriteria: criteria, endpoints });
    expect(rows.map((r) => r.id)).toEqual([
      "AC1",
      "AC2",
      "AC3",
      "AC4",
      "GET /cart",
      "POST /orders/{id}/cancel",
    ]);
    const ac1 = rows.find((r) => r.id === "AC1");
    expect(ac1?.cases.length).toBeGreaterThan(0);
    expect(ac1?.text).toBe(criteria[0]);
    expect(rows.find((r) => r.id === "AC4")?.excluded).toBe(
      "the 404 is covered by the pricing service's own tests",
    );
    const gaps = checkPlanCoverage(p, { acceptanceCriteria: criteria, endpoints }).map((g) => g.id);
    // A row is uncovered exactly when checkPlanCoverage lists it: one rule, two views.
    for (const r of rows) expect(r.covered, r.id).toBe(!gaps.includes(r.id));
    expect(rows.find((r) => r.id === "POST /orders/{id}/cancel")?.covered).toBe(false);
  });
});
describe("the exact coverage rules (REQ-PLAN-14, mutation triage REQ-NFR-14/AC4)", () => {
  type Source = { kind: "ac"; id: string } | { kind: "quote"; text: string };
  interface Case {
    id: string;
    type?: string;
    source?: Source[];
    actions: string[];
  }
  const build = (cases: Case[], extra: Record<string, unknown> = {}) =>
    PlanSchema.parse({
      schema: 1,
      ticket: "DEMO-1",
      version: 1,
      summary: "s",
      cases: cases.map((c) => ({
        id: c.id,
        title: c.id,
        type: c.type ?? "api",
        priority: "high",
        source: c.source ?? [{ kind: "ac", id: "AC99" }],
        evidence: ["request"],
        steps: c.actions.map((action, i) => ({
          id: `S${String(i + 1)}`,
          action,
          expect: { description: "d", status: 200 },
        })),
      })),
      ...extra,
    });
  const quoting = (text: string) =>
    build([{ id: "TC-01", source: [{ kind: "quote", text }], actions: ["x"] }]);
  const coveredCriteria = (p: ReturnType<typeof build>, acs: readonly string[]) =>
    coverageMatrix(p, { acceptanceCriteria: acs, endpoints: [] })
      .filter((r) => r.covered)
      .map((r) => r.id);
  const twoCriteria = ["Applying a second code replaces the first; codes never stack.", "Totals round once."];

  it("REQ-PLAN-14/AC1: a quote counts when it is at least 12 characters of the criterion, spaces and case aside", () => {
    expect(coveredCriteria(quoting("never stack."), twoCriteria)).toEqual(["AC1"]);
    expect(coveredCriteria(quoting("ever stack."), twoCriteria)).toEqual([]);
    expect(coveredCriteria(quoting("  CODES   never STACK "), twoCriteria)).toEqual(["AC1"]);
    // Spaces are folded, not removed: words run together are not a quote.
    expect(coveredCriteria(quoting("applyinga second code"), twoCriteria)).toEqual([]);
  });

  it("REQ-PLAN-14/AC1: a quote labelled ACn: covers exactly that criterion, wherever its text came from", () => {
    expect(coveredCriteria(quoting("AC2: whatever the agent wrote"), twoCriteria)).toEqual(["AC2"]);
    expect(coveredCriteria(quoting("  AC2 : whatever"), twoCriteria)).toEqual(["AC2"]);
    expect(coveredCriteria(quoting("AC1: totals round once."), twoCriteria)).toEqual(["AC1"]);
    // A label in the middle is a mention, and "ACx" without a number is no label.
    expect(coveredCriteria(quoting("as said in AC2: whatever"), twoCriteria)).toEqual([]);
    expect(coveredCriteria(quoting("ACx: whatever"), twoCriteria)).toEqual([]);
    const twelve = Array.from({ length: 12 }, (_, i) => `Criterion number ${String(i + 1)} holds.`);
    expect(coveredCriteria(quoting("AC12: the last one"), twelve)).toEqual(["AC12"]);
  });

  it("REQ-PLAN-14/AC1: one matching source covers; other sources of the case do not matter", () => {
    const p = build([
      {
        id: "TC-01",
        source: [
          { kind: "ac", id: "AC9" },
          { kind: "ac", id: "AC2" },
        ],
        actions: ["x"],
      },
      { id: "TC-02", source: [{ kind: "ac", id: "AC2" }], actions: ["x"] },
    ]);
    const rows = coverageMatrix(p, {
      acceptanceCriteria: twoCriteria,
      endpoints: [],
    });
    expect(rows.find((r) => r.id === "AC2")?.cases).toEqual(["TC-01", "TC-02"]);
    expect(rows.find((r) => r.id === "AC1")).toStrictEqual({
      kind: "criterion",
      id: "AC1",
      text: twoCriteria[0],
      cases: [],
      existing: [],
      covered: false,
    });
  });

  it("REQ-PLAN-14/AC1: existing tests count only for the criteria they name", () => {
    const p = build([{ id: "TC-01", actions: ["x"] }], {
      existing_coverage: [{ repo: "tests", file: "a.spec.ts", title: "t", covers: ["AC2"] }],
    });
    const rows = coverageMatrix(p, {
      acceptanceCriteria: twoCriteria,
      endpoints: [],
    });
    expect(rows.map((r) => r.existing)).toEqual([[], ["tests/a.spec.ts"]]);
  });

  it("REQ-PLAN-14/AC1: an exclusion is one line: the id, a colon or a spaced dash, and a reason", () => {
    const excluded = (entry: string) =>
      coverageMatrix(build([{ id: "TC-01", actions: ["x"] }], { out_of_scope: [entry] }), {
        acceptanceCriteria: twoCriteria,
        endpoints: [{ method: "POST", path: "/orders" }],
      })
        .filter((r) => r.excluded !== undefined)
        .map((r) => [r.id, r.excluded]);
    expect(excluded("AC2 : rounding is the pricing service's")).toEqual([
      ["AC2", "rounding is the pricing service's"],
    ]);
    expect(excluded("ac2:  twice spaced")).toEqual([["AC2", "twice spaced"]]);
    expect(excluded("POST /orders — not in this change")).toEqual([["POST /orders", "not in this change"]]);
    expect(excluded("POST /orders -  not in this change")).toEqual([["POST /orders", "not in this change"]]);
    expect(excluded("/orders – any method")).toEqual([["POST /orders", "any method"]]);
    // On a second line it is a mention in passing, not an exclusion.
    expect(excluded("Notes from the review\nAC2: later")).toEqual([]);
    // A reason that runs onto a second line is not taken as one: the gap stays visible.
    expect(excluded("AC2: rounding\nis elsewhere")).toEqual([]);
  });

  it("REQ-PLAN-14/AC2: a call matches its endpoint whatever the case, path parameters and dots included", () => {
    const callers = (endpoint: { method?: string; path: string }, ...actions: string[]) =>
      coverageMatrix(build([{ id: "TC-01", actions }]), {
        acceptanceCriteria: [],
        endpoints: [endpoint],
      })[0];
    expect(callers({ method: "get", path: "/cart" }, "get /cart")).toStrictEqual({
      kind: "endpoint",
      id: "GET /cart",
      cases: ["TC-01"],
      existing: [],
      covered: true,
    });
    expect(callers({ method: "GET", path: "/cart" }, "get /cart")?.covered).toBe(true);
    expect(callers({ method: "GET", path: "/orders/:orderId" }, "GET /orders/42")?.covered).toBe(true);
    expect(callers({ method: "GET", path: "/orders/:id" }, "GET /orders/42")?.covered).toBe(true);
    expect(callers({ method: "GET", path: "/v1.0/items" }, "GET /v1.0/items")?.covered).toBe(true);
    expect(callers({ method: "GET", path: "/v1.0/items" }, "GET /v1x0/items")?.covered).toBe(false);
    // Any step of the case may call it.
    expect(callers({ method: "POST", path: "/cart" }, "GET /cart", "POST /cart")?.cases).toEqual(["TC-01"]);
    // A path without a method is reached by any verb, also from an API case.
    expect(callers({ path: "/app/notes" }, "GET /app/notes")?.covered).toBe(true);
  });

  it("REQ-PLAN-14/AC2: a page is opened by any step of a web case; an endpoint with a method is not opened, it is called", () => {
    const web = (endpoint: { method?: string; path: string }, ...actions: string[]) =>
      coverageMatrix(build([{ id: "TC-01", type: "web", actions }]), {
        acceptanceCriteria: [],
        endpoints: [endpoint],
      })[0]?.covered;
    expect(web({ path: "/help.html" }, "Log in", "Open /help.html")).toBe(true);
    expect(web({ path: "/help.html" }, "Open /helpxhtml")).toBe(false);
    expect(web({ method: "POST", path: "/orders" }, "Open /orders")).toBe(false);
  });

  it("REQ-PLAN-14/AC3: gaps keep the criterion text and nothing else; no gaps, no lines", () => {
    const p = build([{ id: "TC-01", actions: ["x"] }]);
    expect(
      checkPlanCoverage(p, {
        acceptanceCriteria: ["Only one."],
        endpoints: [{ method: "GET", path: "/a" }],
      }),
    ).toStrictEqual([
      { kind: "criterion", id: "AC1", text: "Only one." },
      { kind: "endpoint", id: "GET /a" },
    ]);
    expect(formatCoverageGaps([])).toBe("");
    expect(formatCoverageGaps([{ kind: "criterion", id: "AC7" }])).toBe(
      [
        '  ? AC7 ""',
        '  Add a case, or exclude each on purpose in out_of_scope with a reason, e.g. "AC7: why".',
      ].join("\n"),
    );
  });

  it("REQ-EVD-09/AC2: recorded requests match named path parameters, dots literally, and the method whatever its case", () => {
    const reach = (endpoint: { method?: string; path: string }, method: string, path: string) =>
      endpointReach([endpoint], new Map([["TC-01", [{ method, path }]]]))[0]?.cases;
    expect(reach({ method: "get", path: "/orders/:orderId" }, "GET", "/orders/42")).toEqual(["TC-01"]);
    expect(reach({ method: "GET", path: "/v1.0/a" }, "get", "/v1.0/a")).toEqual(["TC-01"]);
    expect(reach({ method: "GET", path: "/v1.0/a" }, "GET", "/v1x0/a")).toEqual([]);
    // Cases in a stable order, whatever order the runner recorded them in.
    const both = new Map([
      ["TC-02", [{ method: "GET", path: "/a" }]],
      ["TC-01", [{ method: "GET", path: "/a" }]],
    ]);
    expect(endpointReach([{ method: "GET", path: "/a" }], both)[0]?.cases).toEqual(["TC-01", "TC-02"]);
  });
});
