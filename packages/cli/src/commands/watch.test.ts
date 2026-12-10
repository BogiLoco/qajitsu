import { PlanSchema, type RunEvent } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { startConsole } from "../console/server.js";
import { createProgressPrinter, teeEvents } from "./progress.js";
import { computeWatchProgress } from "./watch.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const plan = PlanSchema.parse({
  schema: 1,
  ticket: "DEMO-1",
  version: 1,
  summary: "s",
  cases: ["TC-01", "TC-02"].map((id) => ({
    id,
    title: `Case ${id}`,
    type: "web",
    priority: "high",
    source: [{ kind: "ac", id: "AC1" }],
    steps: [
      { id: "S1", action: "Open the cart", expect: { description: "Cart shown" } },
      { id: "S2", action: "Apply the code", expect: { description: "Total reduced" } },
    ],
    evidence: ["screenshot"],
  })),
  open_questions: [],
  out_of_scope: [],
});

const ev = (event: string, details: Record<string, unknown>, ts: string, stage = "run"): RunEvent => ({
  ts,
  run: "r",
  ticket: "DEMO-1",
  stage,
  actor: { kind: "runner", name: "api" },
  event,
  details,
});

describe("live progress model (REQ-OBS-09)", () => {
  const base = {
    ticket: "DEMO-1",
    runId: "r",
    plan,
    screenshots: new Set<string>(),
    now: Date.parse("2026-10-07T10:05:00Z"),
  };
  const started = [
    ev("stage.start", {}, "2026-10-07T10:00:00Z"),
    ev("case.attempt.start", { caseId: "TC-01", attempt: 1 }, "2026-10-07T10:00:01Z"),
    ev("step.start", { caseId: "TC-01", attempt: 1, step: "S1" }, "2026-10-07T10:00:02Z"),
    ev("step.start", { caseId: "TC-01", attempt: 1, step: "S2" }, "2026-10-07T10:00:03Z"),
  ];

  it("REQ-OBS-09/AC2+AC3: shows the running case and step; finished attempts are preliminary, not statuses", () => {
    const p = computeWatchProgress({
      ...base,
      events: [
        ...started,
        ev("case.attempt.end", { caseId: "TC-01", attempt: 1, outcome: "passed" }, "2026-10-07T10:00:04Z"),
        ev("case.attempt.start", { caseId: "TC-02", attempt: 1 }, "2026-10-07T10:00:05Z"),
        ev("step.start", { caseId: "TC-02", attempt: 1, step: "S1" }, "2026-10-07T10:00:06Z"),
      ],
      running: true,
      screenshots: new Set(["TC-02"]),
    });
    expect(p.state).toBe("running");
    expect(p.elapsedMs).toBe(300_000);
    expect(p.quietMs).toBe(294_000);
    expect(p.cases).toEqual([
      {
        id: "TC-01",
        title: "Case TC-01",
        type: "web",
        state: "done",
        attempt: 1,
        preliminary: "passed",
        screenshot: false,
      },
      {
        id: "TC-02",
        title: "Case TC-02",
        type: "web",
        state: "running",
        attempt: 1,
        step: { id: "S1", action: "Open the cart" },
        screenshot: true,
      },
    ]);
  });

  it("REQ-OBS-09/AC4: a run that is not running and never finished is stopped, with its last event", () => {
    const p = computeWatchProgress({ ...base, events: started, running: false });
    expect(p.state).toBe("stopped");
    expect(p.lastEvent).toEqual({ at: "2026-10-07T10:00:03Z", event: "step.start" });
    expect(p.cases.find((c) => c.id === "TC-01")).toMatchObject({ state: "running", step: { id: "S2" } });
    expect(p.cases.some((c) => c.status !== undefined)).toBe(false);
    expect(computeWatchProgress({ ...base, events: [], running: false }).state).toBe("not started");
  });

  it("REQ-OBS-09/AC3: after the run the computed statuses replace the preliminary outcomes", () => {
    const p = computeWatchProgress({
      ...base,
      events: [
        ...started,
        ev("case.attempt.end", { caseId: "TC-01", attempt: 1, outcome: "passed" }, "2026-10-07T10:00:04Z"),
        ev("case.blocked", { caseId: "TC-02", reason: "spec" }, "2026-10-07T10:00:04Z"),
        ev("case.not_run", { caseId: "TC-03" }, "2026-10-07T10:00:04Z"),
        ev("stage.end", {}, "2026-10-07T10:00:09Z"),
      ],
      running: false,
      final: new Map([
        ["TC-01", "NEEDS_REVIEW"],
        ["TC-02", "BLOCKED"],
      ]),
    });
    expect(p.state).toBe("finished");
    expect(p.elapsedMs).toBe(9000);
    expect(p.quietMs).toBe(0);
    expect(p.cases.map((c) => [c.id, c.state, c.status, c.preliminary])).toEqual([
      ["TC-01", "done", "NEEDS_REVIEW", "passed"],
      ["TC-02", "done", "BLOCKED", "blocked"],
    ]);
  });

  it("REQ-OBS-09/AC1: prints case starts with a counter, steps and attempt outcomes as plain lines", () => {
    let out = "";
    let t = 0;
    const print = createProgressPrinter(
      { write: (s) => (out += s), writeError: () => undefined, cwd: "/" },
      plan,
      2,
      () => t,
      0,
    );
    const written: string[] = [];
    const events = teeEvents({ emit: (_s, _a, e) => void written.push(e) }, print);
    const actor = { kind: "runner", name: "api" } as const;
    t = 1000;
    events.emit("run", actor, "case.attempt.start", { caseId: "TC-02", attempt: 1 });
    events.emit("run", actor, "step.start", { caseId: "TC-02", attempt: 1, step: "S1" });
    t = 64_500;
    events.emit("run", actor, "case.attempt.end", { caseId: "TC-02", attempt: 1, outcome: "failed" });
    events.emit("run", actor, "case.attempt.start", { caseId: "TC-02", attempt: 2 });
    events.emit("run", actor, "stage.start", {});
    expect(out).toBe(
      [
        "[00:01] ▶ TC-02 (1/2)",
        "[00:01]   TC-02 S1: Open the cart",
        "[01:04] ■ TC-02 attempt 1: failed (63.5 s)",
        "[01:04] ▶ TC-02 (1/2) attempt 2",
        "",
      ].join("\n"),
    );
    expect(written).toHaveLength(5);
  });

  it("REQ-OBS-09/AC1: a failing printer never stops the run's journal", () => {
    const written: string[] = [];
    const events = teeEvents({ emit: (_s, _a, e) => void written.push(e) }, () => {
      throw new Error("terminal closed");
    });
    expect(() => {
      events.emit("run", { kind: "runner", name: "api" }, "step.start", { caseId: "TC-01" });
    }).not.toThrow();
    expect(written).toEqual(["step.start"]);
  });
});

