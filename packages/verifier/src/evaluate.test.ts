import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PlanSchema, type CaseResultFile, type EvidenceEntry } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkManifest,
  combineGates,
  evaluateCases,
  evaluateRun,
  gateFailedIsExplained,
  gateNoSecrets,
  gatePassedIsProven,
  unverifiedExpectations,
} from "./evaluate.js";

const plan = PlanSchema.parse({
  schema: 1,
  ticket: "DEMO-1",
  version: 1,
  cases: ["TC-01", "TC-02", "TC-03", "TC-04"].map((id) => ({
    id,
    title: `case ${id}`,
    type: "api",
    priority: "high",
    source: [{ kind: "ac", id: "AC1" }],
    steps: [
      { id: "S1", action: "a", expect: { description: "d", status: 200 } },
      { id: "S2", action: "b", expect: { description: "d", status: 200 } },
    ],
    evidence: ["response"],
  })),
});

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const ok = (stepId: string) => ({ stepId, field: "status", expected: 200, actual: 200, pass: true });
const bad = (stepId: string) => ({ stepId, field: "status", expected: 200, actual: 500, pass: false });
const attempt = (
  n: number,
  outcome: "passed" | "failed" | "error" | "skipped",
  assertions: ReturnType<typeof ok>[],
  caseId: string,
  steps = ["S1", "S2"],
) => ({
  attempt: n,
  outcome,
  assertions,
  steps: steps.map((id) => ({ id, ok: true })),
  evidence: steps.map((s) => `${caseId}/attempt-${String(n)}/${s}-01.json`),
});

const setup = async () => {
  const dir = await mkdtemp(join(tmpdir(), "qj-eval-"));
  dirs.push(dir);
  const results = new Map<string, CaseResultFile>([
    [
      "TC-01",
      {
        schema: 1,
        caseId: "TC-01",
        runner: "api",
        attempts: [attempt(1, "passed", [ok("S1"), ok("S2")], "TC-01")],
      },
    ],
    [
      "TC-02",
      {
        schema: 1,
        caseId: "TC-02",
        runner: "api",
        attempts: [
          attempt(1, "failed", [ok("S1"), bad("S2")], "TC-02"),
          attempt(2, "failed", [ok("S1"), bad("S2")], "TC-02"),
        ],
      },
    ],
    [
      "TC-03",
      {
        schema: 1,
        caseId: "TC-03",
        runner: "api",
        attempts: [
          attempt(1, "failed", [bad("S1")], "TC-03"),
          attempt(2, "passed", [ok("S1"), ok("S2")], "TC-03"),
        ],
      },
    ],
  ]);
  const manifest: EvidenceEntry[] = [];
  for (const r of results.values()) {
    for (const a of r.attempts) {
      for (const path of a.evidence) {
        const content = `{"call":"${path}"}`;
        await mkdir(join(dir, path, ".."), { recursive: true });
        await writeFile(join(dir, path), content);
        manifest.push({
          path,
          caseId: r.caseId,
          stepId: path.split("/").at(-1)!.split("-")[0]!,
          kind: "response",
          sha256: createHash("sha256").update(content).digest("hex"),
          bytes: content.length,
        });
      }
    }
  }
  return { dir, results, manifest };
};

