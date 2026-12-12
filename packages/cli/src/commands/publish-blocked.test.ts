import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../../fixtures/${name}`, import.meta.url));

describe("publishing a run in which no case ran (found by the console self-test, SELF-6 lab)", () => {
  it("REQ-PUB-02/AC1: a run whose every case is BLOCKED publishes its statuses; no evidence means no manifest in the zip", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.run(["fetch", "DEMO-1"]);
    const analysis = join(p.home, "analysis.json");
    await writeFile(
      analysis,
      JSON.stringify({
        summary: "Cart total rounding in the cart API.",
        change_type: ["api"],
        endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
        screens: [],
        risks: [],
        confidence: "high",
        open_questions: [],
      }),
    );
    await p.run(["plan", "DEMO-1", "--draft", fixture("plans/demo-1-draft.json"), "--analysis", analysis]);
    await p.run(["approve", "DEMO-1", "--version", "1"]);
    // No spec handed over and no model: every case is BLOCKED and no evidence is written.
    const ran = await p.run(["run", "DEMO-1", "--no-author"]);
    expect(ran.out).toContain("BLOCKED");
    expect(await readdir(join(p.runDir, "evidence")).catch(() => [])).not.toContain("manifest.json");
    const published = await p.run(["publish", "DEMO-1", "--auto-publish"]);
    expect(published.err).not.toContain("ENOENT");
    expect(published.exitCode).toBe(0);
    expect(published.out).toContain("Published DEMO-1 comment");
  }, 240_000);
});
