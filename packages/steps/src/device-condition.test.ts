import { PlanSchema } from "@qajitsu/core";
import { describe, expect, it } from "vitest";
import { createMasker } from "./masking.js";
import { createCaseRuntime } from "./runtime.js";
import type { UiDriver } from "./ui.js";

const plan = (steps: readonly Record<string, unknown>[]) =>
  PlanSchema.parse({
    schema: 1,
    ticket: "DEMO-6",
    version: 1,
    cases: [
      {
        id: "TC-01",
        title: "The cart survives",
        type: "mobile",
        priority: "high",
        source: [{ kind: "ac", id: "AC1" }],
        steps: steps.map((s, i) => ({
          id: `S${String(i + 1)}`,
          action: "look",
          expect: { description: "still there" },
          ...s,
        })),
        evidence: ["screenshot"],
      },
    ],
  });

const runtime = (steps: readonly Record<string, unknown>[], condition?: UiDriver["condition"]) => {
  const calls: string[] = [];
  const driver = {
    screenshot: () => Promise.resolve(new Uint8Array([1])),
    url: () => "app:launch",
    dom: () => Promise.resolve(""),
    pageText: () => Promise.resolve(""),
    click: (s: string) => Promise.resolve(calls.push(`click ${s}`)),
    property: () => Promise.resolve(true),
    ...(condition ? { condition } : {}),
  } as unknown as UiDriver;
  const rt = createCaseRuntime({
    plan: plan(steps),
    caseId: "TC-01",
    attempt: 1,
    baseUrl: "http://127.0.0.1:3000",
    transport: () => Promise.resolve({ status: 200, headers: {}, text: "{}" }),
    masker: createMasker({ secrets: ["secret-value-123"] }),
    allowedOrigins: [],
    accounts: {},
    now: () => 0,
    ui: () => Promise.resolve(driver),
  });
  return { rt, calls };
};

describe("conditions of the phone in the trusted runtime (REQ-EXEC-71)", () => {
  it("REQ-EXEC-71/AC2+AC3: the condition runs once, before the step's actions, and what was observed is evidence", async () => {
    const done: unknown[] = [];
    const { rt, calls } = runtime(
      [
        {
          device: { do: "offline" },
          wait: { timeout_s: 1, interval_s: 0.2 },
          expect: { description: "d", elements: { "testid:cart": { visible: true } } },
        },
      ],
      (c) => {
        calls.push(c.do);
        done.push(c);
        return Promise.resolve({ network: "none", note: "secret-value-123" });
      },
    );
    await rt.context.step("S1", async () => {
      await rt.context.ui.click("testid:cart");
      rt.context.verify("S1", "elements.testid:cart.visible", undefined, true);
    });
    const record = await rt.finish();
    expect(record.outcome).toBe("passed");
    expect(calls).toEqual(["offline", "click testid:cart"]);
    expect(done).toEqual([{ do: "offline" }]);
    const evidence = record.evidence.find((e) => e.name === "S1-device.json");
    expect(JSON.parse(String(evidence?.content))).toEqual({
      condition: { do: "offline" },
      observed: { network: "none", note: "***" },
    });
  });

  it("REQ-EXEC-71/AC3: a condition that fails, or a device that has none, is an error, never a pass or a failure", async () => {
    const broken = runtime([{ device: { do: "reboot" } }], () => Promise.reject(new Error("still booting")));
    await expect(broken.rt.context.step("S1", () => Promise.resolve())).rejects.toThrow("still booting");
    const record = await broken.rt.finish();
    expect([record.outcome, record.error]).toEqual([
      "error",
      expect.stringContaining("the phone restarts and the app is opened: still booting"),
    ]);
    const none = runtime([{ device: { do: "lock" } }]);
    await expect(none.rt.context.step("S1", () => Promise.resolve())).rejects.toThrow(
      "not available in native apps",
    );
    expect((await none.rt.finish()).outcome).toBe("error");
  });

  it("REQ-EXEC-71/AC2: a step with a condition that never ran, or began without it, cannot pass", async () => {
    const skipped = runtime([{}, { device: { do: "offline" } }], () => Promise.resolve({}));
    await skipped.rt.context.step("S1", () => Promise.resolve());
    const record = await skipped.rt.finish();
    expect([record.outcome, record.error]).toEqual([
      "error",
      "step S2 was not performed, so the phone was never in its condition: the network goes off",
    ]);
    const without = runtime([{ device: { do: "offline" } }], () => Promise.resolve({}));
    without.rt.beginStep("S1");
    await without.rt.endStep("S1");
    expect((await without.rt.finish()).outcome).toBe("error");
  });
});