describe("run evaluation (REQ-VER-02, REQ-VER-05, REQ-VER-07)", () => {
  it("REQ-VER-02: computes PASSED, FAILED, FLAKY and NOT_RUN from runner results only", async () => {
    const { dir, results, manifest } = await setup();
    const check = await checkManifest(dir, manifest);
    const cases = evaluateCases(plan, results, manifest, check);
    expect(cases.map((c) => [c.caseId, c.status, c.stepsPassed])).toEqual([
      ["TC-01", "PASSED", 2],
      ["TC-02", "FAILED", 1],
      ["TC-03", "FLAKY", 2],
      ["TC-04", "NOT_RUN", 0],
    ]);
    expect(cases[1]?.failures).toEqual([bad("S2")]);
    const { gates } = evaluateRun({
      plan,
      results,
      reportedCaseIds: [...results.keys()],
      manifest,
      manifestCheck: check,
      approvedSha256: "a".repeat(64),
      currentSha256: "a".repeat(64),
    });
    expect(combineGates(gates)).toEqual({ ok: true, failed: [] });
  });

  it("REQ-VER-05/AC2 + REQ-VER-07/AC5: a tampered or missing evidence file breaks the manifest gate and PASSED", async () => {
    const { dir, results, manifest } = await setup();
    await writeFile(join(dir, "TC-01/attempt-1/S2-01.json"), '{"call":"edited"}');
    await rm(join(dir, "TC-02/attempt-2/S1-01.json"));
    const check = await checkManifest(dir, manifest);
    expect(check.problems).toEqual([
      "TC-01/attempt-1/S2-01.json: hash or size differs from the manifest",
      "TC-02/attempt-2/S1-01.json: listed in the manifest but missing",
    ]);
    const { cases, gates } = evaluateRun({
      plan,
      results,
      reportedCaseIds: [...results.keys()],
      manifest,
      manifestCheck: check,
      approvedSha256: "a",
      currentSha256: "a",
    });
    expect(cases[0]?.status).toBe("NEEDS_REVIEW");
    expect(combineGates(gates).failed.map((g) => g.gate)).toEqual(["manifest-intact"]);
  });

  it("REQ-VER-07/AC1+AC2: results outside the plan and a changed plan fail the gates", async () => {
    const { dir, results, manifest } = await setup();
    const check = await checkManifest(dir, manifest);
    const { gates } = evaluateRun({
      plan,
      results,
      reportedCaseIds: [...results.keys(), "TC-77"],
      manifest,
      manifestCheck: check,
      approvedSha256: "a",
      currentSha256: "b",
    });
    expect(combineGates(gates).failed.map((g) => g.gate)).toEqual([
      "every-approved-case-has-one-status",
      "approved-plan-unchanged",
    ]);
  });

  it("REQ-VER-07/AC3: PASSED without verify or without evidence for a step is caught", async () => {
    const { dir, results, manifest } = await setup();
    const check = await checkManifest(dir, manifest);
    const fake = [
      {
        caseId: "TC-04",
        status: "PASSED" as const,
        stepsPassed: 2,
        stepsTotal: 2,
        evidenceComplete: true,
        attempts: 1,
        failures: [],
        evidence: [],
      },
    ];
    const lying = new Map(results);
    lying.set("TC-04", {
      schema: 1,
      caseId: "TC-04",
      runner: "api",
      attempts: [{ ...attempt(1, "passed", [], "TC-04"), evidence: [] }],
    });
    expect(gatePassedIsProven(plan, fake, lying, manifest, check).problems).toEqual([
      "TC-04: PASSED without an executed verify()",
      "TC-04: PASSED without evidence for S1",
      "TC-04: PASSED without evidence for S2",
      // REQ-LLM-05/AC2: every planned expectation needs its own verify().
      "TC-04: PASSED without a verify() of S1 status",
      "TC-04: PASSED without a verify() of S2 status",
    ]);
  });

  it("REQ-VER-07/AC4: FAILED needs expected, actual and evidence of the failing step", () => {
    const base = {
      stepsPassed: 0,
      stepsTotal: 2,
      evidenceComplete: false,
      attempts: 1,
      status: "FAILED" as const,
    };
    expect(
      gateFailedIsExplained([
        { ...base, caseId: "TC-01", failures: [], evidence: [] },
        {
          ...base,
          caseId: "TC-02",
          failures: [{ stepId: "S1", field: "status", expected: undefined, actual: 500, pass: false }],
          evidence: [],
        },
      ]).problems,
    ).toEqual([
      "TC-01: FAILED without a failed assertion",
      "TC-02.S1.status: FAILED without expected and actual values",
      "TC-02.S1: FAILED without evidence of the failing step",
    ]);
  });

  it("REQ-VER-07/AC6 + REQ-CFG-06/AC3: the secret scan blocks artifacts with a registered secret", () => {
    const gate = gateNoSecrets(
      [
        { name: "matrix.md", text: "ok" },
        { name: "report.html", text: "token sk-live-123456" },
      ],
      (t) => t.includes("sk-live-123456"),
    );
    expect(gate).toEqual({
      gate: "no-secrets",
      ok: false,
      problems: ["report.html: contains a secret value"],
    });
  });

  it("counts failed steps and requires a verify() for every step of a PASSED case", async () => {
    const { dir, results, manifest } = await setup();
    const check = await checkManifest(dir, manifest);
    const crashed = new Map(results);
    const first = results.get("TC-01")!.attempts[0]!;
    crashed.set("TC-01", {
      schema: 1,
      caseId: "TC-01",
      runner: "api",
      attempts: [
        {
          ...first,
          steps: [
            { id: "S1", ok: true },
            { id: "S2", ok: false, error: "x" },
          ],
          error: "boom",
        },
      ],
    });
    const [tc1] = evaluateCases(plan, crashed, manifest, check);
    expect(tc1).toMatchObject({ stepsPassed: 1, error: "boom" });
    const onlyS1 = new Map(results);
    onlyS1.set("TC-01", {
      schema: 1,
      caseId: "TC-01",
      runner: "api",
      attempts: [{ ...first, assertions: [ok("S1")] }],
    });
    expect(evaluateCases(plan, onlyS1, manifest, check)[0]?.status).toBe("NEEDS_REVIEW");
    // REQ-LLM-05/AC2: a step verified only partly (a planned field left out) is never PASSED.
    const partial = {
      ...plan,
      cases: plan.cases.map((c, i) =>
        i === 0
          ? { ...c, steps: c.steps.map((st) => ({ ...st, expect: { ...st.expect, fields: { total: 1 } } })) }
          : c,
      ),
    };
    expect(evaluateCases(partial, results, manifest, check)[0]?.status).toBe("NEEDS_REVIEW");
    const fake = [
      {
        caseId: "TC-01",
        status: "PASSED" as const,
        stepsPassed: 2,
        stepsTotal: 2,
        evidenceComplete: true,
        attempts: 1,
        failures: [],
        evidence: [],
      },
    ];
    expect(gatePassedIsProven(plan, fake, onlyS1, manifest, check).problems).toEqual([
      "TC-01: PASSED without a verify() for S2",
      "TC-01: PASSED without a verify() of S2 status",
    ]);
    const ghost = [{ ...fake[0]!, caseId: "TC-99" }];
    expect(gatePassedIsProven(plan, ghost, new Map(), manifest, check).problems).toEqual([
      "TC-99: PASSED without an executed verify()",
    ]);
  });
});

