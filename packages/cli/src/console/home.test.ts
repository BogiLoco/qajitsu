import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerProject } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const signedIn = async (home: string) => {
  const server = await startConsole({
    env: {},
    userHome: home,
    token: "fictional-home-token-0123456789abcdef",
  });
  cleanups.push(server.close);
  const start = new URL(server.url);
  const prefix = start.pathname.replace(/\/signin$/, "");
  const signin = await fetch(server.url, { redirect: "manual" });
  const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { get: (path: string) => fetch(`${start.origin}${prefix}${path}`, { headers: { cookie } }), prefix };
};

describe("the console's home page over every project (REQ-WEB-13/AC1)", () => {
  it("REQ-WEB-13/AC1: each project with what waits for a person, its latest results and this month's spending against its limit", async () => {
    const p = await createDemoPipeline({ config: ["budget: { month: { max_cost_usd: 50 } }"] });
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
    const draft = fileURLToPath(new URL("../../../../fixtures/plans/demo-1-draft.json", import.meta.url));
    expect((await p.run(["plan", "DEMO-1", "--draft", draft, "--analysis", analysis])).exitCode).toBe(0);
    // A model call of this month in the project's spend ledger.
    await mkdir(join(p.home, "runs", "budget"), { recursive: true });
    await writeFile(
      join(p.home, "runs", "budget", "spend.jsonl"),
      `${JSON.stringify({
        kind: "model",
        ts: new Date().toISOString(),
        project: "demo",
        ticket: "DEMO-1",
        ticketVersion: "0".repeat(64),
        runId: p.runDir.split("/").at(-1),
        stage: "plan",
        role: "planner",
        model: "mock/scripted",
        caseIds: [],
        inputTokens: 1000,
        cachedInputTokens: 0,
        outputTokens: 200,
        costUsd: 0.12,
      })}\n`,
    );
    const s = await signedIn(p.home);
    const home = await (await s.get("/")).text();
    expect(home).toContain("Waiting for you");
    expect(home).toMatch(/DEMO-1: Review plan v1/);
    expect(home).toContain("$0.12 of $50.00");
    expect(home).toMatch(/1 ticket\(s\), 1 in progress/);
  }, 240_000);

  it("REQ-WEB-13/AC1: the latest results are the decisions the runs computed, not raw statuses", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.executed();
    const record = JSON.parse(await readFile(join(p.runDir, "run.json"), "utf8")) as {
      data: { decision?: string };
    };
    const s = await signedIn(p.home);
    const home = await (await s.get("/")).text();
    expect(record.data.decision).toBeDefined();
    expect(home).toMatch(new RegExp(`>DEMO-1</a> ${record.data.decision ?? "?"}`));
  }, 240_000);

  it("REQ-WEB-13/AC1: every page has a project switcher when there are several projects", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await registerProject(join(p.home, ".qajitsu"), {
      slug: "other",
      qaDir: join(p.project, ".qa"),
      jiraPrefixes: ["OTH"],
    });
    const s = await signedIn(p.home);
    const page = await (await s.get("/p/demo")).text();
    expect(page).toContain('<nav class="switcher">');
    expect(page).toMatch(/<a href="[^"]*\/p\/demo" class="on" aria-current="page">/);
    // REQ-WEB-18/AC1: the list sits in the sidebar.
    expect(page.indexOf('<nav class="switcher">')).toBeLessThan(page.indexOf("</aside>"));
    expect(page).toContain(`href="${s.prefix}/p/other"`);
  }, 240_000);
});
