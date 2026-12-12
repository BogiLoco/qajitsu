import { describe, expect, it } from "vitest";
import { PlanSchema } from "@qajitsu/core";
import { createMasker } from "./masking.js";
import { createCaseRuntime } from "./runtime.js";
import type { UiDriver } from "./ui.js";

const plan = PlanSchema.parse({
  schema: 1,
  ticket: "SHOP-1",
  version: 1,
  summary: "sign in",
  cases: [
    {
      id: "TC-01",
      title: "sign in",
      type: "web",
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A page whose field shows what was typed; a screenshot records the field's text unless it is masked. */
const page = (shotMs: number) => {
  let field = "";
  const frames: string[] = [];
  const driver = {
    goto: () => Promise.resolve(),
    url: () => "http://127.0.0.1:3000/signin",
    fill: async (_sel: string, value: string) => {
      // Typing takes a while, key by key, as in a browser.
      for (const ch of value) {
        field += ch;
        await sleep(2);
      }
    },
    screenshot: async (_full: boolean, masks?: readonly string[]) => {
      const started = field;
      await sleep(shotMs);
      // What the picture holds: the field as it was while the shot was taken, unless the field is masked.
      const masked = (masks ?? []).includes("testid:pw");
      return new TextEncoder().encode(masked ? "[masked]" : `${started}|${field}`);
    },
    registerSecret: () => undefined,
    masksScreenshots: true,
  } as unknown as UiDriver;
  return { driver, frames };
};

const runtime = (driver: UiDriver, onFrame: (png: Uint8Array) => void) =>
  createCaseRuntime({
    plan,
    caseId: "TC-01",
    attempt: 1,
    baseUrl: "http://127.0.0.1:3000",
    transport: () => Promise.resolve({ status: 200, headers: {}, text: "{}" }),
    masker: createMasker(),
    allowedOrigins: ["http://127.0.0.1:3000"],
    accounts: {},
    now: () => 0,
    ui: () => Promise.resolve(driver),
    credential: () => "S3cret-pass!",
    onFrame,
    frameIntervalMs: 5,
  });

describe("live frames of the trusted runtime (REQ-WEB-05/AC6, INV-8)", () => {
  it("REQ-WEB-05/AC6: frames of the main page come while the case runs and stop when it ends", async () => {
    const { driver } = page(1);
    const frames: string[] = [];
    const rt = runtime(driver, (png) => frames.push(new TextDecoder().decode(png)));
    rt.beginStep("S1");
    await rt.context.ui.goto("/signin");
    await sleep(60);
    expect(frames.length).toBeGreaterThan(2);
    await rt.endStep("S1");
    await rt.finish();
    const after = frames.length;
    await sleep(40);
    expect(frames.length).toBe(after);
  });

  it("REQ-WEB-05/AC6 + INV-8: no frame ever shows a secret being typed: frames stop while it is typed, and its field is masked after", async () => {
    // A slow screenshot overlaps the typing: without the stop it would picture the half-typed password.
    const { driver } = page(15);
    const frames: string[] = [];
    const rt = runtime(driver, (png) => frames.push(new TextDecoder().decode(png)));
    rt.beginStep("S1");
    await rt.context.ui.goto("/signin");
    await sleep(8);
    await rt.context.ui.fillSecret("testid:pw", "user:standard", "password");
    await sleep(60);
    await rt.endStep("S1");
    await rt.finish();
    expect(frames.length).toBeGreaterThan(0);
    // Every frame is the empty field from before the typing, or the masked field after it: never part of the value.
    for (const f of frames) expect(f === "|" || f === "[masked]").toBe(true);
    expect(frames.at(-1)).toBe("[masked]");
  });

  it("REQ-WEB-05/AC6: a frame that fails is dropped and the case goes on", async () => {
    let calls = 0;
    const driver = {
      goto: () => Promise.resolve(),
      url: () => "http://127.0.0.1:3000/",
      screenshot: () => {
        calls += 1;
        return Promise.reject(new Error("page crashed"));
      },
    } as unknown as UiDriver;
    const frames: Uint8Array[] = [];
    const rt = runtime(driver, (png) => frames.push(png));
    rt.beginStep("S1");
    await rt.context.ui.goto("/");
    await sleep(30);
    await rt.finish();
    expect(calls).toBeGreaterThan(0);
    expect(frames).toEqual([]);
  });

  it("REQ-WEB-05/AC6 + INV-8: a driver that cannot mask gets no frame once a secret was typed", async () => {
    let field = "";
    const driver = {
      goto: () => Promise.resolve(),
      url: () => "http://127.0.0.1:3000/signin",
      fill: (_sel: string, value: string) => {
        field = value;
        return Promise.resolve();
      },
      // A device screenshot: the masks are ignored, the field's text is in the picture.
      screenshot: () => Promise.resolve(new TextEncoder().encode(`screen:${field}`)),
      registerSecret: () => undefined,
    } as unknown as UiDriver;
    const frames: string[] = [];
    const rt = runtime(driver, (png) => frames.push(new TextDecoder().decode(png)));
    rt.beginStep("S1");
    await rt.context.ui.goto("/signin");
    await sleep(30);
    const before = frames.length;
    expect(before).toBeGreaterThan(0);
    await rt.context.ui.fillSecret("testid:pw", "user:standard", "password");
    await sleep(40);
    await rt.finish();
    expect(frames.length).toBe(before);
    for (const f of frames) expect(f).toBe("screen:");
  });
});
