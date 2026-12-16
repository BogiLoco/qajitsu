import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { unzip, type SpendEntry } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { costCsv, costReport, ticketCost } from "./cost.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const V = "a".repeat(64);
const call = (
  ts: string,
  ticket: string,
  runId: string,
  stage: string,
  role: string,
  model: string,
  caseIds: string[],
  costUsd: number | null,
  extra: Partial<Extract<SpendEntry, { kind: "model" }>> = {},
): SpendEntry => ({
  kind: "model",
  ts,
  project: "demo",
  ticket,
  ticketVersion: V,
  runId,
  stage,
  role,
  model,
  caseIds,
  inputTokens: 1000,
  cachedInputTokens: 0,
  outputTokens: 100,
  costUsd,
  ...extra,
});

const LEDGER: SpendEntry[] = [
  call(
    "2026-12-10T10:00:00.000Z",
    "DEMO-1",
    "20261210-1000-aaaa",
    "plan",
    "planner",
    "anthropic:claude-sonnet-5-5",
    [],
    0.4,
  ),
  call(
    "2026-12-10T10:05:00.000Z",
    "DEMO-1",
    "20261210-1000-aaaa",
    "author",
    "author",
    "anthropic:claude-sonnet-5-5",
    ["TC-01"],
    0.2,
  ),
  call(
    "2026-12-10T10:06:00.000Z",
    "DEMO-1",
    "20261210-1000-aaaa",
    "heal",
    "healer",
    "anthropic:claude-sonnet-5-5",
    ["TC-01"],
    0.1,
  ),
  call(
    "2026-12-10T10:07:00.000Z",
    "DEMO-1",
    "20261210-1000-aaaa",
    "audit",
    "auditor",
    "openai:gpt-6",
    ["TC-01", "TC-02"],
    0.3,
    {
      apportioned: true,
    },
  ),
  call(
    "2026-12-15T09:00:00.000Z",
    "DEMO-2",
    "20261215-0900-bbbb",
    "plan",
    "planner",
    "acme:unpriced",
    [],
    null,
  ),
  call("2026-11-20T09:00:00.000Z", "DEMO-3", "20261120-0900-cccc", "plan", "planner", "openai:gpt-6", [], 5),
  {
    kind: "runtime",
    ts: "2026-12-10T10:10:00.000Z",
    project: "demo",
    ticket: "DEMO-1",
    ticketVersion: V,
    runId: "20261210-1000-aaaa",
    stage: "run",
    activeMs: 120_000,
  },
];
const NOW = new Date("2026-12-16T12:00:00.000Z");

