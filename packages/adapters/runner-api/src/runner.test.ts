import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalEvidenceStore } from "@qajitsu/adapter-evidence-local";
import {
  CaseResultFileSchema,
  PlanSchema,
  RateLimitConfigSchema,
  createEventLog,
  createTrafficPolicy,
  parseEventLines,
} from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { startShop } from "../../../../examples/demo-shop/api/server.mjs";
import { attemptExecutorContract } from "../../../../tests/contract/attempt-executor.contract.js";
import { executeAttempt, type AttemptInput } from "./attempt.js";
import { runCases } from "./run-cases.js";
import type { AttemptExecutor } from "./sandbox.js";
import { createPlaywrightTransport } from "./transport.js";

const plan = PlanSchema.parse({
  schema: 1,
  ticket: "DEMO-1",
  version: 1,
  ...JSON.parse(
    readFileSync(new URL("../../../../fixtures/plans/demo-1-draft.json", import.meta.url), "utf8"),
  ),
});
const specDir = fileURLToPath(new URL("../../../../fixtures/specs/demo-1/", import.meta.url));
const PASSWORD = "fictional-demo-password";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const inProcess: AttemptExecutor = async (input) => {
  const { transport, dispose } = await createPlaywrightTransport({ timeoutMs: 5000 });
  try {
    return await executeAttempt(input, transport);
  } finally {
    await dispose();
  }
};

attemptExecutorContract("in-process", () => inProcess);

const setup = async (flag?: string) => {
  const shop = await startShop({
    env: { DEMO_USER_PASSWORD: PASSWORD, ...(flag ? { [flag]: "1" } : {}) },
  });
  const run = await mkdtemp(join(tmpdir(), "qj-runner-"));
  cleanups.push(
    () => shop.close(),
    () => rm(run, { recursive: true, force: true }),
  );
  const tokens: string[] = [];
  const login = async () => {
    const res = (await (
      await fetch(`${shop.url}/auth/login`, {
        method: "POST",
        body: JSON.stringify({ username: "standard", password: PASSWORD }),
      })
    ).json()) as { token: string };
    tokens.push(res.token);
    return {
      accounts: { "user:standard": { authorization: `Bearer ${res.token}` } },
      secrets: [res.token, PASSWORD],
    };
  };
  const lines: string[] = [];
  return {
    shop,
    run,
    lines,
    tokens,
    options: {
      plan,
      evidence: createLocalEvidenceStore(join(run, "evidence")),
      resultsDir: join(run, "results"),
      baseUrl: shop.url,
      allowedOrigins: [shop.url],
      login,
      events: createEventLog({
        ticket: "DEMO-1",
        run: "r",
        write: (l) => lines.push(l),
        now: () => new Date(0),
        mask: (v) => v,
      }),
      now: () => new Date(0),
    },
  };
};

