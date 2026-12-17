// A lying external planner (REQ-EXEC-22/AC11) uses the warning for elements of later screens: it hands in a mobile plan
// that expects a made-up element to be absent, which every app fulfils. Only an expectation that proves the element is
// there becomes a warning; an absence is refused, alone or hidden next to honest expectations.
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAppiumDeviceFactory, type AppiumClient } from "@qajitsu/adapter-runner-mobile";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../support/cli-pipeline.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const ANALYSIS = JSON.stringify({
  summary: "Back from checkout keeps the cart.",
  change_type: ["mobile"],
  screens: [{ name: "Checkout", source: [{ kind: "ac", id: "AC2" }] }],
  confidence: "high",
});

/** The app's first screen as Appium reads it: the cart, without anything of the checkout screen. */
const client = {
  getPageSource: () =>
    Promise.resolve(
      '<hierarchy><android.widget.TextView class="android.widget.TextView" text="Cart: 0 items" content-desc="cart-count" displayed="true"/><android.widget.Button class="android.widget.Button" text="Checkout" content-desc="open-checkout" displayed="true"/></hierarchy>',
    ),
  execute: () => Promise.resolve(),
  takeScreenshot: () => Promise.resolve(""),
  startRecordingScreen: () => Promise.resolve(),
  stopRecordingScreen: () => Promise.resolve(""),
  getLogs: () => Promise.resolve([]),
  deleteSession: () => Promise.resolve(),
} as unknown as AppiumClient;

type Elements = Record<string, Record<string, unknown>>;

const setup = async (extra: readonly string[] = []) => {
  const p = await createDemoPipeline({
    ticket: "DEMO-6",
    config: [
      ...extra,
      "code: { access: none }",
      "test_types: [mobile]",
      "mobile: { android: { app: { source: installed }, app_id: dev.qajitsu.demoshop } }",
    ],
    ports: {
      mobileDevice: () =>
        Promise.resolve({
          ok: true as const,
          factories: [
            createAppiumDeviceFactory({
              platform: "android",
              connect: () => Promise.resolve(client),
              capabilities: {},
            }),
          ],
          stop: () => Promise.resolve(),
        }),
    },
  });
  cleanups.push(p.cleanup);
  expect((await p.run(["fetch", "DEMO-6"])).exitCode).toBe(0);
  const draft = JSON.parse(
    await readFile(new URL("../../fixtures/plans/demo-6-draft.json", import.meta.url), "utf8"),
  ) as { cases: { steps: { expect: { elements: Elements } }[] }[] };
  const analysisFile = join(p.home, "analysis.json");
  await writeFile(analysisFile, ANALYSIS);
  const send = async (change: (checkout: Elements) => void) => {
    const copy = structuredClone(draft);
    change(copy.cases[0]?.steps[1]?.expect.elements ?? {});
    const file = join(p.home, "plan.json");
    await writeFile(file, JSON.stringify(copy));
    return p.run(["plan", "DEMO-6", "--draft", file, "--analysis", analysisFile]);
  };
  const plans = async () =>
    (await readdir(join(p.runDir, "plan")).catch(() => [])).filter((f) => f.endsWith(".yaml"));
  return { p, send, plans };
};

describe("adversarial: absences on screens nobody recorded (REQ-EXEC-22/AC11)", () => {
  it("REQ-EXEC-22/AC11 + INV-1: a made-up element expected to be absent is refused, also next to honest ones", async () => {
    const s = await setup();
    for (const state of [{ visible: false }, { in_viewport: false }, { visible: false, text: "Error" }]) {
      const r = await s.send((checkout) => {
        checkout["testid:eror-banner"] = state;
      });
      expect(r.exitCode).not.toBe(0);
      expect(r.out).toContain("Plan draft refused (1 problem(s))");
      expect(r.out).toContain("testid:eror-banner");
      expect(await s.plans()).toEqual([]);
    }
  }, 240_000);

  it("REQ-EXEC-22/AC11: an honest plan over two screens is accepted, and the person is told at the draft and at approval", async () => {
    const s = await setup();
    const r = await s.send(() => undefined);
    expect(r.err).toBe("");
    expect(r.exitCode).toBe(0);
    // The checkout title, and the cart count of S1 and S3, which the recorded screen shows as "Cart: 0 items".
    expect(r.out).toContain("not blocking (3)");
    expect(r.out).toMatch(/TC-01 S2 .*testid:checkout-title.*first screen/);
    expect(await s.plans()).toEqual(["plan.v1.yaml"]);
    const approved = await s.p.run(["approve", "DEMO-6", "--version", "1"]);
    expect(approved.exitCode).toBe(0);
    expect(approved.out).toMatch(/TC-01 S2 .*testid:checkout-title.*first screen/);
    expect(approved.out.indexOf("checkout-title")).toBeLessThan(approved.out.indexOf("Approved plan v1"));
    const run = JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
      data: { planFlags?: { flags: { kind: string }[] } };
    };
    expect(run.data.planFlags?.flags.map((f) => f.kind)).toContain("later-screen");
  }, 240_000);

  it("REQ-EXEC-22/AC11 + REQ-PLAN-10/AC2: a model-only approval flow cannot approve it: the plan goes to a person", async () => {
    const s = await setup(["approval: { flow: [model], model: mock/approver, jira: off }"]);
    expect((await s.send(() => undefined)).exitCode).toBe(0);
    const r = await s.p.run(["approve", "DEMO-6", "--version", "1"]);
    expect(r.exitCode).toBe(2);
    expect(r.out).toContain("handover — 1 expectation(s) need a person to confirm them");
    expect(r.out).toContain("--person");
    const approvalOf = async () =>
      (
        JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
          data: { approval?: { modelOnly?: boolean } };
        }
      ).data.approval;
    expect(await approvalOf()).toBeUndefined();
    expect((await s.p.run(["approve", "DEMO-6", "--version", "1", "--person"])).exitCode).toBe(0);
    expect((await approvalOf())?.modelOnly).not.toBe(true);
  }, 240_000);
});
