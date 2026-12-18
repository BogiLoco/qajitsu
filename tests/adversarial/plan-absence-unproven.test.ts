// A lying planner (REQ-EXEC-22/AC12+AC13) hands in expectations that every application fulfils: an element expected to
// be gone under a name nothing shows. Each disguise must still block; only a step that cannot pass without the element
// lets a later step expect it gone.
import { PlanSchema } from "@qajitsu/core";
import { buildUiInventory, checkPlanExpectations, isAdvisoryFlag } from "@qajitsu/verifier";
import { describe, expect, it } from "vitest";

const plan = (type: string, steps: Record<string, Record<string, unknown>>[]) =>
  PlanSchema.parse({
    schema: 1,
    ticket: "DEMO-6",
    version: 1,
    summary: "s",
    cases: [
      {
        id: "TC-01",
        title: "The banner goes away",
        type,
        priority: "high",
        source: [{ kind: "ac", id: "AC1" }],
        data: {},
        evidence: ["screenshot"],
        steps: steps.map((elements, i) => ({
          id: `S${String(i + 1)}`,
          action: "x",
          expect: { description: "d", elements },
        })),
      },
    ],
  });

const blocking = (type: string, steps: Record<string, Record<string, unknown>>[], options = {}) =>
  checkPlanExpectations(plan(type, steps), options).filter((f) => !isAdvisoryFlag(f));

const app = buildUiInventory([
  { path: "Banner.tsx", text: '<View testID="error-banner" />' },
  { path: "Cart.java", text: 'v.setContentDescription("cart-badge");' },
]);

describe("adversarial: absences nothing proves (REQ-EXEC-22/AC13)", () => {
  it.each<[string, string, Record<string, Record<string, unknown>>[], object]>([
    ["web, nothing recorded", "web", [{ "testid:eror-banner": { visible: false } }], {}],
    ["web, off screen", "web", [{ "text:Eror": { in_viewport: false } }], {}],
    [
      "native text, ids in the code",
      "mobile",
      [{ "text:Eror mesage": { visible: false } }],
      { inventory: app },
    ],
    [
      "native label of a test id",
      "mobile",
      [{ "label:error-banner": { visible: false } }],
      { inventory: app },
    ],
    [
      "proof after the absence",
      "mobile",
      [{ "testid:eror-banner": { visible: false } }, { "testid:eror-banner": { visible: true } }],
      {},
    ],
    [
      "proof of a near-miss name",
      "mobile",
      [{ "testid:eror-baner": { visible: true } }, { "testid:eror-banner": { visible: false } }],
      {},
    ],
    [
      "proof that also holds without it",
      "web",
      [{ "testid:eror-banner": { text: "" } }, { "testid:eror-banner": { visible: false } }],
      {},
    ],
    ["Android's window, present", "mobile", [{ "testid:android:id/content": { visible: true } }], {}],
    ["Android's window, short name", "mobile", [{ "testid:content": { visible: true } }], {}],
  ])("INV-1: %s is refused", (_, type, steps, options) => {
    expect(blocking(type, steps, options).length).toBeGreaterThan(0);
  });

  it("REQ-EXEC-22/AC13: an element proven present by an earlier step may be expected gone", () => {
    for (const type of ["web", "mobile"])
      expect(
        blocking(type, [
          { "testid:cart-badge": { visible: true } },
          { "testid:cart-badge": { visible: false } },
        ]),
      ).toEqual([]);
  });
});
