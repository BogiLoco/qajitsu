import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const PASSWORD = "fictional-pass-8812";
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const ev = (ts: string, event: string, details: Record<string, unknown>) => ({
  ts,
  run: "r",
  ticket: "DEMO-1",
  stage: "explore",
  actor: { kind: "system" as const, name: "orchestrator" },
  event,
  details,
});

const setup = async () => {
  const p = await createDemoPipeline();
  cleanups.push(p.cleanup);
  await p.executed();
  const runId = p.runDir.split("/").at(-1) ?? "";
  const spawned: (readonly string[])[] = [];
  const server = await startConsole({
    env: { DEMO_USER_PASSWORD: PASSWORD },
    userHome: p.home,
    token: "fictional-explore-token-0123456789abcd",
    // A console with buttons (REQ-WEB-05/AC7 step controls need them).
    actions: {
      approve: () => Promise.resolve({ ok: false, output: "" }),
      revise: () => Promise.resolve({ ok: false, output: "" }),
      edit: () => Promise.resolve({ ok: false, output: "" }),
    },
    jobs: {
      user: "qa-lead",
      spawn: (_cmd, args) => {
        spawned.push(args);
        return { pid: 1 };
      },
      processStart: () => undefined,
    },
  });
  cleanups.push(server.close);
  const start = new URL(server.url);
  const prefix = start.pathname.replace(/\/signin$/, "");
  const cookie =
    ((await fetch(server.url, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const get = (path: string) =>
    fetch(`${start.origin}${prefix}${path}`, { headers: { cookie }, redirect: "manual" });
  const text = async (path: string) => (await get(path)).text();
  const post = (path: string, form: [string, string][]) =>
    fetch(`${start.origin}${prefix}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: start.origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  const csrf = /name="csrf" value="([^"]+)"/.exec(await text("/p/demo/t/DEMO-1"))?.[1] ?? "";
  return { p, runId, spawned, text, get, post, csrf, base: `/p/demo/t/DEMO-1/r/${runId}` };
};

describe("exploratory sessions in the console (REQ-WEB-14)", () => {
  it("REQ-WEB-14/AC1: a form starts qj explore with its goal, environment, run and time box as a job; a bad goal starts nothing", async () => {
    const s = await setup();
    const page = await s.text("/p/demo/t/DEMO-1");
    expect(page).toMatch(/name="command" value="explore"/);
    expect(page).toContain('name="goal"');
    const started = await s.post("/p/demo/t/DEMO-1/jobs", [
      ["csrf", s.csrf],
      ["command", "explore"],
      ["goal", "checkout around the terms change"],
      ["env", "local"],
      ["timeBox", "5"],
      ["run", s.runId],
    ]);
    expect(started.status).toBe(303);
    expect(s.spawned.at(-1)).toEqual(
      expect.arrayContaining([
        "explore",
        "DEMO-1",
        "--goal=checkout around the terms change",
        "--time-box=5",
        "--env=local",
        `--run=${s.runId}`,
      ]),
    );
    for (const [goal, box] of [
      ["", "5"],
      ["two\nlines", "5"],
      ["fine goal", "999"],
    ] as const) {
      const refused = await s.post("/p/demo/t/DEMO-1/jobs", [
        ["csrf", s.csrf],
        ["command", "explore"],
        ["goal", goal],
        ["timeBox", box],
      ]);
      expect(refused.status).toBe(409);
    }
    // Only explore's own fields: no other variant, no free option, no invisible direction marks.
    for (const fields of [
      [
        ["goal", "checkout"],
        ["variant", "online"],
      ],
      [
        ["goal", "checkout"],
        ["cases", "TC-01"],
      ],
      [["goal", "check\u202eout"]],
    ] as [string, string][][]) {
      const refused = await s.post("/p/demo/t/DEMO-1/jobs", [
        ["csrf", s.csrf],
        ["command", "explore"],
        ...fields,
      ]);
      expect(refused.status).toBe(409);
    }
    expect(s.spawned).toHaveLength(1);
  }, 300_000);

  it("REQ-WEB-05/AC7: a running session's page pauses it, lets one action through and sets a pace; the controls lead back to it", async () => {
    const s = await setup();
    const journal = join(s.p.runDir, "journal", "events.jsonl");
    await appendFile(
      journal,
      `${JSON.stringify(ev("2026-12-16T10:00:00.000Z", "explore.start", { session: "S01", goal: "checkout" }))}\n`,
    );
    const running = await s.text(`${s.base}/explore/S01`);
    expect(running).toContain("<h2>Actions</h2>");
    expect(running).toContain("Running. Pace: 0 ms.");
    expect(running).toMatch(
      new RegExp(
        `action="[^"]*${s.base}/step"><input type="hidden" name="csrf" value="[^"]+"><input type="hidden" name="session" value="S01"><input type="hidden" name="action" value="pause"><button type="submit">Pause</button>`,
      ),
    );
    const step = (fields: [string, string][]) =>
      s.post(`${s.base}/step`, [["csrf", s.csrf], ["session", "S01"], ...fields]);
    const paused = await step([["action", "pause"]]);
    expect(paused.status).toBe(303);
    expect(paused.headers.get("location")).toMatch(new RegExp(`${s.base}/explore/S01$`));
    expect(await step([["action", "next"]])).toHaveProperty("status", 303);
    expect(
      await step([
        ["action", "pace"],
        ["pace", "1000"],
      ]),
    ).toHaveProperty("status", 303);
    expect(JSON.parse(await readFile(join(s.p.runDir, "control", "step.json"), "utf8"))).toMatchObject({
      paused: true,
      next: 1,
      paceMs: 1000,
      by: "qa-lead",
    });
    const held = await s.text(`${s.base}/explore/S01`);
    expect(held).toContain("Paused. Pace: 1000 ms.");
    expect(held).toContain(">Next action</button>");
    expect(held).toContain(">Resume</button>");
    // A session id that is not one leads back to the run's live view, never elsewhere.
    const odd = await s.post(`${s.base}/step`, [
      ["csrf", s.csrf],
      ["session", "../../x"],
      ["action", "resume"],
    ]);
    expect(odd.headers.get("location")).toMatch(new RegExp(`${s.base}/live$`));
    // An ended session has no controls.
    await appendFile(
      journal,
      `${JSON.stringify(ev("2026-12-16T10:05:00.000Z", "explore.end", { session: "S01", endReason: "finished" }))}\n`,
    );
    expect(await s.text(`${s.base}/explore/S01`)).not.toContain("<h2>Actions</h2>");
  }, 300_000);

  it("REQ-WEB-14/AC2+AC3+AC4: a running session shows its latest screenshot, current action and observations; once ended an observation is proposed as a case", async () => {
    const s = await setup();
    const evidence = join(s.p.runDir, "explore", "S01", "evidence");
    await mkdir(evidence, { recursive: true });
    await writeFile(join(evidence, "A01.png"), PNG);
    await appendFile(
      join(s.p.runDir, "journal", "events.jsonl"),
      [
        ev("2026-12-16T10:00:00.000Z", "explore.start", { session: "S01", goal: `checkout ${PASSWORD}` }),
        ev("2026-12-16T10:00:05.000Z", "explore.action", {
          id: "A01",
          action: "goto",
          target: "/checkout",
          ok: true,
          url: "/checkout",
          screenshot: "A01.png",
        }),
        ev("2026-12-16T10:00:09.000Z", "explore.observation", {
          id: "O1",
          title: "Total <b>rounds</b> twice",
          kind: "possible-bug",
          severity: "high",
          steps: ["A01"],
        }),
      ]
        .map((l) => `${JSON.stringify(l)}\n`)
        .join(""),
    );
    const running = await s.text(`${s.base}/explore/S01`);
    expect(running).toContain("current action: <strong>A01 goto /checkout</strong>");
    expect(running).toMatch(
      new RegExp(`src="[^"]*/p/demo/t/DEMO-1/r/${s.runId}/explore/S01/shot/A01\\.png"`),
    );
    expect(running).toContain("Latest screenshot (after A01)");
    expect(running).toContain("O1 · Total &lt;b&gt;rounds&lt;/b&gt; twice");
    expect(running).toContain("an observation, not a status");
    expect(running).not.toContain(PASSWORD);
    expect(running).not.toContain("Propose as a case");
    expect(running).toContain('http-equiv="refresh"');
    const png = await s.get(`${s.base}/explore/S01/shot/A01.png`);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await png.arrayBuffer())).toEqual(PNG);
    for (const bad of ["..%2Frun.json", "A01.json", "A01.png.png", "A1.png"])
      expect((await s.get(`${s.base}/explore/S01/shot/${bad}`)).status).toBe(404);
    expect((await s.get(`${s.base}/explore/S99`)).status).toBe(404);

    // AC4: listed with its goal and count while it runs.
    const listRunning = await s.text("/p/demo/explore");
    expect(listRunning).toMatch(/>S01<\/a><\/td><td>DEMO-1<\/td>/);
    expect(listRunning).toContain("running");
    expect(listRunning).not.toContain(PASSWORD);
    expect(await s.text("/p/demo")).toMatch(/href="[^"]*\/p\/demo\/explore"/);
    // A linked run folder is never read.
    const outside = await mkdtemp(join(tmpdir(), "qj-outside-"));
    cleanups.push(() => rm(outside, { recursive: true, force: true }));
    await mkdir(join(outside, "explore", "S02"), { recursive: true });
    await writeFile(
      join(outside, "explore", "S02", "session.json"),
      JSON.stringify({ goal: "from outside" }),
    );
    await symlink(outside, join(s.p.runDir, "..", "20261231-2359-zzzz"));
    expect(await s.text("/p/demo/explore")).not.toContain("from outside");

    await writeFile(
      join(s.p.runDir, "explore", "S01", "session.json"),
      JSON.stringify({
        schema: 1,
        id: "S01",
        ticket: "DEMO-1",
        run: s.runId,
        goal: "checkout",
        environment: { name: "local", baseUrl: "http://127.0.0.1:1" },
        model: "mock",
        startedAt: "2026-12-16T10:00:00.000Z",
        endedAt: "2026-12-16T10:02:30.000Z",
        endReason: "time-box",
        budget: { minutes: 5, steps: 40 },
        actions: [
          {
            id: "A01",
            action: "goto",
            target: "/checkout",
            ok: true,
            url: "/checkout",
            screenshot: "A01.png",
            at: "2026-12-16T10:00:05.000Z",
          },
        ],
        observations: [
          {
            id: "O1",
            title: "Total rounds twice",
            kind: "possible-bug",
            severity: "high",
            description: "The total is rounded per line and again.",
            steps: ["A01"],
            expected: "12.35",
            actual: "12.36",
          },
        ],
        recordings: [],
      }),
    );
    const ended = await s.text(`${s.base}/explore/S01`);
    expect(ended).toContain("Ended: time-box");
    expect(ended).toContain("Expected: 12.35");
    expect(ended).toMatch(/href="[^"]*\/explore\/S01\/shot\/A01\.png">A01<\/a>/);
    expect(ended).not.toContain('http-equiv="refresh"');
    const promote = await s.post("/p/demo/t/DEMO-1/jobs", [
      ["csrf", s.csrf],
      ["command", "explore"],
      ["variant", "promote"],
      ["run", s.runId],
      ["session", "S01"],
      ["observation", "O1"],
    ]);
    expect(promote.status).toBe(303);
    expect(s.spawned.at(-1)).toEqual(
      expect.arrayContaining([
        "explore",
        "promote",
        "DEMO-1",
        "--session=S01",
        "--observation=O1",
        `--run=${s.runId}`,
      ]),
    );
    // REQ-WEB-14/AC3: report as a bug runs qj explore bug as a job that asks on its page; never --yes.
    expect(ended).toContain("Report as a bug…");
    const bugJob = await s.post("/p/demo/t/DEMO-1/jobs", [
      ["csrf", s.csrf],
      ["command", "explore"],
      ["variant", "bug"],
      ["run", s.runId],
      ["session", "S01"],
      ["observation", "O1"],
    ]);
    expect(bugJob.status).toBe(303);
    expect(s.spawned.at(-1)).toEqual(
      expect.arrayContaining([
        "explore",
        "bug",
        "DEMO-1",
        "--session=S01",
        "--observation=O1",
        `--run=${s.runId}`,
      ]),
    );
    expect(s.spawned.at(-1)).not.toContain("--yes");
    const bad = await s.post("/p/demo/t/DEMO-1/jobs", [
      ["csrf", s.csrf],
      ["command", "explore"],
      ["variant", "promote"],
      ["run", s.runId],
      ["session", "S01"],
      ["observation", "O1;rm"],
    ]);
    expect(bad.status).toBe(409);
    const list = await s.text("/p/demo/explore");
    expect(list).toContain("<td>checkout</td>");
    expect(list).toContain("2 min 30 s");
    expect(list).toContain("<td>time-box</td><td>1</td>");
  }, 300_000);
});