describe("qj watch (REQ-OBS-09/AC2+AC4)", () => {
  // REQ-WEB-05/AC8: qj watch has no server of its own any more; what its server did (the page, the progress, live
  // screens, nothing else served) is the console's live view, tested in console/live.test.ts.
  it("REQ-WEB-05/AC8: qj watch prints a one-time sign-in address of the run's live view in the running console", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.executed();
    const none = await p.run(["watch", "DEMO-1"]);
    expect(none.exitCode).toBe(3);
    expect(none.err).toContain("start one with 'qj console'");
    const server = await startConsole({
      env: {},
      userHome: p.home,
      token: "fictional-watch-token-0123456789abcdef",
    });
    cleanups.unshift(server.close);
    const r = await p.run(["watch", "DEMO-1"]);
    expect(r.exitCode).toBe(0);
    const runId = p.runDir.split("/").at(-1) ?? "";
    const url = /http:\/\/127\.0\.0\.1:\d+\S+/.exec(r.out)?.[0] ?? "";
    expect(url).toContain(`next=${encodeURIComponent(`/p/demo/t/DEMO-1/r/${runId}/live`)}`);
    const signin = await fetch(url, { redirect: "manual" });
    expect(signin.status).toBe(303);
    expect(signin.headers.get("location")).toMatch(new RegExp(`/p/demo/t/DEMO-1/r/${runId}/live$`));
    // The address signs in once.
    expect((await fetch(url, { redirect: "manual" })).status).toBe(403);
  }, 240_000);

  it("REQ-WEB-05/AC8: a sign-in never leads anywhere but a run's live view", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    const server = await startConsole({
      env: {},
      userHome: p.home,
      token: "fictional-watch-token-abcdef0123456789",
    });
    cleanups.unshift(server.close);
    const evil = `${server.url}&next=${encodeURIComponent("//evil.example/")}`;
    const r = await fetch(evil, { redirect: "manual" });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toMatch(/\/$/);
    expect(r.headers.get("location")).not.toContain("evil");
  }, 240_000);
});
