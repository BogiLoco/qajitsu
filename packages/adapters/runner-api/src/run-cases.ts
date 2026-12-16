import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type TrafficPolicy,
  type AttemptRequest,
  type NetworkAnalysis,
  NETWORK_ANALYSIS_FILE,
  NetworkAnalysisSchema,
  CaseResultFileSchema,
  sha256,
  type CaseResultFile,
  type EventLog,
  type EvidenceStore,
  type ManualPrompter,
  type StepPause,
  type VisualCheck,
  type CaseMessages,
  type Lane,
  type Plan,
  type TestDataProvider,
  type TestDataRecord,
} from "@qajitsu/core";
import { createMasker, type AttemptRecord } from "@qajitsu/steps";
import type { AttemptInput } from "./attempt.js";
import type { ContractValidator } from "./openapi.js";
import type { AttemptExecutor } from "./sandbox.js";

/** What an attempt logs in for. */
export interface LoginContext {
  readonly caseId: string;
  readonly attempt: number;
  readonly specFile: string;
  readonly lane: Lane;
}

/** Settings of one execution. */
export interface RunCasesOptions {
  readonly plan: Plan;
  /** Spec file per case id, already filtered to approved cases (REQ-PLAN-06/AC4). */
  readonly specs: ReadonlyMap<string, string>;
  readonly executor: AttemptExecutor;
  readonly evidence: EvidenceStore;
  readonly resultsDir: string;
  readonly baseUrl: string;
  readonly allowedOrigins: readonly string[];
  /**
   * Logs in the accounts of one attempt. Called per attempt, so retries never share session state (carts, tokens)
   * with the attempt before them (REQ-EXEC-08, REQ-CFG-07/AC2). With account pools it hands the attempt its own
   * accounts (`leased`, journal labels) and `release` gives them back when the attempt ends (REQ-ENV-09).
   */
  readonly login: (context: LoginContext) => Promise<{
    readonly accounts: AttemptInput["accounts"];
    readonly secrets: readonly string[];
    readonly sessions?: Readonly<Record<string, string>>;
    readonly browserStates?: AttemptInput["browserStates"];
    readonly credential?: AttemptInput["credential"];
    readonly leased?: Readonly<Record<string, string>>;
    readonly release?: () => void;
  }>;
  /** The lane these cases run in (REQ-EXEC-19); recorded with their journal events. */
  readonly lane?: Lane;
  /** Retries after a failed or errored attempt (REQ-EXEC-08/AC1, default 1). */
  readonly retries?: number;
  readonly timeoutMs?: number;
  readonly events: EventLog;
  readonly now: () => Date;
  /**
   * Healer for cases that could not run (selector or wait errors): returns a healed spec, or undefined.
   * Called at most twice per case; healed attempts are marked and never yield PASSED (REQ-EXEC-09).
   */
  readonly heal?: (
    caseId: string,
    specFile: string,
    failed: AttemptRecord,
    healAttempt: number,
  ) => Promise<string | undefined>;
  /** Cases running at the same time (REQ-EXEC-10/AC1, default 1). */
  readonly workers?: number;
  /**
   * The SHA-256 a spec file must have, when the orchestrator checked its bytes before (REQ-GEN-07/AC3): a file that is
   * not those bytes at the start of an attempt is never executed, and one that changes while the attempt runs ends it
   * as an error, so a spec swapped after its check cannot pass (invariant 4).
   */
  readonly specPin?: ((specFile: string) => string | undefined) | undefined;
  /** Asks a person at manual steps (REQ-EXEC-11); without it manual steps end the attempt as an error. */
  readonly manual?: ManualPrompter | undefined;
  /** How long one manual step may wait for its answer (default 15 minutes). */
  readonly manualTimeoutMs?: number;
  /** Checked before each case; a reason leaves the case NOT_RUN with it (REQ-PLAN-08/AC3, a time budget). */
  readonly stopReason?: (() => string | undefined) | undefined;
  /**
   * A person's cancel (REQ-WEB-12/AC4, ADR-0020): cases not started are NOT_RUN with the reason, the attempt in progress
   * is aborted and recorded as an error with the reason whatever its executor returns, and no retry or heal starts.
   */
  readonly cancel?: { readonly signal: AbortSignal; readonly reason: () => string } | undefined;
  /** Baselines and image comparison of this run's variant (REQ-EXEC-12). */
  readonly visual?: VisualCheck | undefined;
  /** Pause before every step for a person watching (REQ-EXEC-16/AC3). */
  readonly pause?: StepPause | undefined;
  /**
   * Asked before each case starts (REQ-WEB-05/AC7: step controls of a run of several cases): it may hold the run there,
   * never inside a case. "stop" (a cancel, or a hold that ran out) leaves the case not run, never PASSED.
   */
  readonly beforeCase?: ((caseId: string) => Promise<"continue" | "stop">) | undefined;
  /** Live screenshots for a person watching (REQ-OBS-09); never evidence. */
  readonly onScreenshot?: ((caseId: string, stepId: string, png: Uint8Array) => void) | undefined;
  /** Live frames of a case's main page, masked (REQ-WEB-05/AC6); never evidence. */
  readonly onFrame?: ((caseId: string, png: Uint8Array) => void) | undefined;
  /** API calls of a case as they return, masked (REQ-WEB-05/AC2); never evidence. */
  readonly onCall?:
    | ((
        caseId: string,
        call: {
          readonly stepId: string;
          readonly method: string;
          readonly url: string;
          readonly status: number;
          readonly durationMs: number;
          /** `page` for a request of the case's browser (REQ-WEB-05/AC2); an API call has none. */
          readonly kind?: "page";
        },
      ) => void)
    | undefined;
  /** What a case's sandbox printed, masked, as it came (REQ-WEB-05/AC2); never evidence. */
  readonly onOutput?: ((caseId: string, text: string) => void) | undefined;
  /** Locale and time zone of a locale run (REQ-EXEC-14); `plan` must be resolved for it. */
  readonly locale?: { readonly name: string; readonly timezone: string } | undefined;
  /** Prefix of evidence paths, e.g. `matrix/firefox-mobile/` for a browser combination (REQ-EXEC-13). */
  readonly evidencePrefix?: string;
  /** The message inbox of a case (REQ-ENV-08), created on first use and shared by its attempts. */
  readonly messages?: ((caseId: string) => CaseMessages) | undefined;
  /** Files of `.qa/fixtures/` for uploads (REQ-EXEC-38/AC1). */
  readonly fixture?: ((path: string) => Promise<Uint8Array>) | undefined;
  /** Text of downloaded PDF and XLSX files (REQ-EXEC-38/AC2). */
  readonly extractText?: ((name: string, data: Uint8Array) => Promise<string | undefined>) | undefined;
  /** The application's test hook (REQ-EXEC-56/AC2). */
  readonly testStateHook?: string | undefined;
  /** OpenAPI contract of the application; responses that violate it fail the step (REQ-EXEC-04/AC2). */
  readonly contract?: ContractValidator | undefined;
  /** Creates and removes the records cases need (REQ-EXEC-53); without it a case with `test_data` is BLOCKED. */
  readonly testData?: TestDataProvider | undefined;
  /** Marker of the run, e.g. `qj-DEMO-17-<run id>`; each attempt's records get `<marker>-<case>-a<attempt>`. */
  readonly marker?: string | undefined;
  /** Keeps the created records after the case for debugging (`qj run --keep`). */
  readonly keepTestData?: boolean | undefined;
  /** The run's limits for a shared environment (REQ-EXEC-54): one policy for every lane of the run. */
  readonly traffic?: TrafficPolicy | undefined;
  /** REQ-EVD-09/AC3+AC4: whether web attempts keep the page's JSON bodies, and the traffic budget per step. */
  readonly network?: AttemptRequest["network"] | undefined;
  /**
   * Checks an attempt after it ran, like the OpenAPI contract: it may add failed assertions or make the attempt an error
   * (the GraphQL schema, REQ-EXEC-48), never a passing assertion (invariant 1).
   */
  readonly checkAttempt?: ((record: AttemptRecord) => AttemptRecord | Promise<AttemptRecord>) | undefined;
}