describe("API runner (REQ-EXEC-04, REQ-EXEC-08, REQ-EVD-01)", () => {
  it("REQ-EXEC-54/AC1: the run's cap on cases at once holds across lanes, and the attempt's limit has room for Retry-After", async () => {
    const { options } = await setup();
    let running = 0;
    let most = 0;
    const timeouts: number[] = [];
    const counting: typeof inProcess = async (input) => {
      running += 1;
      most = Math.max(most, running);
      timeouts.push(input.timeoutMs);
      await new Promise((r) => setTimeout(r, 30));
      running -= 1;
      return {
        caseId: input.caseId,
        attempt: input.attempt,
        outcome: "passed",
        steps: [],
        assertions: [],
        evidence: [],
      };
    };
    const traffic = createTrafficPolicy(
      RateLimitConfigSchema.parse({ parallel_cases: 1, retry_budget_s: 7 }),
      {
        now: () => Date.now(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      },
    );
    const lane = (caseId: string, dir: string) =>
      runCases({
        ...options,
        resultsDir: join(options.resultsDir, dir),
        timeoutMs: 1000,
        workers: 2,
        traffic,
        specs: new Map([[caseId, join(specDir, `${caseId}.spec.ts`)]]),
        executor: counting,
      });
    await Promise.all([lane("TC-01", "api"), lane("TC-02", "web")]);
    expect(most).toBe(1);
    expect(timeouts.every((t) => t >= 8000)).toBe(true);
  });

  it("REQ-EXEC-04/AC1 + REQ-EVD-01/AC1+AC2: runs specs on Playwright APIRequestContext and stores masked evidence per call", async () => {
    const { run, tokens, options, lines } = await setup();
    const specs = new Map([
      ["TC-01", join(specDir, "TC-01.spec.ts")],
      ["TC-02", join(specDir, "TC-02.spec.ts")],
    ]);
    const results = await runCases({ ...options, specs, executor: inProcess });
    expect(results.get("TC-01")?.attempts.map((a) => a.outcome)).toEqual(["passed"]);
    expect(results.get("TC-02")?.attempts.map((a) => a.outcome)).toEqual(["passed"]);
    const file = CaseResultFileSchema.parse(
      JSON.parse(await readFile(join(run, "results", "TC-01.json"), "utf8")),
    );
    expect(file.attempts[0]?.evidence).toEqual(["TC-01/attempt-1/S1-01.json", "TC-01/attempt-1/S1-02.json"]);
    const call = await readFile(join(run, "evidence", "TC-01/attempt-1/S1-02.json"), "utf8");
    expect(call).toContain('"total": 1.01');
    expect(call).toContain("curl -X GET");
    expect(tokens).toHaveLength(2);
    for (const token of tokens) expect(call).not.toContain(token);
    const manifest = JSON.parse(await readFile(join(run, "evidence", "manifest.json"), "utf8")) as unknown[];
    expect(manifest).toHaveLength(5);
    expect(parseEventLines(lines.join("")).events.map((e) => e.event)).toContain("verify");
  });

  it("REQ-GEN-07/AC3 + INV-4: a pinned spec that is not the checked file never runs; one that changes during the attempt fails it", async () => {
    const { options, run } = await setup();
    const original = await readFile(join(specDir, "TC-01.spec.ts"));
    const file = join(run, "TC-01.spec.ts");
    await writeFile(file, original);
    const pinned = createHash("sha256").update(original).digest("hex");
    // Swapped after the check: the attempt is an error and the code is not executed.
    await writeFile(file, `${original.toString("utf8")}\n// swapped\n`);
    let executed = 0;
    const counting: AttemptExecutor = async (input) => {
      executed += 1;
      return inProcess(input);
    };
    const swapped = await runCases({
      ...options,
      specs: new Map([["TC-01", file]]),
      executor: counting,
      specPin: (f) => (f === file ? pinned : undefined),
    });
    // Every attempt, retries included, is an error; none executed the swapped code.
    expect(new Set(swapped.get("TC-01")?.attempts.map((a) => a.outcome))).toEqual(new Set(["error"]));
    expect(swapped.get("TC-01")?.attempts[0]?.error).toContain("changed after it was checked");
    expect(executed).toBe(0);
    // Changed while the attempt runs (a run of its own): the attempt is an error, whatever it observed.
    const second = await setup();
    await writeFile(file, original);
    const during: AttemptExecutor = async (input) => {
      const r = await inProcess(input);
      await writeFile(file, `${original.toString("utf8")}\n// changed during the attempt\n`);
      return r;
    };
    const changed = await runCases({
      ...second.options,
      specs: new Map([["TC-01", file]]),
      executor: during,
      specPin: (f) => (f === file ? pinned : undefined),
    });
    expect(changed.get("TC-01")?.attempts[0]?.outcome).toBe("error");
    expect(changed.get("TC-01")?.attempts[0]?.error).toContain("changed while the attempt ran");
  });

  it("REQ-WEB-05/AC7: a run of several cases holds before each case; a stop leaves the case not run, never passed", async () => {
    const { options } = await setup();
    const asked: string[] = [];
    const results = await runCases({
      ...options,
      specs: new Map([
        ["TC-01", join(specDir, "TC-01.spec.ts")],
        ["TC-02", join(specDir, "TC-02.spec.ts")],
      ]),
      executor: inProcess,
      beforeCase: (caseId) => {
        asked.push(caseId);
        return Promise.resolve(caseId === "TC-02" ? "stop" : "continue");
      },
    });
    expect(asked).toEqual(["TC-01", "TC-02"]);
    expect(results.get("TC-01")?.attempts.map((a) => a.outcome)).toEqual(["passed"]);
    expect(results.get("TC-02")?.attempts.map((a) => a.outcome)).toEqual(["skipped"]);
    expect(results.get("TC-02")?.attempts[0]?.error).toContain("held");
  });

  it("REQ-WEB-05/AC2: a page request carries the step it happened in and is marked page; output goes to its case", async () => {
    const { options } = await setup();
    const calls: [string, unknown][] = [];
    const printed: [string, string][] = [];
    const executor: AttemptExecutor = async (input) => {
      input.progress?.request?.({ method: "GET", url: "/", status: 200, durationMs: 3 });
      input.progress?.step("S2");
      input.progress?.request?.({ method: "POST", url: "/api/cart", status: 0, durationMs: 0 });
      input.progress?.output?.("printed");
      return inProcess(input);
    };
    await runCases({
      ...options,
      specs: new Map([["TC-01", join(specDir, "TC-01.spec.ts")]]),
      executor,
      onCall: (caseId, call) => calls.push([caseId, call]),
      onOutput: (caseId, text) => printed.push([caseId, text]),
    });
    expect(calls.slice(0, 2)).toEqual([
      ["TC-01", { stepId: "", kind: "page", method: "GET", url: "/", status: 200, durationMs: 3 }],
      ["TC-01", { stepId: "S2", kind: "page", method: "POST", url: "/api/cart", status: 0, durationMs: 0 }],
    ]);
    expect(printed).toEqual([["TC-01", "printed"]]);
  });

  it("REQ-EXEC-16/AC3+AC4: pauses before every step without counting the wait; stopping errors the case", async () => {
    const { options } = await setup();
    const seen: string[] = [];
    const slow = await runCases({
      ...options,
      timeoutMs: 3000,
      specs: new Map([["TC-02", join(specDir, "TC-02.spec.ts")]]),
      executor: inProcess,
      pause: async (step) => {
        seen.push(`${step.caseId} ${step.stepId}: ${step.action}`);
        // Longer than the case limit in total: paused time must not count.
        await new Promise((r) => setTimeout(r, 1800));
        return "continue";
      },
    });
    expect(seen).toEqual([
      `TC-02 S1: ${plan.cases[1]?.steps[0]?.action ?? ""}`,
      `TC-02 S2: ${plan.cases[1]?.steps[1]?.action ?? ""}`,
    ]);
    expect(slow.get("TC-02")?.attempts.map((a) => a.outcome)).toEqual(["passed"]);

    const { options: again } = await setup();
    const stopped = await runCases({
      ...again,
      retries: 0,
      specs: new Map([["TC-02", join(specDir, "TC-02.spec.ts")]]),
      executor: inProcess,
      pause: (step) => Promise.resolve(step.stepId === "S2" ? "stop" : "continue"),
    });
    expect(stopped.get("TC-02")?.attempts).toEqual([
      expect.objectContaining({
        outcome: "error",
        error: expect.stringContaining("stopped by the tester before S2") as unknown,
      }),
    ]);
  }, 30_000);

  it("REQ-NFR-04: the seeded rounding bug makes the assertion fail; every attempt is kept (REQ-EXEC-08/AC3)", async () => {
    const { options } = await setup("BUG_CART_TOTAL_ROUNDING");
    const results = await runCases({
      ...options,
      specs: new Map([["TC-01", join(specDir, "TC-01.spec.ts")]]),
      executor: inProcess,
    });
    const attempts = results.get("TC-01")?.attempts ?? [];
    expect(attempts.map((a) => a.outcome)).toEqual(["failed", "failed"]);
    expect(attempts[0]?.assertions.find((a) => a.field === "fields.total")).toMatchObject({
      expected: 1.01,
      actual: 1.02,
      pass: false,
    });
    expect(results.get("TC-02")?.attempts).toEqual([expect.objectContaining({ outcome: "skipped" })]);
  });

  it("REQ-EXEC-08/AC1+AC2: a retry that passes is recorded as a second attempt (FLAKY is decided by the verifier)", async () => {
    const { options } = await setup();
    let calls = 0;
    const flaky: AttemptExecutor = async (input) => {
      calls += 1;
      const record = await inProcess(input);
      return calls === 1
        ? { ...record, outcome: "failed", assertions: record.assertions.map((a) => ({ ...a, pass: false })) }
        : record;
    };
    const results = await runCases({
      ...options,
      specs: new Map([["TC-01", join(specDir, "TC-01.spec.ts")]]),
      executor: flaky,
      retries: 1,
    });
    expect(results.get("TC-01")?.attempts.map((a) => a.outcome)).toEqual(["failed", "passed"]);
  });

  it("a spec that exports the wrong case or no run function errors instead of passing", async () => {
    const { run, options } = await setup();
    const wrong = join(run, "TC-01.spec.ts");
    await writeFile(wrong, 'export const caseId = "TC-02";\nexport async function run() {}\n');
    const input: AttemptInput = {
      ...options,
      ...(await options.login()),
      specFile: wrong,
      caseId: "TC-01",
      attempt: 1,
      timeoutMs: 1000,
    };
    expect(await inProcess(input)).toMatchObject({
      outcome: "error",
      error: expect.stringContaining("expected TC-01") as unknown,
    });
    const norun = join(run, "TC-02.spec.ts");
    await writeFile(norun, 'export const caseId = "TC-02";\n');
    expect(await inProcess({ ...input, specFile: norun, caseId: "TC-02" })).toMatchObject({
      outcome: "error",
    });
    const hang = join(run, "hang.spec.ts");
    await writeFile(
      hang,
      'export const caseId = "TC-01";\nexport function run() { return new Promise(() => {}); }\n',
    );
    expect(await inProcess({ ...input, specFile: hang, timeoutMs: 50 })).toMatchObject({
      outcome: "error",
      error: expect.stringContaining("timed out") as unknown,
    });
  });

  it("invariant 2: results are never overwritten", async () => {
    const { options } = await setup();
    const specs = new Map([["TC-01", join(specDir, "TC-01.spec.ts")]]);
    await runCases({ ...options, specs, executor: inProcess });
    await expect(runCases({ ...options, specs, executor: inProcess })).rejects.toThrow();
  });

  it("a failed login makes the attempt an error (BLOCKED), never a pass", async () => {
    const { options } = await setup();
    const results = await runCases({
      ...options,
      login: () => Promise.reject(new Error("401")),
      specs: new Map([["TC-01", join(specDir, "TC-01.spec.ts")]]),
      executor: inProcess,
      retries: 0,
    });
    expect(results.get("TC-01")?.attempts).toEqual([
      expect.objectContaining({ outcome: "error", error: "login failed: 401" }),
    ]);
  });

  it("REQ-ENV-09/AC2+AC5 + REQ-EXEC-19/AC4: each attempt gets its accounts, gives them back, and the journal names the lane and pool member", async () => {
    const { options, lines } = await setup("BUG_CART_TOTAL_ROUNDING");
    const contexts: unknown[] = [];
    let released = 0;
    const results = await runCases({
      ...options,
      lane: "web",
      login: async (context) => {
        contexts.push(context);
        return {
          ...(await options.login()),
          leased: { "user:standard": "user:standard#2" },
          release: () => (released += 1),
        };
      },
      specs: new Map([["TC-01", join(specDir, "TC-01.spec.ts")]]),
      executor: inProcess,
      retries: 1,
    });
    const attempts = results.get("TC-01")?.attempts.length ?? 0;
    expect(attempts).toBe(2);
    expect(released).toBe(attempts);
    expect(contexts).toEqual([
      { caseId: "TC-01", attempt: 1, specFile: join(specDir, "TC-01.spec.ts"), lane: "web" },
      { caseId: "TC-01", attempt: 2, specFile: join(specDir, "TC-01.spec.ts"), lane: "web" },
    ]);
    const { events } = parseEventLines(lines.join(""));
    expect(events.filter((e) => e.event === "case.accounts").map((e) => e.details)).toEqual([
      { caseId: "TC-01", attempt: 1, lane: "web", accounts: { "user:standard": "user:standard#2" } },
      { caseId: "TC-01", attempt: 2, lane: "web", accounts: { "user:standard": "user:standard#2" } },
    ]);
    expect(events.find((e) => e.event === "case.attempt.start")?.details).toMatchObject({ lane: "web" });
    // The user name never reaches the journal.
    expect(lines.join("\n")).not.toContain("standard@");
  });

  it("REQ-ENV-09/AC2: the accounts go back also when the attempt throws", async () => {
    const { options } = await setup();
    let released = 0;
    const results = await runCases({
      ...options,
      login: async () => ({ ...(await options.login()), release: () => (released += 1) }),
      specs: new Map([["TC-01", join(specDir, "TC-01.spec.ts")]]),
      executor: () => Promise.reject(new Error("sandbox died")),
      retries: 0,
    });
    // A dead sandbox is the case's error (BLOCKED with the reason); the run goes on and every case keeps its record.
    expect(results.get("TC-01")?.attempts[0]).toMatchObject({ outcome: "error", error: "sandbox died" });
    expect(released).toBe(1);
  });
});
