import { describe, expect, it } from "vitest";
import { PlanSchema } from "./schemas.js";

const plan = (type: string, device: unknown) => ({
  schema: 1,
  ticket: "DEMO-6",
  version: 1,
  cases: [
    {
      id: "TC-01",
      title: "Level 3 opens the Premium screen",
      type,
      priority: "high",
      source: [{ kind: "ac", id: "AC2" }],
      device,
      steps: [{ id: "S1", action: "Tap level 3", expect: { description: "Premium screen" } }],
      evidence: ["screenshot"],
    },
  ],
});
const issues = (type: string, device: unknown): string[] => {
  const r = PlanSchema.safeParse(plan(type, device));
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("device settings of a mobile case (REQ-EXEC-43)", () => {
  it("REQ-EXEC-43/AC6+AC7: a mobile case names its permissions and launch extras", () => {
    const parsed = PlanSchema.parse(
      plan("mobile", {
        permissions: { camera: "denied", location: "granted" },
        launch_extras: { route: "/debug/progress?level=2&stars=1", "pl.app.mode": "qa" },
      }),
    );
    expect(parsed.cases[0]?.device).toEqual({
      permissions: { camera: "denied", location: "granted" },
      launch_extras: { route: "/debug/progress?level=2&stars=1", "pl.app.mode": "qa" },
    });
  });

  it("REQ-EXEC-43/AC7: extras that cannot reach the app unchanged are refused in the plan", () => {
    for (const value of ["a b", "it's", "a\\b", "a\nb", "", "x".repeat(301)])
      expect(issues("mobile", { launch_extras: { route: value } }), JSON.stringify(value)).not.toEqual([]);
    for (const key of ["1route", "a b", "a;b", ""])
      expect(issues("mobile", { launch_extras: { [key]: "x" } }), key).not.toEqual([]);
    expect(
      issues("mobile", {
        launch_extras: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${String(i)}`, "v"])),
      }),
    ).not.toEqual([]);
  });

  it("REQ-EXEC-43/AC6: only known permissions, granted or denied, and only on mobile cases", () => {
    expect(issues("mobile", { permissions: { storage: "granted" } })).not.toEqual([]);
    expect(issues("mobile", { permissions: { camera: "ask" } })).not.toEqual([]);
    expect(issues("mobile", { extra: true })).not.toEqual([]);
    expect(issues("web", { permissions: { camera: "granted" } })).toEqual([
      "cases.0.device: Device settings belong to mobile cases",
    ]);
  });
});
