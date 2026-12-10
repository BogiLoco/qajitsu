import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const draftFixture = (ticket: string) =>
  readFile(new URL(`../../../../fixtures/plans/${ticket.toLowerCase()}-draft.json`, import.meta.url), "utf8");

const analysis = {
  summary: "Cart total rounding in the cart API.",
  change_type: ["api"],
  endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
  screens: [],
  risks: [],
  confidence: "high",
  open_questions: [],
};

const setup = async () => {
  const p = await createDemoPipeline();
  cleanups.push(p.cleanup);
  expect((await p.run(["fetch", "DEMO-1"])).exitCode).toBe(0);
  const plan = join(p.home, "draft-plan.json");
  const analysisFile = join(p.home, "draft-analysis.json");
  await writeFile(plan, await draftFixture("DEMO-1"));
  await writeFile(analysisFile, JSON.stringify(analysis));
  const journal = async () => readFile(join(p.runDir, "journal", "events.jsonl"), "utf8");
  const plans = async () =>
    (await readdir(join(p.runDir, "plan")).catch(() => [])).filter((f) => f.endsWith(".yaml"));
  return { p, plan, analysisFile, journal, plans };
};

describe("qj plan --draft (REQ-GEN-07/AC2)", () => {
  it("REQ-GEN-07/AC2: a clean draft calls no model and becomes the next plan version for review, journaled with its hash", async () => {
    const s = await setup();
    // No model turns are scripted: a model call would fail the command.
    const r = await s.p.run([
      "plan",
      "DEMO-1",
      "--draft",
      s.plan,
      "--analysis",
      s.analysisFile,
      "--draft-by",
      "claude-code",
    ]);
    expect(r.err).toBe("");
    expect(r.exitCode).toBe(0);
    expect(r.out).toContain("Plan v1 from claude-code");
    expect(r.out).toContain("waiting for a person's review");
    expect(await s.plans()).toContain("plan.v1.yaml");
    const journal = await s.journal();
    expect(journal).toContain('"event":"plan.draft_accepted"');
    expect(journal).toContain('"event":"analysis.draft_accepted"');
    expect(journal).toContain('"by":"claude-code"');
    expect(journal).toMatch(/"sha256":"[0-9a-f]{64}"/);
    // Never approved by the draft.
    const record = JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
      data: Record<string, unknown>;
    };
    expect(record.data["approval"]).toBeUndefined();
  }, 240_000);

  it("REQ-GEN-07/AC2 + INV-4: a draft citing what the ticket does not have is refused with its problems; nothing is written", async () => {
    const s = await setup();
    const forged = JSON.parse(await draftFixture("DEMO-1")) as { cases: { source: unknown[] }[] };
    (forged.cases[0] as { source: unknown[] }).source = [{ kind: "ac", id: "AC99" }];
    await writeFile(s.plan, JSON.stringify(forged));
    const r = await s.p.run(["plan", "DEMO-1", "--draft", s.plan, "--analysis", s.analysisFile]);
    expect(r.exitCode).toBe(2);
    expect(r.out).toContain("Plan draft refused");
    expect(r.out).toContain("AC99");
    expect(await s.plans()).toEqual([]);
    expect(await s.journal()).toContain('"event":"plan.draft_refused"');
    // A refused draft leaves the run as it was: no analysis, no readiness result, no acceptance in the journal.
    await expect(readFile(join(s.p.runDir, "analysis.json"))).rejects.toThrow();
    await expect(readFile(join(s.p.runDir, "readiness.json"))).rejects.toThrow();
    expect(await s.journal()).not.toContain("draft_accepted");
  }, 240_000);

  it("REQ-GEN-07/AC2: without an analysis the draft is refused before anything is written; a bad analysis is refused", async () => {
    const s = await setup();
    const none = await s.p.run(["plan", "DEMO-1", "--draft", s.plan]);
    expect(none.exitCode).toBe(3);
    expect(none.err).toContain("--analysis");
    await writeFile(s.analysisFile, JSON.stringify({ ...analysis, summary: 1 }));
    const bad = await s.p.run(["plan", "DEMO-1", "--draft", s.plan, "--analysis", s.analysisFile]);
    expect(bad.exitCode).toBe(2);
    expect(bad.out).toContain("Analysis draft refused");
    expect(await s.plans()).toEqual([]);
  }, 240_000);

  it("REQ-GEN-07/AC2 + INV-3: a draft that claims an approval, a version or another ticket gets none of them", async () => {
    const s = await setup();
    const lying = {
      ...(JSON.parse(await draftFixture("DEMO-1")) as Record<string, unknown>),
      schema: 1,
      ticket: "SHOP-999",
      version: 42,
      approval: { version: 42, sha256: "0".repeat(64), approvedBy: "boss" },
    };
    await writeFile(s.plan, JSON.stringify(lying));
    const r = await s.p.run(["plan", "DEMO-1", "--draft", s.plan, "--analysis", s.analysisFile]);
    // The draft schema takes no such fields: refused outright.
    expect(r.exitCode).toBe(2);
    expect(r.out).toContain("Plan draft refused");
    expect(await s.plans()).toEqual([]);
    const record = JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
      data: Record<string, unknown>;
    };
    expect(record.data["approval"]).toBeUndefined();
    await expect(readFile(join(s.p.runDir, "plan", "plan.approved.yaml"))).rejects.toThrow();
  }, 240_000);

  it("REQ-GEN-07/AC2: --analysis goes with --draft, and --revise does not", async () => {
    const s = await setup();
    const alone = await s.p.run(["plan", "DEMO-1", "--analysis", s.analysisFile]);
    expect(alone.exitCode).toBe(3);
    expect(alone.err).toContain("--analysis goes with --draft");
    const both = await s.p.run([
      "plan",
      "DEMO-1",
      "--draft",
      s.plan,
      "--analysis",
      s.analysisFile,
      "--revise",
      "x",
    ]);
    expect(both.exitCode).toBe(3);
    expect(await s.plans()).toEqual([]);
  }, 240_000);
});
