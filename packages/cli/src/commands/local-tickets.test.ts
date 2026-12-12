import { readFile, readdir, writeFile } from "node:fs/promises";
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

/** DEMO-1's requirement as a person writes it locally: Markdown, no ticket system. */
const LOCAL = `---
key: DEMO-77
summary: Cart total with discount codes
status: Ready for QA
labels: [cart, api]
---

## Description

As a shopper I want the cart total to include my discount code so that I see the final price before checkout.

## Acceptance criteria

- GET /cart returns total = sum of (unit price × quantity) for all lines, rounded once to 2 decimals.
- POST /cart/discount with a valid code reduces the total by the code's percentage.
- Applying a second code replaces the first; codes never stack.
- An unknown code returns 404 with error code DISCOUNT_NOT_FOUND and leaves the total unchanged.
`;

describe("local requirements without a ticket system (REQ-CTX-21)", () => {
  it("REQ-CTX-21/AC2: qj ticket new writes a requirement from a template and never overwrites one", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    const made = await p.run(["ticket", "new", "DEMO-77", "--title", "Cart total with discount codes"]);
    expect(made.exitCode).toBe(0);
    const file = join(p.project, "tickets", "DEMO-77.md");
    const text = await readFile(file, "utf8");
    expect(text).toContain("key: DEMO-77");
    expect(text).toContain("summary: Cart total with discount codes");
    expect(text).toContain("## Acceptance criteria");
    expect((await p.run(["ticket", "new", "DEMO-77", "--title", "again"])).exitCode).toBe(3);
    expect((await p.run(["ticket", "new", "DEMO-1", "--title", "exists as JSON"])).exitCode).toBe(3);
    expect(await readFile(file, "utf8")).toBe(text);
  }, 240_000);

  it("REQ-CTX-21/AC3: fetch, plan, approve, run and publish work on a Markdown requirement with no ticket system", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await writeFile(join(p.project, "tickets", "DEMO-77.md"), LOCAL);
    expect((await p.run(["fetch", "DEMO-77", "--ref", "shop=main"])).exitCode).toBe(0);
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
    // The plan cites the Markdown file's criteria as AC1..AC4.
    const planned = await p.run([
      "plan",
      "DEMO-77",
      "--draft",
      fixture("plans/demo-1-draft.json"),
      "--analysis",
      analysis,
    ]);
    expect(planned.exitCode).toBe(0);
    expect((await p.run(["approve", "DEMO-77", "--version", "1"])).exitCode).toBe(0);
    for (const id of ["TC-01", "TC-02"])
      expect(
        (await p.run(["spec", "DEMO-77", "--case", id, "--draft", fixture(`specs/demo-1/${id}.spec.ts`)]))
          .exitCode,
      ).toBe(0);
    const ran = await p.run(["run", "DEMO-77", "--no-author"]);
    expect(ran.out).toContain("PASSED");
    const published = await p.run(["publish", "DEMO-77", "--auto-publish"]);
    expect(published.exitCode).toBe(0);
    const runs = join(p.home, "runs", "DEMO-77");
    const runId = (JSON.parse(await readFile(join(runs, "index.json"), "utf8")) as { latest: string }).latest;
    expect(await readdir(join(runs, runId, "report", "published"))).toContain("jira-comment.wiki.txt");
  }, 300_000);
});