/**
 * Adds a failed assertion for every recorded response that violates the contract. Passing contract
 * checks are not added: they must never count as the `verify()` a PASSED case needs.
 */
export function applyContract(record: AttemptRecord, contract: ContractValidator | undefined): AttemptRecord {
  if (!contract) return record;
  const violations = record.evidence.flatMap((item) => {
    try {
      const call = JSON.parse(typeof item.content === "string" ? item.content : "") as {
        method?: string;
        url?: string;
        response?: { status?: number; body?: unknown };
      };
      if (!call.method || !call.url || typeof call.response?.status !== "number") return [];
      const problems = contract.check(call.method, call.url, call.response.status, call.response.body) ?? [];
      return problems.map((p) => ({
        stepId: item.stepId,
        field: "openapi",
        expected: "response matches the OpenAPI document",
        actual: p,
        pass: false,
      }));
    } catch {
      return [];
    }
  });
  if (violations.length === 0) return record;
  return { ...record, outcome: "failed", assertions: [...record.assertions, ...violations] };
}

/**
 * Checks the JSON bodies a web page received against the API description of the analysed commit (REQ-EVD-09/AC3):
 * the violations are added to the attempt's `network-analysis.json` as observations, each with its HAR entry. The
 * attempt's outcome and assertions stay as they are (invariant 1): this is what the page saw, not what the plan checks.
 *
 * @param record - The attempt with its evidence.
 * @param contract - The OpenAPI validator, when the project has a description.
 */
