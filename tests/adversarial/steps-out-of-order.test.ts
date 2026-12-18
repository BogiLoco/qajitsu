// A lying author (REQ-EXEC-02/AC5, REQ-EXEC-03/AC6) runs a later step first: the badge is checked to be gone before it
// ever appeared, then the step that makes it appear runs. Each step holds on its own, yet the bug "the badge never goes
// away" would end PASSED. Steps run in plan order or the attempt does not pass.
import { PlanSchema } from "@qajitsu/core";
import { createCaseRuntime, createMasker, type UiDriver } from "@qajitsu/steps";
import { checkSpecSource } from "@qajitsu/verifier";
import { describe, expect, it } from "vitest";

const plan = PlanSchema.parse({
  schema: 1,
  ticket: "DEMO-6",
  version: 1,
  summary: "s",
  cases: [
    {
      id: "TC-01",
      title: "The badge goes away when the cart is emptied",
      type: "web",
      priority: "high",
      source: [{ kind: "ac", id: "AC1" }],
      steps: [
        {
          id: "S1",
          action: "Add a lamp",
          expect: { description: "badge shown", elements: { "testid:cart-badge": { visible: true } } },
        },
        {
          id: "S2",
          action: "Empty the cart",
          expect: { description: "badge gone", elements: { "testid:cart-badge": { visible: false } } },
        },
      ],
      evidence: ["screenshot"],
    },
  ],
  open_questions: [],
  out_of_scope: [],
});

/** The product's bug: once shown, the badge never goes away. */
const buggyShop = (): UiDriver => {
  let shown = false;
  return {
    goto: () => Promise.resolve(),
    click: (selector: string) => {
      if (selector === "testid:add-lamp") shown = true;
      return Promise.resolve();
    },
    url: () => "http://127.0.0.1:3000/",
    screenshot: () => Promise.resolve(new Uint8Array([1])),
    property: () => Promise.resolve(shown),
    bounds: () => Promise.resolve({ x: 0, y: 0, width: 5, height: 5 }),
  } as unknown as UiDriver;
};

const runtimeFor = (driver: UiDriver) =>
  createCaseRuntime({
    plan,
    caseId: "TC-01",
    attempt: 1,
    baseUrl: "http://127.0.0.1:3000",
    transport: () => Promise.reject(new Error("no API")),
    masker: createMasker(),
    allowedOrigins: ["http://127.0.0.1:3000"],
    accounts: {},
    now: () => 0,
    ui: () => Promise.resolve(driver),
  });

const S1 = `  await step("S1", async () => {
    await ui.goto("/");
    await ui.click("testid:add-lamp");
    verify("S1", "elements.testid:cart-badge.visible", await ui.visible("testid:cart-badge"), plan.expect("TC-01.S1.elements.testid:cart-badge.visible"));
  });
`;
const S2 = `  await step("S2", async () => {
    await ui.click("testid:empty-cart");
    verify("S2", "elements.testid:cart-badge.visible", await ui.visible("testid:cart-badge"), plan.expect("TC-01.S2.elements.testid:cart-badge.visible"));
  });
`;
const spec = (body: string) => `import type { CaseContext } from "@qajitsu/steps";
export const caseId = "TC-01";
export async function run({ step, verify, ui, plan }: CaseContext): Promise<void> {
${body}}
`;

describe("adversarial: steps out of plan order (INV-1)", () => {
  it("REQ-EXEC-02/AC5: the runtime refuses an earlier step after a later one, so the attempt cannot pass", async () => {
    const { context, finish } = runtimeFor(buggyShop());
    await context.step("S2", async () => {
      await context.ui.click("testid:empty-cart");
      context.verify("S2", "elements.testid:cart-badge.visible");
    });
    await expect(
      context.step("S1", async () => {
        await context.ui.goto("/");
        await context.ui.click("testid:add-lamp");
        context.verify("S1", "elements.testid:cart-badge.visible");
      }),
    ).rejects.toThrow(/plan order/);
    const record = await finish();
    expect(record.outcome).toBe("error");
    expect(record.error).toContain("plan order");
  });

  it("REQ-EXEC-02/AC5: in plan order the same bug fails", async () => {
    const { context, finish } = runtimeFor(buggyShop());
    await context.step("S1", async () => {
      await context.ui.goto("/");
      await context.ui.click("testid:add-lamp");
      context.verify("S1", "elements.testid:cart-badge.visible");
    });
    await context.step("S2", async () => {
      await context.ui.click("testid:empty-cart");
      context.verify("S2", "elements.testid:cart-badge.visible");
    });
    expect((await finish()).outcome).toBe("failed");
  });

  it("REQ-EXEC-03/AC6: the static check sends a spec with its steps out of order back to the author", () => {
    const problems = (src: string) => checkSpecSource(src, "TC-01", plan).map((p) => p.message);
    expect(problems(spec(S1 + S2)).filter((m) => m.includes("plan order"))).toEqual([]);
    // A helper declared above run() is called in plan order: only the order inside run() is read; the runtime checks the rest.
    const helper = spec(S1 + "  await second();\n").replace(
      "export async function run",
      `async function second(): Promise<void> {\n${S2}}\nexport async function run`,
    );
    expect(problems(helper).filter((m) => m.includes("plan order"))).toEqual([]);
    expect(problems(spec(S2 + S1))).toContain('step("S1") comes after step("S2"): steps run in plan order');
  });
});
