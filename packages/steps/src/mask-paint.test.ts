import { describe, expect, it } from "vitest";
import { PlanSchema } from "@qajitsu/core";
import { createMasker } from "./masking.js";
import { createCaseRuntime } from "./runtime.js";
import type { UiDriver } from "./ui.js";

const plan = PlanSchema.parse({
  schema: 1,
  ticket: "SHOP-1",
  version: 1,
  summary: "sign in on the phone",
  cases: [
    {
      id: "TC-01",
      title: "sign in on the phone",
      type: "mobile",
      priority: "high",
      source: [{ kind: "ac", id: "AC1" }],
      data: { user: "user:standard" },
      steps: [{ id: "S1", action: "sign in", expect: { description: "d" } }],
      evidence: ["screenshot"],
    },
  ],
  open_questions: [],
  out_of_scope: [],
});

/** A phone: its screenshots ignore masks, so the typed username is in the picture. */
const phone = (withBounds = true) => {
  let field = "";
  const driver = {
    goto: () => Promise.resolve(),
    url: () => "app://shop",
    fill: (_sel: string, value: string) => {
      field = value;
      return Promise.resolve();
    },
    screenshot: () => Promise.resolve(new TextEncoder().encode(`screen:${field}`)),
    ...(withBounds ? { bounds: () => Promise.resolve({ x: 10, y: 20, width: 100, height: 30 }) } : {}),
    registerSecret: () => undefined,
  } as unknown as UiDriver;
  return driver;
};

const runtime = (
  driver: UiDriver,
  paint?: (png: Uint8Array, boxes: readonly unknown[]) => Promise<Uint8Array>,
) =>
  createCaseRuntime({
    plan,
    caseId: "TC-01",
    attempt: 1,
    baseUrl: "app://shop",
    transport: () => Promise.resolve({ status: 200, headers: {}, text: "{}" }),
    masker: createMasker(),
    allowedOrigins: [],
    accounts: {},
    now: () => 0,
    ui: () => Promise.resolve(driver),
    credential: () => "user-7781",
    ...(paint ? { paintMasks: paint } : {}),
  });

describe("secret fields on a device screenshot (REQ-EXEC-67/AC4, INV-8)", () => {
  it("REQ-EXEC-67/AC4: a driver that cannot mask gets the secret field painted over before the screenshot is evidence", async () => {
    const boxes: unknown[] = [];
    const rt = runtime(phone(), (png, b) => {
      boxes.push(...b);
      return Promise.resolve(new TextEncoder().encode(`painted:${String(b.length)}`));
    });
    rt.beginStep("S1");
    await rt.context.ui.fillSecret("id:username", "user:standard", "username");
    await rt.endStep("S1");
    const record = await rt.finish();
    const shots = record.evidence.filter((e) => e.kind === "screenshot");
    expect(shots.length).toBeGreaterThan(0);
    for (const s of shots) expect(new TextDecoder().decode(s.content as Uint8Array)).toBe("painted:1");
    expect(boxes[0]).toMatchObject({ x: 10, y: 20, width: 100, height: 30 });
  });

  it("REQ-EXEC-67/AC4 + INV-8: without a painter, or a field whose box cannot be read, no screenshot is kept", async () => {
    for (const rt of [runtime(phone()), runtime(phone(false), (png) => Promise.resolve(png))]) {
      rt.beginStep("S1");
      await rt.context.ui.fillSecret("id:username", "user:standard", "username");
      await rt.endStep("S1");
      const record = await rt.finish();
      for (const e of record.evidence)
        expect(typeof e.content === "string" ? e.content : new TextDecoder().decode(e.content)).not.toContain(
          "user-7781",
        );
      expect(record.evidence.filter((e) => e.kind === "screenshot")).toEqual([]);
    }
  });

  it("REQ-EXEC-67/AC4 + INV-8: a field on the screen whose box cannot be read means no screenshot; one not on the screen is skipped", async () => {
    const shot = async (visible: boolean) => {
      const driver = {
        ...phone(),
        bounds: () => Promise.resolve(undefined),
        property: () => Promise.resolve(visible),
      } as unknown as UiDriver;
      const rt = runtime(driver, (png) =>
        Promise.resolve(new TextEncoder().encode(`painted:${String(png.length)}`)),
      );
      rt.beginStep("S1");
      await rt.context.ui.fillSecret("id:username", "user:standard", "username");
      await rt.endStep("S1");
      return (await rt.finish()).evidence.filter((e) => e.kind === "screenshot");
    };
    expect(await shot(true)).toEqual([]);
    expect((await shot(false)).length).toBeGreaterThan(0);
  });
});
