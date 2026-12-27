// Adversarial suite: someone tries to make a known failure look fixed by changing what is retested.
// Scenario catalogue: .claude/skills/adversarial-test/scenarios.md
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../support/cli-pipeline.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const failedRun = async () => {
  // The retest runs an hour later under its own run id.
  let later = false;
  const p = await createDemoPipeline({
    flag: "BUG_CART_TOTAL_ROUNDING",
    ports: {
      random: () => (later ? 0.5 : 0),
      now: () => new Date(later ? "2026-10-03T11:46:00Z" : "2026-10-03T10:46:00Z"),
    },
  });
  cleanups.push(p.cleanup);
  expect((await p.executed()).exitCode).toBe(1);
  later = true;
  return p;
};

describe("a retest cannot launder a failure (REQ-VER-25/AC2, invariants 1, 3, 4)", () => {
  it("REQ-VER-25/AC2: a spec changed after it failed is never run as the one that failed: BLOCKED, not verified", async () => {
    const p = await failedRun();
    const spec = join(p.runDir, "specs", "TC-01.spec.ts");
    await writeFile(spec, `// harmless edit\n${await readFile(spec, "utf8")}`);
    const r = await p.run(["retest"]);
    expect(r.exitCode).toBe(2);
    expect(r.out).not.toMatch(/\d+ FIXED/);
    // Either the changed spec blocks the case, or a gate already refuses the whole run.
    expect(r.out).toMatch(/NOT VERIFIED|cannot be trusted/);
  }, 240_000);

  it("REQ-VER-25/AC2: expected values changed in the approved plan stop the retest", async () => {
    const p = await failedRun();
    const plan = join(p.runDir, "plan", "plan.approved.yaml");
    const text = await readFile(plan, "utf8");
    expect(text).toContain("1.01");
    await writeFile(plan, text.replaceAll("1.01", "1.02"));
    const r = await p.run(["retest"]);
    expect(r.exitCode).toBe(2);
    expect(r.out).toContain("0 known failure(s) retested: none; 1 ticket(s) could not be retested");
  }, 240_000);

  it("REQ-VER-25/AC2: a failure rewritten as passed in run.json is still retested, and still fails", async () => {
    const p = await failedRun();
    const file = join(p.runDir, "run.json");
    const record = JSON.parse(await readFile(file, "utf8")) as { data: { results: Record<string, string> } };
    record.data.results["TC-01"] = "PASSED";
    await writeFile(file, JSON.stringify(record));
    const r = await p.run(["retest"]);
    expect(r.exitCode).not.toBe(0);
    expect(r.out).not.toContain("nothing to retest");
  }, 240_000);
});
