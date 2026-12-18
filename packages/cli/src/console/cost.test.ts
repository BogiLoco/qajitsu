import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unzip, type SpendEntry } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import {
  costCsv,
  costReport,
  costTrend,
  readRunTags,
  releaseCost,
  ticketCost,
  type RunTags,
} from "./cost.js";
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

  const TAGS = new Map<string, RunTags>([
    ["DEMO-1/20261210-1000-aaaa", { labels: ["checkout"], components: ["cart"] }],
    ["DEMO-3/20261120-0900-cccc", { labels: ["checkout"], components: ["search"] }],
  ]);

  it("REQ-WEB-11/AC4: label, component and release filters count only their tickets' runs; a run without a snapshot matches no label", () => {
    const all = { period: "all", now: NOW, timeZone: "UTC" } as const;
    const label = costReport(LEDGER, { ...all, filter: { label: "checkout", tags: TAGS } });
    // DEMO-2 has no snapshot: it is never counted under a label.
    expect(label.tickets.map((t) => [t.key, t.costUsd])).toEqual([
      ["DEMO-3", 5],
      ["DEMO-1", 1],
    ]);
    expect(label.total.activeMs).toBe(120_000);
    const cart = costReport(LEDGER, { ...all, filter: { component: "cart", tags: TAGS } });
    expect(cart.tickets.map((t) => t.key)).toEqual(["DEMO-1"]);
    const release = costReport(LEDGER, {
      ...all,
      filter: { release: { name: "2.4", tickets: ["DEMO-2", "DEMO-3"] } },
    });
    expect(release.tickets.map((t) => t.key)).toEqual(["DEMO-2", "DEMO-3"]);
    expect(release.total).toMatchObject({ costUsd: 5, unpricedCalls: 1, activeMs: 0 });
    // The month against the budget always counts the whole project, whatever the filter or model.
    expect(release.month.costUsd).toBe(1);
    expect(costReport(LEDGER, { ...all, model: "openai:gpt-6" }).month).toMatchObject({
      costUsd: 1,
      unpricedCalls: 1,
    });
  });

  it("REQ-WEB-11/AC4: the same spending compared over weeks, months and releases, unknown never zero", () => {
    const months = costTrend(LEDGER, { by: "month", count: 3, now: NOW, timeZone: "UTC" });
    expect(months.map((m) => [m.key, m.costUsd, m.unpricedCalls])).toEqual([
      ["2026-12", 1, 1],
      ["2026-11", 5, 0],
      ["2026-10", 0, 0],
    ]);
    const weeks = costTrend(LEDGER, { by: "week", count: 2, now: NOW, timeZone: "UTC" });
    // 7-day windows ending now, named by their first day: Dec 9-16 holds both December tickets.
    expect(weeks.map((w) => [w.key, w.costUsd, w.unpricedCalls])).toEqual([
      ["2026-12-09", 1, 1],
      ["2026-12-02", 0, 0],
    ]);
    const gpt = costTrend(LEDGER, {
      by: "month",
      count: 2,
      now: NOW,
      timeZone: "UTC",
      filter: { model: "openai:gpt-6" },
    });
    expect(gpt.map((m) => m.costUsd)).toEqual([0.3, 5]);
    const releases = releaseCost(LEDGER, [
      { name: "2.5", tickets: ["DEMO-2"] },
      { name: "2.4", tickets: ["DEMO-1", "DEMO-3"] },
    ]);
    expect(releases.map((r) => [r.key, r.costUsd, r.unpricedCalls, r.runs.length])).toEqual([
      ["2.5", 0, 1, 1],
      ["2.4", 6, 0, 2],
    ]);
    const csv = costCsv(costReport(LEDGER, { period: "all", now: NOW, timeZone: "UTC" }), {
      trend: { by: "release", rows: releases },
    });
    expect(csv).toContain('"release","2.5","unknown","1"');
    expect(csv).toContain('"release","2.4","6","0"');
  });

  it("REQ-WEB-11/AC4: tags come from the newest runs' own snapshots inside the runs folder, never through a link out of it", async () => {
    const root = await mkdtemp(join(tmpdir(), "qj-cost-tags-"));
    const outside = await mkdtemp(join(tmpdir(), "qj-cost-out-"));
    for (const dir of [root, outside]) cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const snap = (labels: string[]) =>
      JSON.stringify({
        key: "DEMO-1",
        summary: "s",
        description: "d",
        issueType: "Story",
        status: "Open",
        labels,
        components: [],
        acceptanceCriteria: [],
        comments: [],
        linkedKeys: [],
        attachments: [],
        developmentLinks: [],
      });
    const write = async (dir: string, labels: string[]) => {
      await mkdir(join(dir, "ticket"), { recursive: true });
      await writeFile(join(dir, "ticket", "ticket.json"), snap(labels));
    };
    await write(join(root, "DEMO-1", "20261210-1000-aaaa"), ["old"]);
    await write(join(root, "DEMO-2", "20261215-0900-bbbb"), ["new"]);
    // A run folder that links out of the runs folder is not read.
    await write(join(outside, "run"), ["leaked"]);
    await mkdir(join(root, "DEMO-3"), { recursive: true });
    await symlink(join(outside, "run"), join(root, "DEMO-3", "20261120-0900-cccc"));
    const all = await readRunTags(root, LEDGER);
    expect(all.truncated).toBe(false);
    // The ledger is in time order: its last entry (DEMO-1's active time) makes DEMO-1 the newest run.
    expect([...all.tags.entries()].map(([k, v]) => [k, v.labels])).toEqual([
      ["DEMO-1/20261210-1000-aaaa", ["old"]],
      ["DEMO-2/20261215-0900-bbbb", ["new"]],
    ]);
    // Past the limit the newest runs are kept, and the view says so.
    const one = await readRunTags(root, LEDGER, { maxRuns: 1 });
    expect(one.truncated).toBe(true);
    expect([...one.tags.keys()]).toEqual(["DEMO-1/20261210-1000-aaaa"]);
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
    // Release names are free text: a leading space, a full-width sign or a new line is never read as a formula either.
    const names = costCsv(costReport([], { period: "all", now: NOW, timeZone: "UTC" }), {
      trend: {
        by: "release",
        rows: [" =1+1", "\uff1d1+1", "\n=1", "-2"].map((key) => ({
          key,
          costUsd: 0,
          unpricedCalls: 0,
          tokens: 0,
          calls: 0,
          runs: [],
        })),
      },
    });
    expect(names).toContain(`"' =1+1"`);
    expect(names).toContain(`"'\uff1d1+1"`);
    expect(names).toContain(`"'\n=1"`);
    expect(names).toContain(`"'-2"`);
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
    expect(await (await get("/p/demo")).text()).toMatch(
      /href="[^"]*\/p\/demo\/cost"[^>]*><svg[^>]*>.*?<\/svg><span>Cost<\/span>/,
    );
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
    // REQ-WEB-11/AC4: labels and components from the runs' ticket snapshots, releases from qj release, compared and
    // exported with the same filters.
    const snapshot = (labels: string[], components: string[]) =>
      JSON.stringify({
        key: "DEMO-1",
        summary: "s",
        description: "d",
        issueType: "Story",
        status: "Ready for QA",
        labels,
        components,
        acceptanceCriteria: [],
        comments: [],
        linkedKeys: [],
        attachments: [],
        developmentLinks: [],
      });
    await mkdir(join(root, "DEMO-1", "20261210-1000-aaaa", "ticket"), { recursive: true });
    await writeFile(
      join(root, "DEMO-1", "20261210-1000-aaaa", "ticket", "ticket.json"),
      snapshot(["checkout"], ["cart"]),
    );
    const releases = join(p.home, ".qajitsu", "projects", "demo", "exports", "releases");
    await mkdir(releases, { recursive: true });
    await writeFile(
      join(releases, "2.4.tickets.json"),
      JSON.stringify({ name: "2.4", by: "fixVersion", date: "2026-12-12", tickets: ["DEMO-1", "DEMO-3"] }),
    );
    await writeFile(join(releases, "broken.tickets.json"), "{");
    const filtered = await (await get("/p/demo/cost?period=all&label=checkout")).text();
    expect(filtered).toContain("Label: <a");
    expect(filtered).toContain("<strong>checkout</strong>");
    expect(filtered).toContain("Component: ");
    expect(filtered).toMatch(
      /Release: <strong>all releases<\/strong> · <a href="[^"]*release=2\.4">2\.4<\/a>/,
    );
    expect(filtered).toMatch(/cost\/t\/DEMO-1">DEMO-1/);
    expect(filtered).not.toMatch(/cost\/t\/DEMO-3">DEMO-3/);
    expect(filtered).toMatch(/href="[^"]*\/p\/demo\/cost\.csv\?period=all&amp;by=month&amp;label=checkout"/);
    // An unknown filter value shows the unfiltered view.
    expect(await (await get("/p/demo/cost?period=all&label=nope")).text()).toMatch(/cost\/t\/DEMO-3">DEMO-3/);
    const byRelease = await (await get("/p/demo/cost?period=all&by=release")).text();
    expect(byRelease).toContain("<h2>Releases</h2>");
    expect(byRelease).toMatch(/<td>2\.4<\/td><td>\$6\.00<\/td>/);
    const filteredCsv = await (await get("/p/demo/cost.csv?period=all&by=release&release=2.4")).text();
    expect(filteredCsv).toContain('"ticket","DEMO-3","5"');
    expect(filteredCsv).not.toContain('"ticket","DEMO-2"');
    expect(filteredCsv).toContain('"release","2.4","6"');
    // A ledger that does not parse shows why instead of numbers.
    await writeFile(ledger, "not json\n");
    const broken = await get("/p/demo/cost");
    expect(broken.status).toBe(409);
    expect(await broken.text()).toContain("qj budget --rebuild");
  }, 300_000);
});
