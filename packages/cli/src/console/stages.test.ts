import { describe, expect, it } from "vitest";
import type { RunRecord } from "@qajitsu/core";
import type { ConsoleRun } from "./data.js";
import { ticketStages, type StageState, type TicketStage } from "./stages.js";

const record = (over: Partial<RunRecord> = {}): RunRecord =>
  ({
    schema: 1,
    ticket: "DEMO-1",
    runId: "20261209-100000-abcd",
    createdAt: "2026-12-09T10:00:00Z",
    updatedAt: "2026-12-09T10:00:00Z",
    status: "completed",
    stage: "fetch",
    repos: {},
    checkpoints: [],
    data: {},
    ...over,
  }) as RunRecord;

const run = (over: Partial<ConsoleRun> = {}, rec: Partial<RunRecord> = {}): ConsoleRun => ({
  record: record(rec),
  results: {},
  hasReport: false,
  evidence: [],
  planVersions: [],
  cancelled: false,
  manual: [],
  ...over,
});

const cp = (...stages: string[]) => stages.map((stage) => ({ stage, at: "2026-12-09T10:00:00Z" }));
const states = (r: ReturnType<typeof ticketStages>): Record<TicketStage, StageState> =>
  Object.fromEntries(r.stages.map((s) => [s.stage, s.state])) as Record<TicketStage, StageState>;

describe("ticketStages", () => {
  it("REQ-WEB-12/AC5: a ticket without a run has every stage to do and fetch as the next step", () => {
    const r = ticketStages(undefined, undefined);
    expect(r.stages.map((s) => s.stage)).toEqual(["fetch", "plan", "approve", "run", "audit", "publish"]);
    expect(Object.values(states(r))).toEqual(Array(6).fill("to do"));
    expect(r.next).toEqual({ kind: "start", command: "fetch", label: "Fetch the ticket" });
  });

  it("REQ-WEB-12/AC5: fetched with no plan: plan is next", () => {
    const r = ticketStages(run({}, { checkpoints: cp("fetch") }), undefined);
    expect(states(r)).toMatchObject({ fetch: "done", plan: "to do" });
    expect(r.next).toMatchObject({ kind: "start", command: "plan" });
  });

  it("REQ-WEB-12/AC5: a plan waiting for review links to the review, never approves", () => {
    const r = ticketStages(run({ planVersions: [1, 2] }, { checkpoints: cp("fetch", "plan") }), undefined);
    expect(states(r)).toMatchObject({ plan: "done", approve: "waiting" });
    expect(r.stages.find((s) => s.stage === "plan")?.detail).toBe("v2");
    expect(r.next).toEqual({ kind: "review", label: "Review plan v2" });
  });

  it("REQ-WEB-12/AC5: approved and not run: run is next", () => {
    const r = ticketStages(
      run({ planVersions: [1], approvedVersion: 1 }, { checkpoints: cp("fetch", "plan", "approve") }),
      undefined,
    );
    expect(states(r)).toMatchObject({ approve: "done", run: "to do" });
    expect(r.stages.find((s) => s.stage === "approve")?.detail).toBe("v1");
    expect(r.next).toMatchObject({ kind: "start", command: "run" });
  });

  it("REQ-WEB-12/AC5: a run interrupted mid-stage is resumed, and shows interrupted", () => {
    const r = ticketStages(
      run(
        { planVersions: [1] },
        { status: "running", stage: "run", checkpoints: cp("fetch", "plan", "approve") },
      ),
      undefined,
    );
    expect(states(r).run).toBe("interrupted");
    expect(r.next).toMatchObject({ kind: "start", command: "resume" });
  });

  it("REQ-WEB-12/AC5: a live job of the ticket is the next step: follow it, start nothing", () => {
    const r = ticketStages(
      run(
        { planVersions: [1] },
        { status: "running", stage: "run", checkpoints: cp("fetch", "plan", "approve") },
      ),
      { id: "j1", command: "run" },
    );
    expect(states(r).run).toBe("running");
    expect(r.next).toEqual({ kind: "job", id: "j1", label: "Follow the run job" });
  });

  it("REQ-WEB-12/AC5: results with the audit done: publish is next; counts come from the stored results", () => {
    const r = ticketStages(
      run(
        {
          planVersions: [1],
          approvedVersion: 1,
          results: { "TC-01": "PASSED", "TC-02": "FAILED" },
          audit: "done",
        },
        { checkpoints: cp("fetch", "plan", "approve", "run") },
      ),
      undefined,
    );
    expect(states(r)).toMatchObject({ run: "done", audit: "done", publish: "to do" });
    expect(r.stages.find((s) => s.stage === "run")?.detail).toBe("1 FAILED, 1 PASSED");
    // A job that shows the preview and asks; nothing is published from the button itself.
    expect(r.next).toMatchObject({ kind: "start", command: "publish" });
  });

  it("REQ-WEB-12/AC5: the audit's state is shown as recorded: failed, queued, not run, not needed for a regression", () => {
    const done = cp("fetch", "plan", "approve", "run");
    expect(states(ticketStages(run({ audit: "failed" }, { checkpoints: done }), undefined)).audit).toBe(
      "failed",
    );
    expect(states(ticketStages(run({ audit: "queued" }, { checkpoints: done }), undefined)).audit).toBe(
      "waiting",
    );
    expect(states(ticketStages(run({}, { checkpoints: done }), undefined)).audit).toBe("not run");
    expect(
      states(ticketStages(run({}, { checkpoints: done, data: { regression: { packs: 1 } } }), undefined))
        .audit,
    ).toBe("not needed");
  });

  it("REQ-WEB-12/AC5: a published run is done and links where it went", () => {
    const r = ticketStages(
      run(
        { planVersions: [1], audit: "done", publishedUrl: "https://tickets.example.invalid/DEMO-1" },
        { checkpoints: cp("fetch", "plan", "approve", "run", "publish") },
      ),
      undefined,
    );
    expect(states(r).publish).toBe("done");
    expect(r.next).toEqual({ kind: "done", label: "Done: the results are published" });
  });

  it("REQ-WEB-12/AC5: a cancelled run is never offered for publishing; a new run is the next step", () => {
    const r = ticketStages(
      run(
        { planVersions: [1], cancelled: true, results: { "TC-01": "BLOCKED" } },
        { checkpoints: cp("fetch", "plan", "approve", "run") },
      ),
      undefined,
    );
    expect(states(r)).toMatchObject({ run: "cancelled", publish: "not allowed" });
    expect(r.next).toMatchObject({ kind: "start", command: "fetch" });
    expect(JSON.stringify(r)).not.toContain("publish DEMO-1");
  });

  it("REQ-WEB-12/AC5: a closed run is done", () => {
    const r = ticketStages(run({}, { checkpoints: cp("fetch"), data: { closed: { at: "x" } } }), undefined);
    expect(r.next.kind).toBe("done");
  });
});