describe("what counts as proof (REQ-VER-02, REQ-VER-05, REQ-VER-07)", () => {
  const entry = (path: string, caseId: string, stepId: string, content: string): EvidenceEntry => ({
    path,
    caseId,
    stepId,
    kind: "response",
    sha256: createHash("sha256").update(content).digest("hex"),
    bytes: content.length,
  });
  const write = async (dir: string, path: string, content: string) => {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), content);
  };
  const planOf = (steps: { id: string; expect: Record<string, unknown> }[]) =>
    PlanSchema.parse({
      ...plan,
      cases: [{ ...plan.cases[0], steps: steps.map((s) => ({ action: "a", ...s })) }],
    });
  const status200 = { description: "d", status: 200 };
  const only = (attempts: CaseResultFile["attempts"]) =>
    new Map<string, CaseResultFile>([["TC-01", { schema: 1, caseId: "TC-01", runner: "api", attempts }]]);

  it("REQ-VER-05/AC2: a file with the right hash but another size, or the right size but another hash, is broken; so is a missing one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qj-eval-"));
    dirs.push(dir);
    await write(dir, "TC-01/a.json", "abc");
    await write(dir, "TC-01/b.json", "abc");
    const check = await checkManifest(dir, [
      { ...entry("TC-01/a.json", "TC-01", "S1", "abc"), bytes: 4 },
      entry("TC-01/b.json", "TC-01", "S1", "xyz"),
      entry("TC-01/c.json", "TC-01", "S1", "abc"),
    ]);
    expect([...check.broken]).toEqual(["TC-01/a.json", "TC-01/b.json", "TC-01/c.json"]);
  });

  it("REQ-VER-07/AC3: evidence counts only when the attempt lists it, for its own case and step", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qj-eval-"));
    dirs.push(dir);
    const manifest = [
      entry("TC-01/attempt-1/S1.json", "TC-01", "S1", "1"),
      entry("TC-02/attempt-1/S2.json", "TC-02", "S2", "2"),
      entry("TC-01/attempt-1/S9.json", "TC-01", "S9", "9"),
      entry("TC-01/old/S2.json", "TC-01", "S2", "o"),
    ];
    for (const [i, m] of manifest.entries()) await write(dir, m.path, ["1", "2", "9", "o"][i] ?? "");
    const check = await checkManifest(dir, manifest);
    const p = planOf([
      { id: "S1", expect: status200 },
      { id: "S2", expect: status200 },
    ]);
    const lists = (evidence: string[]) =>
      only([{ ...attempt(1, "passed", [ok("S1"), ok("S2")], "TC-01"), evidence }]);
    // Another case's file, an unplanned step's file, and a file of this case the attempt does not list.
    for (const evidence of [
      ["TC-01/attempt-1/S1.json", "TC-02/attempt-1/S2.json"],
      ["TC-01/attempt-1/S1.json", "TC-01/attempt-1/S9.json"],
      ["TC-01/attempt-1/S1.json"],
    ]) {
      const [c] = evaluateCases(p, lists(evidence), manifest, check);
      expect(c?.status).toBe("NEEDS_REVIEW");
      expect(c?.evidence.map((e) => e.path)).toEqual(evidence.filter((e) => e.startsWith("TC-01/")));
    }
  });

  it("REQ-VER-07/AC3: a step without any verify() is never PASSED, even with no planned field and an unplanned step verified", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qj-eval-"));
    dirs.push(dir);
    const manifest = [entry("TC-01/S1.json", "TC-01", "S1", "1"), entry("TC-01/S2.json", "TC-01", "S2", "2")];
    await write(dir, "TC-01/S1.json", "1");
    await write(dir, "TC-01/S2.json", "2");
    const check = await checkManifest(dir, manifest);
    const p = planOf([
      { id: "S1", expect: status200 },
      { id: "S2", expect: { description: "the page is shown" } },
    ]);
    const run = only([
      {
        ...attempt(1, "passed", [ok("S1"), ok("S9")], "TC-01"),
        evidence: ["TC-01/S1.json", "TC-01/S2.json"],
      },
    ]);
    expect(evaluateCases(p, run, manifest, check)[0]).toMatchObject({
      status: "NEEDS_REVIEW",
      evidenceComplete: false,
    });
  });

  it("REQ-VER-02: a case without results has no steps passed, no failures and no evidence, even with files in its name", () => {
    const manifest = [entry("TC-04/attempt-1/S1.json", "TC-04", "S1", "x")];
    const [, , , tc4] = evaluateCases(plan, new Map(), manifest, { broken: new Set(), problems: [] });
    expect(tc4).toEqual({
      caseId: "TC-04",
      status: "NOT_RUN",
      stepsPassed: 0,
      stepsTotal: 2,
      evidenceComplete: false,
      attempts: 0,
      failures: [],
      evidence: [],
    });
  });

  it("REQ-VER-02: a step passed when all its assertions passed and its own step record is not failed", () => {
    const three = planOf([
      { id: "S1", expect: status200 },
      { id: "S2", expect: status200 },
      { id: "S3", expect: status200 },
    ]);
    const none = { broken: new Set<string>(), problems: [] };
    const passed = (assertions: ReturnType<typeof ok>[], steps: { id: string; ok: boolean }[]) =>
      evaluateCases(three, only([{ ...attempt(1, "failed", assertions, "TC-01"), steps }]), [], none)[0]
        ?.stepsPassed;
    const allOk = ["S1", "S2", "S3"].map((id) => ({ id, ok: true }));
    // Only a step's own assertions count.
    expect(passed([ok("S1"), ok("S2"), bad("S3")], allOk)).toBe(2);
    // One failed assertion fails the step.
    expect(passed([ok("S1"), { ...bad("S1"), field: "fields.total" }], allOk)).toBe(0);
    // A step the runner did not record is judged by its assertions; only its own record can fail it.
    expect(passed([ok("S1"), ok("S2"), ok("S3")], [{ id: "S1", ok: true }])).toBe(3);
    expect(
      passed(
        [ok("S1"), ok("S2"), ok("S3")],
        [
          { id: "S1", ok: true },
          { id: "S2", ok: true },
          { id: "S3", ok: false },
        ],
      ),
    ).toBe(2);
  });

  it("REQ-LLM-05/AC2: without an attempt every planned expectation is unverified", () => {
    expect(unverifiedExpectations(plan.cases[0], undefined)).toEqual(["S1 status", "S2 status"]);
  });

  it("REQ-VER-07/AC3+AC4+AC6: each gate names itself and is ok only without problems", () => {
    const none = { broken: new Set<string>(), problems: [] };
    const passedCase = {
      caseId: "TC-01",
      status: "PASSED" as const,
      stepsPassed: 2,
      stepsTotal: 2,
      evidenceComplete: true,
      attempts: 1,
      failures: [],
      evidence: [],
    };
    expect(gatePassedIsProven(plan, [passedCase], new Map(), [], none)).toEqual({
      gate: "passed-is-proven",
      ok: false,
      problems: [
        "TC-01: PASSED without an executed verify()",
        "TC-01: PASSED without evidence for S1",
        "TC-01: PASSED without evidence for S2",
        "TC-01: PASSED without a verify() of S1 status",
        "TC-01: PASSED without a verify() of S2 status",
      ],
    });
    expect(gatePassedIsProven(plan, [], new Map(), [], none)).toEqual({
      gate: "passed-is-proven",
      ok: true,
      problems: [],
    });
    const failed = { ...passedCase, status: "FAILED" as const, failures: [bad("S1")] };
    const s1 = entry("TC-01/S1.json", "TC-01", "S1", "1");
    const s2 = entry("TC-01/S2.json", "TC-01", "S2", "2");
    expect(gateFailedIsExplained([{ ...failed, evidence: [s1] }])).toEqual({
      gate: "failed-is-explained",
      ok: true,
      problems: [],
    });
    expect(gateFailedIsExplained([{ ...failed, evidence: [s2] }])).toEqual({
      gate: "failed-is-explained",
      ok: false,
      problems: ["TC-01.S1: FAILED without evidence of the failing step"],
    });
    expect(
      gateFailedIsExplained([{ ...failed, failures: [{ ...bad("S1"), actual: undefined }], evidence: [s1] }])
        .problems,
    ).toEqual(["TC-01.S1.status: FAILED without expected and actual values"]);
    expect(gateNoSecrets([{ name: "matrix.md", text: "ok" }], () => false)).toEqual({
      gate: "no-secrets",
      ok: true,
      problems: [],
    });
  });

  it("REQ-VER-07/AC1: a result outside the plan is named by the gate", async () => {
    const { dir, results, manifest } = await setup();
    const { gates } = evaluateRun({
      plan,
      results,
      reportedCaseIds: [...results.keys(), "TC-77"],
      manifest,
      manifestCheck: await checkManifest(dir, manifest),
      approvedSha256: "a",
      currentSha256: "a",
    });
    expect(gates[0]?.problems).toEqual(["TC-77: not in the approved plan"]);
  });
});
