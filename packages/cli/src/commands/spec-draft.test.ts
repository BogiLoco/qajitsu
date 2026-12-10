import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { readRunVerdict } from "../console/verdict-view.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../../fixtures/${name}`, import.meta.url));
const ANALYSIS = JSON.stringify({
  summary: "Cart total rounding in the cart API.",
  change_type: ["api"],
  endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
  screens: [],
  risks: [],
  confidence: "high",
  open_questions: [],
});

/** DEMO-1 with an approved plan from a draft, and nothing written by a model. */
const approved = async (config: readonly string[] = []) => {
  const p = await createDemoPipeline({ config });
  cleanups.push(p.cleanup);
  expect((await p.run(["fetch", "DEMO-1"])).exitCode).toBe(0);
  const analysis = join(p.home, "analysis.json");
  await writeFile(analysis, ANALYSIS);
  expect(
    (await p.run(["plan", "DEMO-1", "--draft", fixture("plans/demo-1-draft.json"), "--analysis", analysis]))
      .exitCode,
  ).toBe(0);
  expect((await p.run(["approve", "DEMO-1", "--version", "1"])).exitCode).toBe(0);
  const journal = () => readFile(join(p.runDir, "journal", "events.jsonl"), "utf8");
  return { p, journal };
};

describe("specs from an external agent (REQ-GEN-07/AC3)", () => {
  it("REQ-GEN-07/AC3: a spec gets the author's checks, is written by code and runs with --no-author; a case without one is BLOCKED", async () => {
    // The project expects an audit (the default), which a run that calls no model cannot have.
    const s = await approved(["verification: { auditor: optional, triage: off }"]);
    const r = await s.p.run([
      "spec",
      "DEMO-1",
      "--case",
      "TC-01",
      "--draft",
      fixture("specs/demo-1/TC-01.spec.ts"),
      "--draft-by",
      "claude-code",
    ]);
    expect(r.err).toBe("");
    expect(r.exitCode).toBe(0);
    expect(await readFile(join(s.p.runDir, "specs", "TC-01.spec.ts"), "utf8")).toBe(
      await readFile(fixture("specs/demo-1/TC-01.spec.ts"), "utf8"),
    );
    expect(await s.journal()).toContain('"event":"spec.draft_checked"');
    // No model is scripted: the run would fail on any author, healer, auditor or triage call.
    const run = await s.p.run(["run", "DEMO-1", "--no-author"]);
    const record = JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
      data: { results?: Record<string, string>; noAuthor?: boolean };
    };
    expect(record.data.noAuthor).toBe(true);
    expect(record.data.results?.["TC-01"]).toBeDefined();
    // The project expects an audit, which a --no-author run never has: in the verdict what passed waits for a person.
    const v = await readRunVerdict({}, s.p.home, "demo", "DEMO-1", s.p.runDir.split("/").at(-1) ?? "");
    if ("problem" in v) throw new Error(v.problem);
    expect(v.cases.find((c) => c.caseId === "TC-01")?.status).not.toBe("PASSED");
    expect(v.decision).not.toBe("GO");
    expect(JSON.stringify(v.failedGates)).toContain("calls no auditor");
    // TC-02 was not handed over: BLOCKED with the reason, never PASSED.
    expect(record.data.results?.["TC-02"]).toBe("BLOCKED");
    expect(run.out + run.err).toContain("no spec was handed over");
  }, 300_000);

  it("REQ-GEN-07/AC3 + INV-4: a spec that changes an expectation or carries a secret is refused and nothing is written", async () => {
    const s = await approved();
    const original = await readFile(fixture("specs/demo-1/TC-01.spec.ts"), "utf8");
    const lying = join(s.p.home, "lying.spec.ts");
    // An expectation of its own instead of the plan's.
    await writeFile(lying, original.replace(/plan\.expect\(([^)]*)\)/, "1.01"));
    expect(original).not.toBe(await readFile(lying, "utf8"));
    const r = await s.p.run(["spec", "DEMO-1", "--case", "TC-01", "--draft", lying]);
    expect(r.exitCode).toBe(2);
    expect(r.out).toContain("refused");
    await writeFile(lying, `${original}\n// token=sk-ant-abcdefghijklmnopqrstuvwxyz0123\n`);
    const secret = await s.p.run(["spec", "DEMO-1", "--case", "TC-01", "--draft", lying]);
    expect(secret.exitCode).toBe(2);
    expect(secret.out).toContain("contains a secret");
    await expect(readFile(join(s.p.runDir, "specs", "TC-01.spec.ts"))).rejects.toThrow();
    expect(await s.journal()).not.toContain("spec.draft_checked");
  }, 300_000);

  it("REQ-GEN-07/AC3: only for a case of the approved plan, before the run", async () => {
    const s = await approved();
    const spec = fixture("specs/demo-1/TC-01.spec.ts");
    expect((await s.p.run(["spec", "DEMO-1", "--case", "TC-99", "--draft", spec])).exitCode).toBe(3);
    expect((await s.p.run(["spec", "DEMO-1", "--case", "TC-01", "--draft", spec])).exitCode).toBe(0);
    await s.p.run(["run", "DEMO-1", "--no-author"]);
    const after = await s.p.run(["spec", "DEMO-1", "--case", "TC-01", "--draft", spec]);
    expect(after.exitCode).toBe(3);
    expect(after.err).toContain("has run");
  }, 300_000);
});
