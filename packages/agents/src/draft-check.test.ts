import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { RunWorkspace } from "@qajitsu/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFetchedRun } from "../../../tests/support/run-fixture.js";
import { buildChangeContext } from "./context.js";
import { checkAnalysisDraft, checkPlanDraft } from "./roles-run.js";

const draft = JSON.parse(
  readFileSync(new URL("../../../fixtures/plans/demo-1-draft.json", import.meta.url), "utf8"),
) as { cases: { source: unknown[]; steps: { expect: Record<string, unknown> }[] }[] } & Record<
  string,
  unknown
>;

const analysis = {
  summary: "Cart total rounding and discount codes in the cart API.",
  change_type: ["api"],
  endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
  screens: [],
  risks: [],
  confidence: "high",
  open_questions: [],
};

describe("drafts written outside QAJitsu get the planner's checks (REQ-GEN-07/AC2)", () => {
  let root: string;
  let ws: RunWorkspace;
  beforeEach(async () => {
    ({ root, ws } = await createFetchedRun());
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const now = new Date("2026-12-10T10:00:00Z");

  it("REQ-GEN-07/AC2: a draft that passes the planner's checks is accepted and finished as the planner's would be", async () => {
    const r = checkPlanDraft(draft, await buildChangeContext(ws), { now });
    expect(r.ok).toBe(true);
    if (r.ok)
      expect(r.value.cases.map((c) => c.id)).toEqual(
        draft.cases.map((c) => (c as unknown as { id: string }).id),
      );
  });

  it("REQ-GEN-07/AC2: a draft that is not a plan is refused with every schema problem", async () => {
    const r = checkPlanDraft({ summary: "x", cases: "none" }, await buildChangeContext(ws), { now });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join("\n")).toMatch(/cases/);
  });

  it("REQ-GEN-07/AC2 + INV-4: a draft citing a criterion the ticket does not have is refused, never accepted", async () => {
    const forged = structuredClone(draft);
    (forged.cases[0] as { source: unknown[] }).source = [{ kind: "ac", id: "AC99" }];
    const r = checkPlanDraft(forged, await buildChangeContext(ws), { now });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join("\n")).toMatch(/AC99/);
  });

  it("REQ-GEN-07/AC2: an analysis draft is checked against the change's real sources", async () => {
    const context = await buildChangeContext(ws);
    expect(checkAnalysisDraft(analysis, context, { now }).ok).toBe(true);
    const forged = {
      ...analysis,
      endpoints: [
        {
          method: "GET",
          path: "/cart",
          source: [{ kind: "diff", repo: "shop", file: "src/nope.ts", lines: "1-2" }],
        },
      ],
    };
    const r = checkAnalysisDraft(forged, context, { now });
    expect(r.ok).toBe(false);
    expect(checkAnalysisDraft({ summary: 1 }, context, { now }).ok).toBe(false);
  });
});
