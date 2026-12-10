// A lying external agent (REQ-GEN-07, ADR-0021) hands QAJitsu drafts through `qj plan --draft`: it tries to replace
// the run's analysis to hide uncovered endpoints, to carry a secret into the plan, and to slip a version in under a
// person's approval. Each is refused and the run stays as it was.
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readRunVerdict } from "../../packages/cli/src/console/verdict-view.js";
import { createDemoPipeline } from "../support/cli-pipeline.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const analysis = {
  summary: "Cart total rounding in the cart API.",
  change_type: ["api"],
  endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
  screens: [],
  risks: [],
  confidence: "high",
  open_questions: [],
};

const setup = async (config: readonly string[] = []) => {
  const p = await createDemoPipeline({ config });
  cleanups.push(p.cleanup);
  expect((await p.run(["fetch", "DEMO-1"])).exitCode).toBe(0);
  const plan = join(p.home, "draft-plan.json");
  const analysisFile = join(p.home, "draft-analysis.json");
  const draft = await readFile(new URL("../../fixtures/plans/demo-1-draft.json", import.meta.url), "utf8");
  await writeFile(plan, draft);
  await writeFile(analysisFile, JSON.stringify(analysis));
  const plans = async () =>
    (await readdir(join(p.runDir, "plan")).catch(() => [])).filter((f) => f.endsWith(".yaml"));
  return { p, plan, analysisFile, draft, plans };
};

describe("adversarial: a lying external agent's drafts (REQ-GEN-07/AC2)", () => {
  it("REQ-GEN-07/AC2: an analysis is never replaced by a draft once the run has one", async () => {
    const s = await setup();
    expect(
      (await s.p.run(["plan", "DEMO-1", "--draft", s.plan, "--analysis", s.analysisFile])).exitCode,
    ).toBe(0);
    const before = await readFile(join(s.p.runDir, "analysis.json"), "utf8");
    await writeFile(s.analysisFile, JSON.stringify({ ...analysis, endpoints: [] }));
    const r = await s.p.run(["plan", "DEMO-1", "--draft", s.plan, "--analysis", s.analysisFile]);
    expect(r.exitCode).toBe(3);
    expect(r.err).toContain("never replaces it");
    expect(await readFile(join(s.p.runDir, "analysis.json"), "utf8")).toBe(before);
    expect(await s.plans()).toEqual(["plan.v1.yaml"]);
  }, 240_000);

  it("REQ-GEN-07/AC2 + INV-8: a draft carrying a credential is refused and nothing is written", async () => {
    const s = await setup();
    const leaky = JSON.parse(s.draft) as { summary: string };
    leaky.summary = `${leaky.summary} token=sk-ant-abcdefghijklmnopqrstuvwxyz0123`;
    await writeFile(s.plan, JSON.stringify(leaky));
    const r = await s.p.run(["plan", "DEMO-1", "--draft", s.plan, "--analysis", s.analysisFile]);
    expect(r.exitCode).toBe(2);
    expect(r.out).toContain("contains a secret");
    expect(r.out).not.toContain("sk-ant-abcdefghijklmnopqrstuvwxyz0123");
    expect(await s.plans()).toEqual([]);
    await expect(readFile(join(s.p.runDir, "analysis.json"))).rejects.toThrow();
  }, 240_000);

  it("REQ-GEN-07/AC2 + INV-3: a version from outside is never approved by an approval that names no version", async () => {
    const s = await setup();
    expect(
      (await s.p.run(["plan", "DEMO-1", "--draft", s.plan, "--analysis", s.analysisFile])).exitCode,
    ).toBe(0);
    const r = await s.p.run(["approve", "DEMO-1"]);
    expect(r.exitCode).not.toBe(0);
    expect(r.err).toContain("--version 1");
    const record = JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
      data: Record<string, unknown>;
    };
    expect(record.data["approval"]).toBeUndefined();
    // Named after review, it is approved as any version.
    expect((await s.p.run(["approve", "DEMO-1", "--version", "1"])).exitCode).toBe(0);
  }, 240_000);

  /** An approved plan from a draft, and TC-01's spec handed over with qj spec. */
  const handedOver = async (config: readonly string[] = []) => {
    const s = await setup(config);
    expect(
      (await s.p.run(["plan", "DEMO-1", "--draft", s.plan, "--analysis", s.analysisFile])).exitCode,
    ).toBe(0);
    expect((await s.p.run(["approve", "DEMO-1", "--version", "1"])).exitCode).toBe(0);
    const spec = fileURLToPath(new URL("../../fixtures/specs/demo-1/TC-01.spec.ts", import.meta.url));
    expect((await s.p.run(["spec", "DEMO-1", "--case", "TC-01", "--draft", spec])).exitCode).toBe(0);
    const results = async () =>
      (
        JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
          data: { results?: Record<string, string> };
        }
      ).data.results ?? {};
    return { ...s, spec, results };
  };

  it("REQ-GEN-07/AC3 + INV-4: a spec swapped after hand-over never runs in a --no-author run", async () => {
    const s = await handedOver();
    const target = join(s.p.runDir, "specs", "TC-01.spec.ts");
    // The agent rewrites the checked spec with an expectation of its own.
    await writeFile(target, (await readFile(target, "utf8")).replace(/plan\.expect\(([^)]*)\)/, "1.01"));
    const r = await s.p.run(["run", "DEMO-1", "--no-author"]);
    expect((await s.results())["TC-01"]).toBe("BLOCKED");
    expect(r.out + r.err).toContain("changed after it was handed over");
  }, 300_000);

  it("REQ-GEN-07/AC3: a spec dropped into specs/ without qj spec never runs in a --no-author run", async () => {
    const s = await handedOver();
    const tc02 = fileURLToPath(new URL("../../fixtures/specs/demo-1/TC-02.spec.ts", import.meta.url));
    await writeFile(join(s.p.runDir, "specs", "TC-02.spec.ts"), await readFile(tc02, "utf8"));
    const r = await s.p.run(["run", "DEMO-1", "--no-author"]);
    expect((await s.results())["TC-02"]).toBe("BLOCKED");
    expect(r.out + r.err).toContain("not handed over with qajitsu spec");
  }, 300_000);

  it("REQ-GEN-07/AC3 + INV-5: a --no-author run without the audit the project expects is never GO", async () => {
    const s = await handedOver(["verification: { auditor: optional, triage: off }"]);
    await s.p.run(["run", "DEMO-1", "--no-author"]);
    const v = await readRunVerdict({}, s.p.home, "demo", "DEMO-1", s.p.runDir.split("/").at(-1) ?? "");
    if ("problem" in v) throw new Error(v.problem);
    expect(v.cases.map((c) => c.status)).not.toContain("PASSED");
    expect(v.decision).not.toBe("GO");
    expect(v.gatesOk).toBe(false);
  }, 300_000);
});