describe("cost view (REQ-WEB-11)", () => {
  it("REQ-WEB-11/AC1+AC3: this month against its budget, tickets and cases ranked, per model, role and stage; an unknown cost is never zero", () => {
    const r = costReport(LEDGER, { period: "month", now: NOW, timeZone: "UTC", monthLimitUsd: 10 });
    expect(r.month).toEqual({ name: "2026-12", costUsd: 1, unpricedCalls: 1, limitUsd: 10 });
    expect(r.total).toMatchObject({ costUsd: 1, unpricedCalls: 1, activeMs: 120_000, calls: 5 });
    // The ticket with an unpriced call ranks first: unknown never reads as cheap. November is not in this month.
    expect(r.tickets.map((t) => [t.key, t.costUsd, t.unpricedCalls])).toEqual([
      ["DEMO-2", 0, 1],
      ["DEMO-1", 1, 0],
    ]);
    expect(r.tickets[1]?.runs).toEqual(["DEMO-1/20261210-1000-aaaa"]);
    // The auditor's apportioned review is split between its two cases.
    expect(r.cases.map((c) => [c.key, c.costUsd])).toEqual([
      ["DEMO-1 TC-01", 0.45],
      ["DEMO-1 TC-02", 0.15],
    ]);
    expect(r.models.map((m) => m.key)).toEqual([
      "acme:unpriced",
      "anthropic:claude-sonnet-5-5",
      "openai:gpt-6",
    ]);
    expect(r.roles.find((x) => x.key === "planner")).toMatchObject({ costUsd: 0.4, unpricedCalls: 1 });
    expect(r.stages.map((x) => x.key)).toContain("heal");
  });

  it("REQ-WEB-11/AC4: periods (week, month, all) and a model filter change only what is counted", () => {
    expect(costReport(LEDGER, { period: "all", now: NOW, timeZone: "UTC" }).total.costUsd).toBe(6);
    const week = costReport(LEDGER, { period: "week", now: NOW, timeZone: "UTC" });
    expect(week.tickets.map((t) => t.key)).toEqual(["DEMO-2", "DEMO-1"]);
    const gpt = costReport(LEDGER, { period: "all", now: NOW, timeZone: "UTC", model: "openai:gpt-6" });
    expect(gpt.tickets.map((t) => [t.key, t.costUsd])).toEqual([
      ["DEMO-3", 5],
      ["DEMO-1", 0.3],
    ]);
  });

  it("REQ-WEB-11/AC2: a ticket's cost by stage and role with models and tokens, its cases, healing calls and runs", () => {
    const t = ticketCost(LEDGER, "DEMO-1");
    expect(t.total).toEqual({ costUsd: 1, unpricedCalls: 0, tokens: 4400 });
    expect(t.healingCalls).toBe(1);
    expect(t.runs).toEqual(["DEMO-1/20261210-1000-aaaa"]);
    expect(t.parts.map((p) => [p.stage, p.role, p.models.join(), p.costUsd])).toEqual([
      ["plan", "planner", "anthropic:claude-sonnet-5-5", 0.4],
      ["author", "author", "anthropic:claude-sonnet-5-5", 0.2],
      ["heal", "healer", "anthropic:claude-sonnet-5-5", 0.1],
      ["audit", "auditor", "openai:gpt-6", 0.3],
    ]);
    expect(t.cases.map((c) => c.key)).toEqual(["TC-01", "TC-02"]);
  });

  it("REQ-WEB-11/AC4: the CSV holds the same numbers, unknown as unknown, and no cell a spreadsheet runs", () => {
    const csv = costCsv(
      costReport([call("2026-12-10T10:00:00.000Z", "DEMO-1", "r", "plan", "=HYPERLINK(1)", "m", [], null)], {
        period: "all",
        now: NOW,
        timeZone: "UTC",
      }),
    );
    expect(csv).toContain('"ticket","DEMO-1","unknown","1"');
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
    expect(csv).not.toContain(`"=HYPERLINK`);
  });

  it("REQ-WEB-11/AC1+AC3+AC4+AC5: the console shows the ledger's numbers, links the runs, exports CSV and XLSX, and changes nothing", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    const root = dirname(dirname(p.runDir));
    await mkdir(join(root, "budget"), { recursive: true });
    const ledger = join(root, "budget", "spend.jsonl");
    await writeFile(ledger, LEDGER.map((e) => `${JSON.stringify(e)}\n`).join(""));
    const server = await startConsole({
      env: {},
      userHome: p.home,
      token: "fictional-cost-token-0123456789abcdef",
      now: () => NOW,
    });
    cleanups.push(server.close);
    const start = new URL(server.url);
    const prefix = start.pathname.replace(/\/signin$/, "");
    const cookie =
      ((await fetch(server.url, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const get = (path: string) => fetch(`${start.origin}${prefix}${path}`, { headers: { cookie } });
    expect(await (await get("/p/demo")).text()).toMatch(/href="[^"]*\/p\/demo\/cost">Cost</);
    const html = await (await get("/p/demo/cost")).text();
    expect(html).toContain("This month (2026-12): unknown (at least $1.00, 1 call without a price)");
    expect(html).toMatch(/href="[^"]*\/p\/demo\/cost\/t\/DEMO-1">DEMO-1<\/a><\/td><td>\$1\.00<\/td>/);
    expect(html).toMatch(/href="[^"]*\/p\/demo\/t\/DEMO-1\/r\/20261210-1000-aaaa">/);
    expect(html).not.toContain("<form");
    const ticket = await (await get("/p/demo/cost/t/DEMO-1")).text();
    expect(ticket).toContain("1 healing call");
    expect(ticket).toContain("<td>audit</td><td>auditor</td><td>openai:gpt-6</td><td>$0.30</td>");
    const csv = await get("/p/demo/cost.csv?period=all");
    expect(csv.headers.get("content-disposition")).toContain("demo-cost-all.csv");
    expect(await csv.text()).toContain('"ticket","DEMO-3","5"');
    const xlsx = new Uint8Array(await (await get("/p/demo/cost.xlsx?period=all")).arrayBuffer());
    const sheet = new TextDecoder().decode(
      unzip(xlsx).find((f) => f.name === "xl/worksheets/sheet1.xml")?.data ?? new Uint8Array(),
    );
    expect(sheet).toContain("DEMO-3");
    expect(sheet).toContain("<v>5</v>");
    // A ledger that does not parse shows why instead of numbers.
    await writeFile(ledger, "not json\n");
    const broken = await get("/p/demo/cost");
    expect(broken.status).toBe(409);
    expect(await broken.text()).toContain("qj budget --rebuild");
  }, 300_000);
});
