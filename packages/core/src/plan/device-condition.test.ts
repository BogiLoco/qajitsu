import { describe, expect, it } from "vitest";
import { describeDeviceCondition } from "./device-condition.js";
import { renderPlanMarkdown } from "./plan-store.js";
import { PlanSchema } from "./schemas.js";

const plan = (device: unknown, type = "mobile", step: Record<string, unknown> = {}) => ({
  schema: 1,
  ticket: "DEMO-6",
  version: 1,
  cases: [
    {
      id: "TC-01",
      title: "The cart survives",
      type,
      priority: "high",
      source: [{ kind: "ac", id: "AC2" }],
      steps: [{ id: "S1", action: "Look at the cart", expect: { description: "1 item" }, device, ...step }],
      evidence: ["screenshot"],
    },
  ],
});
const problems = (...args: Parameters<typeof plan>): string[] =>
  PlanSchema.safeParse(plan(...args)).error?.issues.map((i) => i.message) ?? [];

describe("conditions of the phone in a step (REQ-EXEC-71)", () => {
  it("REQ-EXEC-71/AC1: a step names one condition, and the plan shown for approval says it in words", () => {
    for (const [device, words] of [
      [{ do: "offline" }, "the network goes off"],
      [{ do: "online" }, "the network comes back"],
      [{ do: "background", seconds: 30 }, "the app goes to the background for 30 s"],
      [{ do: "background" }, "the app goes to the background for 5 s"],
      [{ do: "lock", seconds: 10 }, "the screen is locked for 10 s"],
      [{ do: "restart_app" }, "the app is closed and opened again"],
      [{ do: "reboot" }, "the phone restarts and the app is opened"],
      [{ do: "advance_clock", seconds: 90_000 }, "the phone's clock moves forward by 1 d 1 h"],
      [{ do: "advance_clock", seconds: 61 }, "the phone's clock moves forward by 1 min 1 s"],
      [{ do: "update_app" }, "the app is updated from the previous version, keeping its data"],
      [{ do: "new_phone" }, "the app moves to a new phone: backup, new installation, restore"],
    ] as const) {
      const parsed = PlanSchema.parse(plan(device));
      expect(parsed.cases[0]?.steps[0]?.device).toEqual(device);
      expect(describeDeviceCondition(device)).toBe(words);
      expect(renderPlanMarkdown(parsed)).toContain(`Phone, before the step: ${words}`);
    }
  });

  it("REQ-EXEC-71/AC1: unknown conditions, wrong seconds, other case types and manual steps are refused", () => {
    expect(problems({ do: "factory_reset" })).not.toEqual([]);
    expect(problems({ do: "offline", online: true })).not.toEqual([]);
    expect(problems({ do: "advance_clock" })).toEqual(["advance_clock needs seconds"]);
    expect(problems({ do: "advance_clock", seconds: 31 * 86_400 + 1 })).not.toEqual([]);
    expect(problems({ do: "background", seconds: 601 })).toEqual(["background takes 1 to 600 seconds"]);
    expect(problems({ do: "reboot", seconds: 5 })).toEqual(["reboot takes no seconds"]);
    expect(problems({ do: "offline" }, "web")).toEqual(["Conditions of the phone belong to mobile cases"]);
    expect(problems({ do: "offline" }, "mobile", { manual: true, instructions: "Look at it" })).toEqual([
      "A manual step is performed by a person: put the condition on a step of its own",
    ]);
  });
});