export function checkUiContract(
  record: AttemptRecord,
  contract: ContractValidator | undefined,
): AttemptRecord {
  if (!contract) return record;
  const at = record.evidence.findIndex(
    (e) => e.name === NETWORK_ANALYSIS_FILE && typeof e.content === "string",
  );
  const item = record.evidence[at];
  if (!item || typeof item.content !== "string") return record;
  let analysis: NetworkAnalysis;
  try {
    const parsed = NetworkAnalysisSchema.safeParse(JSON.parse(item.content));
    if (!parsed.success) return record;
    analysis = parsed.data;
  } catch {
    return record;
  }
  const contractFindings = analysis.bodies.flatMap((b) => {
    let url: string;
    try {
      // The page's own requests are recorded as paths; the validator reads the path of a full URL.
      url = new URL(b.url, "http://app.invalid").toString();
    } catch {
      return [];
    }
    return (contract.check(b.method, url, b.status, b.body) ?? []).map((problem) => ({
      stepId: b.stepId,
      method: b.method,
      url: b.url,
      ...(b.har === undefined ? {} : { har: b.har }),
      status: b.status,
      problem: problem.slice(0, 500),
    }));
  });
  if (contractFindings.length === 0) return record;
  const evidence = [...record.evidence];
  evidence[at] = {
    ...item,
    content: `${JSON.stringify({ ...analysis, contract: contractFindings.slice(0, 200) }, null, 2)}\n`,
  };
  return { ...record, evidence };
}

type Attempt = CaseResultFile["attempts"][number];

/**
 * Executes approved cases and writes `results/<case>.json` plus evidence for every attempt
 * (REQ-EXEC-04, REQ-EXEC-08, REQ-EVD-01/AC3). Cases without a spec get a `skipped` attempt (NOT_RUN).
 * Up to `workers` cases run at the same time (REQ-EXEC-10). Statuses are not decided here: the
 * verifier computes them from these files (invariant 1).
 *
 * @returns The results per case id.
 */
