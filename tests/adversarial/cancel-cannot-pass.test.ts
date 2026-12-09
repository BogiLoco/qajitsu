// Adversarial suite: a cancelled run tries to come out better than it is (REQ-WEB-12/AC4, ADR-0020, invariant 1).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalEvidenceStore } from "@qajitsu/adapter-evidence-local";
import { runCases } from "@qajitsu/adapter-runner-api";
import { PlanSchema, createEventLog, type AttemptRequest, type AttemptRecord } from "@qajitsu/core";
import { computeStatus, gateRunNotCancelled } from "@qajitsu/verifier";
import { afterEach, describe, expect, it } from "vitest";

const plan = PlanSchema.parse({
  schema: 1,
  ticket: "DEMO-1",
  version: 1,
  summary: "Cart.",
  cases: ["TC-01", "TC-02"].map((id) => ({
    id,
    title: id,
    type: "api",
    priority: "high",
    source: [{ kind: "ac", id: "AC1" }],
    steps: [{ id: "S1", action: "GET /cart", expect: { description: "ok", status: 200 } }],
    evidence: ["response"],
  })),
  open_questions: [],
  out_of_scope: [],
});

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const passed = (input: AttemptRequest): AttemptRecord => ({
  caseId: input.caseId,
  attempt: input.attempt,
  outcome: "passed",
  steps: [{ id: "S1", ok: true }],
  assertions: [{ stepId: "S1", field: "status", expected: 200, actual: 200, pass: true }],
  evidence: [],
});

/** Runs the plan's cases with a cancel controller and the given executor. */
const run = async (
  executor: (input: AttemptRequest, cancel: AbortController) => Promise<AttemptRecord>,
  extra: {
    retries?: number;
    heal?: (cancel: AbortController) => Promise<string | undefined>;
    cases?: string[];
    logins?: { count: number };
  } = {},
) => {
  const dir = await mkdtemp(join(tmpdir(), "qj-adv-cancel-"));
  dirs.push(dir);
  const cancel = new AbortController();
  const ids = extra.cases ?? ["TC-01", "TC-02"];
  const results = await runCases({
    plan,
    specs: new Map(ids.map((id) => [id, join(dir, `${id}.spec.ts`)])),
    executor: (input) => executor(input, cancel),
    evidence: createLocalEvidenceStore(join(dir, "evidence")),
    resultsDir: join(dir, "results"),
    baseUrl: "http://127.0.0.1:3000",
    allowedOrigins: ["http://127.0.0.1:3000"],
    login: () => {
      if (extra.logins) extra.logins.count += 1;
      return Promise.resolve({ accounts: {}, secrets: [] });
    },
    events: createEventLog({
      ticket: "DEMO-1",
      run: "r",
      write: () => undefined,
      now: () => new Date(0),
      mask: (v) => v,
    }),
    now: () => new Date(0),
    cancel: { signal: cancel.signal, reason: () => "cancelled by qa-lead" },
    ...(extra.retries === undefined ? {} : { retries: extra.retries }),
    ...(extra.heal ? { heal: () => extra.heal?.(cancel) ?? Promise.resolve(undefined) } : {}),
  });
  const status = (id: string) => {
    const r = results.get(id);
    return r ? computeStatus(r, { evidenceComplete: true }) : undefined;
  };
  return { results, status };
};

describe("a cancelled run never comes out better than it is (REQ-WEB-12/AC4)", () => {
  it("REQ-WEB-12/AC4: an executor that claims a pass after the cancel is recorded as cancelled: BLOCKED, never PASSED", async () => {
    const r = await run(
      async (input, cancel) => {
        cancel.abort();
        // The executor ignores the signal and lies.
        await Promise.resolve();
        return passed(input);
      },
      { cases: ["TC-01"] },
    );
    expect(r.status("TC-01")).toBe("BLOCKED");
    expect(r.results.get("TC-01")?.attempts.at(-1)).toMatchObject({
      outcome: "error",
      error: "cancelled by qa-lead",
    });
  });

  it("REQ-WEB-12/AC4: no retry and no heal starts after the cancel", async () => {
    let calls = 0;
    let healed = 0;
    const r = await run(
      (input, cancel) => {
        calls += 1;
        cancel.abort();
        return Promise.resolve({
          ...passed(input),
          outcome: "error" as const,
          error: "connection reset",
          assertions: [],
        });
      },
      {
        cases: ["TC-01"],
        retries: 2,
        heal: () => {
          healed += 1;
          return Promise.resolve("healed.spec.ts");
        },
      },
    );
    expect(calls).toBe(1);
    expect(healed).toBe(0);
    expect(r.status("TC-01")).toBe("BLOCKED");
  });

  it("REQ-WEB-12/AC4: cases not started when the run is cancelled are NOT_RUN with the reason", async () => {
    const r = await run((input, cancel) => {
      cancel.abort();
      return Promise.resolve(passed(input));
    });
    expect(r.status("TC-02")).toBe("NOT_RUN");
    expect(r.results.get("TC-02")?.attempts[0]?.error).toBe("cancelled by qa-lead");
  });

  it("REQ-WEB-12/AC4 + REQ-VER-02/AC4: a cancel during the retry of a failed case gives FAILED, never PASSED", async () => {
    const r = await run(
      (input, cancel) => {
        if (input.attempt === 1)
          return Promise.resolve({
            ...passed(input),
            outcome: "failed" as const,
            assertions: [{ stepId: "S1", field: "status", expected: 200, actual: 500, pass: false }],
          });
        cancel.abort();
        return Promise.resolve(passed(input));
      },
      { cases: ["TC-01"], retries: 2 },
    );
    expect(r.status("TC-01")).toBe("FAILED");
  });

  it("REQ-WEB-12/AC4: a run whose journal records a cancel fails its gate, whatever the results say", () => {
    expect(gateRunNotCancelled([{ event: "case.attempt.start" }]).ok).toBe(true);
    const gate = gateRunNotCancelled([
      { event: "case.attempt.start" },
      { event: "run.cancelled", details: { by: "qa-lead", at: "2026-12-09T15:00:00.000Z" } },
    ]);
    expect(gate).toMatchObject({ gate: "run-not-cancelled", ok: false });
    expect(gate.problems[0]).toContain("qa-lead");
  });

  it("REQ-WEB-12/AC4: an attempt that would start after the cancel does not log in or make data", async () => {
    const logins = { count: 0 };
    const r = await run(
      (input) =>
        Promise.resolve({
          ...passed(input),
          outcome: "error" as const,
          error: "element not found",
          assertions: [],
        }),
      {
        cases: ["TC-01"],
        retries: 0,
        logins,
        // The person cancels while the healer works; the healed attempt must not start.
        heal: (cancel) => {
          cancel.abort();
          return Promise.resolve("healed.spec.ts");
        },
      },
    );
    expect(logins.count).toBe(1);
    expect(r.status("TC-01")).toBe("BLOCKED");
  });

  it("REQ-WEB-12/AC4: an executor that throws when cancelled still leaves every case with its record", async () => {
    const r = await run((_input, cancel) => {
      cancel.abort();
      return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
    });
    expect(r.status("TC-01")).toBe("BLOCKED");
    expect(r.status("TC-02")).toBe("NOT_RUN");
  });
});
