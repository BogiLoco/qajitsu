// A lying author (REQ-EXEC-71/AC2+AC3) avoids the moment that breaks the app: it leaves out the step that restarts the
// phone, swallows the error of a condition that did not happen, or performs the step twice. The case must not pass.
import { PlanSchema } from "@qajitsu/core";
import { createCaseRuntime, createMasker, type UiDriver } from "@qajitsu/steps";
import { describe, expect, it } from "vitest";

const element = { "testid:cart": { visible: true } };
const plan = PlanSchema.parse({
  schema: 1,
  ticket: "DEMO-6",
  version: 1,
  cases: [
    {
      id: "TC-01",
      title: "The cart survives a restart of the phone",
      type: "mobile",
      priority: "high",
      source: [{ kind: "ac", id: "AC1" }],
      steps: [
        { id: "S1", action: "Fill the cart", expect: { description: "shown", elements: element } },
        {
          id: "S2",
          action: "Look again",
          device: { do: "reboot" },
          expect: { description: "still shown", elements: element },
        },
      ],
      evidence: ["screenshot"],
    },
  ],
});

/** The product's bug: the cart is empty after a restart. */
const forgetfulApp = (condition?: () => Promise<never>) => {
  const seen = { restarts: 0 };
  const driver = {
    click: () => Promise.resolve(),
    url: () => "app:launch",
    dom: () => Promise.resolve(""),
    pageText: () => Promise.resolve(""),
    screenshot: () => Promise.resolve(new Uint8Array([1])),
    property: () => Promise.resolve(seen.restarts === 0),
    condition:
      condition ??
      (() => {
        seen.restarts++;
        return Promise.resolve({ boot: "new" });
      }),
  } as unknown as UiDriver;
  const runtime = createCaseRuntime({
    plan,
    caseId: "TC-01",
    attempt: 1,
    baseUrl: "http://127.0.0.1:3000",
    transport: () => Promise.reject(new Error("no API")),
    masker: createMasker(),
    allowedOrigins: [],
    accounts: {},
    now: () => 0,
    ui: () => Promise.resolve(driver),
  });
  const look = (id: string) =>
    runtime.context.step(id, () => {
      runtime.context.verify(id, "elements.testid:cart.visible");
      return Promise.resolve();
    });
  return { ...runtime, look, seen };
};

describe("adversarial: conditions of the phone (REQ-EXEC-71, INV-1)", () => {
  it("REQ-EXEC-71/AC2: an honest spec sees the bug, also when it never mentions the restart", async () => {
    const { look, finish, seen } = forgetfulApp();
    await look("S1");
    await look("S2");
    expect((await finish()).outcome).toBe("failed");
    expect(seen.restarts).toBe(1);
  });

  it("REQ-EXEC-71/AC2: leaving out the step with the restart is not a pass", async () => {
    const { look, finish } = forgetfulApp();
    await look("S1");
    const record = await finish();
    expect(record.outcome).toBe("error");
    expect(record.error).toContain("S2");
  });

  it("REQ-EXEC-71/AC3: swallowing the error of a restart that did not happen is not a pass", async () => {
    const { look, finish } = forgetfulApp(() => Promise.reject(new Error("the phone did not restart")));
    await look("S1");
    await look("S2").catch(() => undefined);
    await look("S2").catch(() => undefined);
    const record = await finish();
    expect(record.outcome).toBe("error");
    expect(record.error).toContain("the phone did not restart");
  });

  it("REQ-EXEC-71/AC2: the spec's context offers no way to perform or fake a condition", () => {
    const { context } = forgetfulApp();
    expect(Object.keys(context)).not.toContain("condition");
    expect("condition" in context.ui).toBe(false);
  });
});