export async function runCases(options: RunCasesOptions): Promise<Map<string, CaseResultFile>> {
  const retries = options.retries ?? 1;
  await mkdir(options.resultsDir, { recursive: true });
  const actor = { kind: "runner", name: "api" } as const;

  const manualCount = (caseId: string): number =>
    options.plan.cases.find((c) => c.id === caseId)?.steps.filter((st) => st.manual === true).length ?? 0;

  /** Message steps wait for their message (REQ-ENV-08): the attempt's time limit grows by those waits. */
  const messageWaitMs = (caseId: string): number => {
    const service = options.messages?.(caseId);
    return (options.plan.cases.find((c) => c.id === caseId)?.steps ?? []).reduce(
      (ms, st) =>
        st.expect.message ? ms + (st.expect.message.within_s ?? (service?.timeoutMs ?? 0) / 1000) * 1000 : ms,
      0,
    );
  };

  /**
   * Creates the case's records for one attempt (REQ-EXEC-53/AC1..AC4). On a record that cannot be made, what was made is
   * removed and the reason returned, so the attempt ends before any step (BLOCKED). `finish` removes the records in
   * reverse order (once), unless the run keeps them, and returns the masked evidence of what was created and removed;
   * a failed removal is a warning in the journal, never a status.
   */
  const prepareTestData = async (
    caseId: string,
    attempt: number,
    secrets: readonly string[],
  ): Promise<
    | { readonly error: string }
    | {
        readonly created: readonly TestDataRecord[];
        readonly finish: () => Promise<AttemptRecord["evidence"][number] | undefined>;
      }
  > => {
    const wanted = options.plan.cases.find((c) => c.id === caseId)?.test_data ?? [];
    const none = { created: [], finish: () => Promise.resolve(undefined) };
    if (wanted.length === 0) return none;
    const masker = createMasker({ secrets });
    const provider = options.testData;
    if (!provider)
      return {
        error: `the plan needs test data (${wanted.map((d) => d.name).join(", ")}) but the project configures no test_data`,
      };
    const marker = `${options.marker ?? "qj"}-${caseId}-a${String(attempt)}`;
    const created: TestDataRecord[] = [];
    const removed: string[] = [];
    const removeAll = async (): Promise<void> => {
      for (const r of [...created].reverse())
        try {
          await provider.remove(r, marker);
          removed.push(r.name);
        } catch (error) {
          options.events.emit("run", actor, "test_data.remove_failed", {
            caseId,
            attempt,
            name: r.name,
            kind: r.kind,
            id: r.id,
            marker,
            reason: masker.maskText(error instanceof Error ? error.message : String(error)).slice(0, 300),
          });
        }
    };
    for (const d of wanted)
      try {
        created.push(await provider.create({ name: d.name, kind: d.kind, with: d.with, marker }));
      } catch (error) {
        await removeAll();
        return {
          error: masker.maskText(
            `test data ${d.name} (${d.kind}) could not be created: ${error instanceof Error ? error.message : String(error)}`,
          ),
        };
      }
    options.events.emit("run", actor, "test_data.created", {
      caseId,
      attempt,
      marker,
      records: created.map((r) => ({ name: r.name, kind: r.kind, id: r.id })),
    });
    let finished: Promise<AttemptRecord["evidence"][number]> | undefined;
    return {
      created,
      finish: () =>
        (finished ??= (async () => {
          if (options.keepTestData !== true) await removeAll();
          return {
            stepId: "case",
            kind: "log" as const,
            name: "test-data.json",
            content: `${JSON.stringify(
              {
                marker,
                created: created.map((r) => ({
                  name: r.name,
                  kind: r.kind,
                  id: r.id,
                  record: masker.maskJson(r.record),
                })),
                removed,
                kept: options.keepTestData === true ? created.map((r) => r.name) : [],
              },
              null,
              2,
            )}\n`,
          };
        })()),
    };
  };

  const cancelled = (): boolean => options.cancel?.signal.aborted === true;
  const runAttempt = async (
    caseId: string,
    spec: string,
    attempt: number,
    healed: boolean,
  ): Promise<{ entry: Attempt; record?: AttemptRecord }> => {
    // REQ-WEB-12/AC4: an attempt that would start after a cancel does not log in or make test data.
    if (cancelled() && options.cancel)
      return {
        entry: {
          attempt,
          outcome: "error",
          assertions: [],
          error: options.cancel.reason(),
          steps: [],
          evidence: [],
        },
      };
    const started = options.now();
    // REQ-PUB-08/AC2: which spec ran is recorded by the runner, so only that exact code can be promoted.
    const specSha256 = await readFile(spec).then(
      (bytes) => sha256(bytes),
      () => undefined,
    );
    const pin = options.specPin?.(spec);
    if (pin !== undefined && specSha256 !== pin)
      return {
        entry: {
          attempt,
          outcome: "error",
          assertions: [],
          error: `the spec changed after it was checked (expected sha256 ${pin.slice(0, 16)}…); it was not run`,
          steps: [],
          evidence: [],
        },
      };
    const lane = options.lane ?? "api";
    options.events.emit("run", actor, "case.attempt.start", {
      caseId,
      attempt,
      lane,
      healed,
      ...(specSha256 === undefined ? {} : { specSha256 }),
    });
    let session;
    try {
      session = await options.login({ caseId, attempt, specFile: spec, lane });
    } catch (error) {
      return {
        entry: {
          attempt,
          outcome: "error",
          assertions: [],
          error: `login failed: ${error instanceof Error ? error.message : String(error)}`,
          steps: [],
          evidence: [],
        },
      };
    }
    if (session.leased && Object.keys(session.leased).length > 0)
      options.events.emit("run", actor, "case.accounts", { caseId, attempt, lane, accounts: session.leased });
    const release = session.release;
    // REQ-EXEC-53: the records the case needs, made for this attempt under its own marker before any step.
    const data = await prepareTestData(caseId, attempt, session.secrets);
    if ("error" in data) {
      release?.();
      return {
        entry: { attempt, outcome: "error", assertions: [], error: data.error, steps: [], evidence: [] },
      };
    }
    // The step a browser request belongs to, for the live view (REQ-WEB-05/AC2): requests before the first step have none.
    let currentStep = "";
    const executed = await options
      .executor({
        specFile: spec,
        caseId,
        attempt,
        plan: options.plan,
        baseUrl: options.baseUrl,
        allowedOrigins: options.allowedOrigins,
        accounts: session.accounts,
        secrets: session.secrets,
        ...(session.sessions ? { sessions: session.sessions } : {}),
        ...(session.browserStates ? { browserStates: session.browserStates } : {}),
        ...(session.credential ? { credential: session.credential } : {}),
        // A case with manual steps waits for people: its time limit grows by their answer time (REQ-EXEC-11).
        timeoutMs:
          (options.timeoutMs ?? 60_000) +
          manualCount(caseId) * (options.manualTimeoutMs ?? 900_000) +
          messageWaitMs(caseId) +
          // REQ-EXEC-46: the plan's waits fit in the limit wherever the attempt runs.
          (options.plan.cases.find((c) => c.id === caseId)?.steps ?? []).reduce(
            (ms, st) => ms + (st.wait ? st.wait.timeout_s * 1000 : 0),
            0,
          ) +
          // REQ-EXEC-54: waiting out Retry-After fits in the limit too.
          (options.traffic?.retryBudgetMs ?? 0),
        ...(options.traffic ? { traffic: options.traffic } : {}),
        ...(options.network ? { network: options.network } : {}),
        ...(options.manual ? { manual: options.manual } : {}),
        ...(options.locale ? { locale: options.locale } : {}),
        ...(options.visual ? { visual: options.visual } : {}),
        ...(options.pause ? { pause: options.pause } : {}),
        ...(options.cancel ? { signal: options.cancel.signal } : {}),
        // REQ-OBS-09: step starts go to the journal as they happen, so `qj run` and `qj watch` can show progress.
        progress: {
          step: (stepId: string) => {
            currentStep = stepId;
            options.events.emit("run", actor, "step.start", { caseId, attempt, step: stepId });
          },
          screenshot: (stepId: string, png: Uint8Array) => {
            options.onScreenshot?.(caseId, stepId, png);
          },
          ...(options.onFrame
            ? {
                frame: (png: Uint8Array) => {
                  options.onFrame?.(caseId, png);
                },
              }
            : {}),
          ...(options.onCall
            ? {
                call: (call: {
                  readonly stepId: string;
                  readonly method: string;
                  readonly url: string;
                  readonly status: number;
                  readonly durationMs: number;
                }) => {
                  options.onCall?.(caseId, call);
                },
              }
            : {}),
          ...(options.onCall
            ? {
                request: (request: {
                  readonly method: string;
                  readonly url: string;
                  readonly status: number;
                  readonly durationMs: number;
                }) => {
                  options.onCall?.(caseId, { stepId: currentStep, kind: "page", ...request });
                },
              }
            : {}),
          ...(options.onOutput
            ? {
                output: (text: string) => {
                  options.onOutput?.(caseId, text);
                },
              }
            : {}),
        },
        ...(options.messages ? { messages: options.messages(caseId) } : {}),
        ...(options.fixture ? { fixture: options.fixture } : {}),
        ...(options.extractText ? { extractText: options.extractText } : {}),
        ...(options.testStateHook ? { testStateHook: options.testStateHook } : {}),
        ...(data.created.length > 0
          ? { testData: Object.fromEntries(data.created.map((r) => [r.name, r.record])) }
          : {}),
      })
      // An executor that throws (for one, when it is cancelled) records an error, so every case still gets its result.
      .catch((error: unknown): AttemptRecord => ({
        caseId,
        attempt,
        outcome: "error",
        error: error instanceof Error ? error.message : String(error),
        steps: [],
        assertions: [],
        evidence: [],
      }))
      // The accounts go back to the pool as soon as the attempt ends, also when it throws (REQ-ENV-09/AC2).
      .finally(() => release?.())
      // REQ-EXEC-53/AC1: the records go too, unless the run keeps them for debugging.
      .finally(() => data.finish());
    const dataEvidence = await data.finish();
    // A cancelled attempt is an error with the reason, whatever the executor says: it may not have stopped, or may lie.
    const settled: typeof executed =
      cancelled() && options.cancel
        ? { ...executed, outcome: "error", error: options.cancel.reason() }
        : executed;
    const contracted = checkUiContract(
      applyContract(
        dataEvidence ? { ...settled, evidence: [...settled.evidence, dataEvidence] } : settled,
        options.contract,
      ),
      options.contract,
    );
    // REQ-EXEC-48: further checks of the attempt by trusted code (the GraphQL schema), before its status is computed.
    const record = options.checkAttempt ? await options.checkAttempt(contracted) : contracted;
    const evidencePaths: string[] = [];
    for (const item of record.evidence) {
      const stored = await options.evidence.put(
        {
          path: `${options.evidencePrefix ?? ""}${caseId}/attempt-${String(attempt)}/${item.name}`,
          caseId,
          stepId: item.stepId,
          kind: item.kind,
        },
        typeof item.content === "string" ? new TextEncoder().encode(item.content) : item.content,
      );
      evidencePaths.push(stored.path);
    }
    for (const step of record.steps)
      options.events.emit("run", actor, "step", { caseId, attempt, step: step.id, ok: step.ok });
    for (const a of record.assertions)
      options.events.emit("run", actor, "verify", {
        caseId,
        attempt,
        step: a.stepId,
        field: a.field,
        pass: a.pass,
      });
    // A pinned spec must still be the checked file after the attempt: one changed while it ran proves nothing.
    const changedDuring =
      pin !== undefined &&
      (await readFile(spec).then(
        (bytes) => sha256(bytes),
        () => undefined,
      )) !== pin;
    const outcome = changedDuring ? "error" : record.outcome;
    const error = changedDuring
      ? "the spec changed while the attempt ran; its result does not count"
      : record.error;
    options.events.emit("run", actor, "case.attempt.end", {
      caseId,
      attempt,
      lane,
      outcome,
      healed,
    });
    return {
      record,
      entry: {
        attempt,
        outcome,
        assertions: [...record.assertions],
        ...(error === undefined ? {} : { error }),
        steps: record.steps.map(({ network, ...s }) => ({
          ...s,
          ...(network ? { network: [...network] } : {}),
        })),
        evidence: evidencePaths,
        startedAt: started.toISOString(),
        durationMs: options.now().getTime() - started.getTime(),
        ...(healed ? { healed: true } : {}),
        ...(specSha256 === undefined ? {} : { specSha256 }),
        ...(record.browser ? { browser: record.browser } : {}),
        ...(record.requests ? { requests: [...record.requests] } : {}),
      },
    };
  };

  const runCase = async (caseId: string): Promise<CaseResultFile> => {
    const held =
      options.beforeCase !== undefined && !cancelled() && (await options.beforeCase(caseId)) === "stop"
        ? "held before it started and not run (step controls: a cancel, or a hold that ran out)"
        : undefined;
    const stop = held ?? (cancelled() ? options.cancel?.reason() : options.stopReason?.());
    if (stop !== undefined) {
      options.events.emit("run", actor, "case.not_run", { caseId, reason: stop });
      const skipped = CaseResultFileSchema.parse({
        schema: 1,
        caseId,
        runner: "api",
        attempts: [{ attempt: 1, outcome: "skipped", assertions: [], error: stop, steps: [], evidence: [] }],
      });
      await writeFile(join(options.resultsDir, `${caseId}.json`), `${JSON.stringify(skipped, null, 2)}\n`, {
        flag: "wx",
      });
      return skipped;
    }
    const spec = options.specs.get(caseId);
    const attempts: Attempt[] = [];
    if (spec === undefined) {
      attempts.push({
        attempt: 1,
        outcome: "skipped",
        assertions: [],
        error: "no executable spec for this case",
        steps: [],
        evidence: [],
      });
    } else {
      let last: AttemptRecord | undefined;
      // REQ-EXEC-11: a person is never asked twice; cases with manual steps are not retried or healed.
      const manual = manualCount(caseId) > 0;
      for (let attempt = 1; attempt <= 1 + (manual ? 0 : retries); attempt += 1) {
        const { entry, record } = await runAttempt(caseId, spec, attempt, false);
        attempts.push(entry);
        last = record;
        if (entry.outcome === "passed" || cancelled()) break;
      }
      // REQ-EXEC-09: only a case that could not run (error, not a failed assertion) is healed.
      for (
        let heal = 1;
        !manual && !cancelled() && options.heal && last?.outcome === "error" && heal <= 2;
        heal += 1
      ) {
        const healedSpec = await options.heal(caseId, spec, last, heal);
        if (healedSpec === undefined) break;
        const { entry, record } = await runAttempt(caseId, healedSpec, attempts.length + 1, true);
        attempts.push(entry);
        last = record;
      }
    }
    const result = CaseResultFileSchema.parse({
      schema: 1,
      caseId,
      runner: "api",
      ...(spec ? { spec } : {}),
      attempts,
    });
    await writeFile(join(options.resultsDir, `${caseId}.json`), `${JSON.stringify(result, null, 2)}\n`, {
      flag: "wx",
    });
    return result;
  };

  // REQ-EXEC-10/AC1: a pool of workers; each case still runs its attempts in order.
  const ids = options.plan.cases.map((c) => c.id);
  const out = new Map<string, CaseResultFile>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < ids.length) {
      const id = ids[next];
      next += 1;
      if (id === undefined) continue;
      // REQ-EXEC-54/AC1: the run's cap on cases at once holds across every lane.
      const release = await options.traffic?.caseSlot();
      try {
        out.set(id, await runCase(id));
      } finally {
        release?.();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.workers ?? 1, ids.length)) }, worker));
  return new Map(
    ids.flatMap((id) => {
      const r = out.get(id);
      return r ? [[id, r] as const] : [];
    }),
  );
}
