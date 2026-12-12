import { budgetLines } from "./budget-lines.js";
import { annotatedFirst } from "./annotated.js";
import { sealProblems } from "./audit-trail.js";
import { specReviewNotes } from "./spec-review.js";
import { readdir, readFile, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { readManifest } from "@qajitsu/adapter-evidence-local";
import {
  AnalysisSchema,
  APPROVED_PLAN_FILE,
  AuditRecordSchema,
  CanaryRecordSchema,
  TriageRecordSchema,
  BlockedRecordSchema,
  CaseResultFileSchema,
  loadApprovedPlan,
  parseEventLines,
  sha256,
  checkJournal,
  journalAnchor,
  NETWORK_ANALYSIS_FILE,
  NetworkAnalysisSchema,
  OBSERVATIONS_FILE,
  planForLocale,
  mobileDevices,
  webCombinations,
  type CaseResultFile,
  type TestStatus,
  type RunObservation,
  type EvidenceEntry,
  type Plan,
  type PlanApproval,
  type ApprovalStep,
  type CertificateSummary,
} from "@qajitsu/core";
import { readinessSummary, type ReadinessReport } from "@qajitsu/core";
import {
  buildTransitionGraph,
  renderGraphSvg,
  type GraphCase,
  type TransitionGraph,
  chooseSummary,
  collectObservations,
  renderMatrixCsv,
  renderMatrixMarkdown,
  renderMatrixXlsx,
  renderJUnit,
  renderReportHtml,
  type MatrixRow,
  type ReportAttempt,
} from "@qajitsu/report";
import {
  applyVerificationChecks,
  checkApprovalRecords,
  computeDecision,
  endpointReach,
  formatDecision,
  type DecisionResult,
  checkManifest,
  combineGates,
  combineStatuses,
  evaluateCases,
  evaluateRun,
  gateNoSecrets,
  gateRunNotCancelled,
  type CaseEvaluation,
  type GateResult,
} from "@qajitsu/verifier";
import { parse } from "yaml";
import { z } from "zod";
import type { RunSession } from "../session.js";
import { comparePerformance, diffNetwork } from "@qajitsu/steps";
import { earlierNetwork } from "../network-history.js";

/** Environment facts recorded in `run.json` by `qj run`. */
export interface RunEnvironment {
  readonly name: string;
  readonly baseUrl: string;
  readonly deployedSha?: string | undefined;
  /** Stubbed services (REQ-ENV-05/AC2). */
  readonly stubs?: readonly string[] | undefined;
  /** The environment readiness of the run in one line, and its checks (REQ-ENV-13/AC3). */
  readonly readiness?: string | undefined;
  readonly readinessChecks?: readonly {
    readonly name: string;
    readonly ok: boolean;
    readonly observed: string;
  }[];
}

/**
 * How much code the run could read, when the project does not share all of it (REQ-CTX-10/AC4), for the report
 * headers: `code not shared (code.access: none)` or `metadata only: shop pr 12 @ 9f0fe9cae8f1`.
 */
export function codeAccessNote(data: Readonly<Record<string, unknown>>): string | undefined {
  const access = data["codeAccess"] as
    { level?: string; changes?: { repo: string; sha: string }[] } | undefined;
  if (!access || access.level === "full" || access.level === undefined) return undefined;
  if (access.level === "none") return "code not shared (code.access: none)";
  const changes = (access.changes ?? []).map((c) => `${c.repo} @ ${c.sha.slice(0, 12)}`).join(", ");
  return `metadata only, no code (code.access: metadata)${changes ? `: ${changes}` : ""}`;
}

/** Statuses, gates and rendered reports of a run, all computed from files on disk (invariants 1, 6, 7). */
export interface RunVerdict {
  readonly plan: Plan;
  readonly approval: PlanApproval;
  readonly environment: RunEnvironment;
  readonly results: ReadonlyMap<string, CaseResultFile>;
  readonly manifest: readonly EvidenceEntry[];
  readonly cases: readonly CaseEvaluation[];
  readonly rows: readonly MatrixRow[];
  readonly summary: string;
  readonly matrixMd: string;
  readonly csv: string;
  readonly html: string;
  readonly graph: TransitionGraph;
  readonly gates: readonly GateResult[];
  readonly ok: boolean;
  readonly failed: readonly GateResult[];
  /** Auditor and canary notes and downgrades (REQ-VER-06, REQ-VER-09). */
  readonly checks: readonly string[];
  /** JUnit XML for pipelines (REQ-CI-04/AC2), masked. */
  readonly junit: string;
  /** Passive observations (REQ-EVD-07), masked; never part of a status or a count. */
  readonly observations: readonly RunObservation[];
  /** Fix verification lines for the Jira comment (REQ-VER-11/AC4); empty without `--fix-check`. */
  readonly fixCheck: readonly string[];
  /** The budget section for the Jira comment (REQ-FLOW-06/AC8); empty when no ticket or month budget stopped work. */
  readonly budget: readonly string[];
  /** Versions of the tools and models the run used (REQ-OBS-10); undefined for runs that did not record them. */
  readonly versions?: Readonly<Record<string, string>> | undefined;
  /** Set when no person approved the plan (REQ-PLAN-10/AC5): every report says so. */
  readonly approvalNote?: string | undefined;
  /** GO, NO-GO or NO DECISION, computed from the matrix and the project's policy (REQ-PUB-10). */
  readonly decision: DecisionResult;
}

/** `data.fixCheck` of `run.json`, written by `qj run --fix-check` (REQ-VER-11). */
const FixCheckDataSchema = z.object({
  verified: z.boolean(),
  baseRun: z.string(),
  repo: z.string(),
  baseSha: z.string(),
  fixSha: z.string(),
  cases: z.array(
    z.object({
      caseId: z.string(),
      before: z.string(),
      after: z.string(),
      specAfter: z.string(),
      verified: z.boolean(),
      reason: z.string(),
    }),
  ),
});

/** Stages that act on a finished run; their journal events stay out of the report's timeline. */
const AFTER_VERDICT = new Set(["publish", "certificate", "promote", "ci", "feedback", "timing"]);

/** The certificate recorded for the run (REQ-VER-15/AC7), when one was issued. */
export function certificateOf(data: Readonly<Record<string, unknown>>): CertificateSummary | undefined {
  const c = data["certificate"] as Partial<CertificateSummary> | undefined;
  return typeof c?.id === "string" && typeof c.merkleRoot === "string" && typeof c.keyId === "string"
    ? { id: c.id, merkleRoot: c.merkleRoot, keyId: c.keyId }
    : undefined;
}

/**
 * Re-reads results, evidence and the approved plan of a run and computes everything a report or a
 * publication says. Nothing is taken from memory or from earlier reports, so files changed after
 * `qj run` are caught here (hash gates) instead of being published.
 *
 * @param session - Open run session.
 * @param now - Clock for the report date.
 */
export async function computeVerdict(
  session: RunSession,
  now: () => Date,
  options: {
    /** True while the run itself computes statuses before its checks ran (auditor input). */
    readonly checksPending?: boolean;
  } = {},
): Promise<RunVerdict> {
  const { ws, masker } = session;
  const { plan, approval } = await loadApprovedPlan(ws);
  const versions = z
    .record(z.string(), z.string())
    .optional()
    .catch(undefined)
    .parse(ws.record.data["versions"]);
  const readinessEnv = ws.record.data["readiness_env"] as ReadinessReport | undefined;
  const environment: RunEnvironment = {
    ...((ws.record.data["environment"] as RunEnvironment | undefined) ?? { name: "–", baseUrl: "–" }),
    // REQ-ENV-13/AC3+AC5: the readiness report goes into every report of the run.
    ...(readinessEnv
      ? {
          readiness: readinessSummary(readinessEnv),
          readinessChecks: readinessEnv.checks.map((c) => ({ name: c.name, ok: c.ok, observed: c.observed })),
        }
      : {}),
  };
  const results = new Map<string, CaseResultFile>();
  const malformed: string[] = [];
  const reported: string[] = [];
  for (const file of (await readdir(ws.path("results"))).filter((f) => f.endsWith(".json"))) {
    const id = file.slice(0, -5);
    reported.push(id);
    const parsed = CaseResultFileSchema.safeParse(
      JSON.parse(await readFile(ws.path("results", file), "utf8").catch(() => "null")) as unknown,
    );
    if (parsed.success && parsed.data.caseId === id) results.set(id, parsed.data);
    else malformed.push(`results/${file}: not a valid results file`);
  }
  const manifest = await readManifest(ws.path("evidence"));
  const manifestCheck = await checkManifest(ws.path("evidence"), manifest);
  const currentSha = sha256(await readFile(ws.path("plan", APPROVED_PLAN_FILE), "utf8"));
  const evaluated = evaluateRun({
    plan,
    results,
    reportedCaseIds: reported,
    manifest,
    manifestCheck,
    approvedSha256: approval.sha256,
    currentSha256: currentSha,
  });
  // REQ-EXEC-13: every further browser and viewport combination is evaluated by the same code; a case is PASSED
  // only when every combination it ran in passed.
  const combos = webCombinations(session.project.config.web);
  const perCombination = new Map<string, { combo: string; status: TestStatus }[]>();
  // REQ-EXEC-66/AC3: a combination is named with the exact browser its last attempt ran in.
  // REQ-EXEC-63/AC3: an emulated device is named as emulated, never as a real one.
  const emulatedIn = new Map(combos.filter((c) => c.device !== undefined).map((c) => [c.id, c.device]));
  const ranIn = (file: CaseResultFile | undefined, id: string): string => {
    const b = file?.attempts.at(-1)?.browser;
    const device = emulatedIn.get(id);
    const parts = [
      b ? `${b.name} ${b.version}` : undefined,
      device ? `emulated ${device}` : undefined,
    ].filter((x) => x !== undefined);
    return parts.length > 0 ? `${id} (${parts.join(", ")})` : id;
  };
  const matrixResults: { name: string; text: string }[] = [];
  for (const combo of combos.slice(1)) {
    const dir = ws.path("results", "matrix", combo.id);
    const comboResults = new Map<string, CaseResultFile>();
    for (const file of (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"))) {
      const text = await readFile(join(dir, file), "utf8");
      const parsed = CaseResultFileSchema.safeParse(JSON.parse(text) as unknown);
      if (parsed.success && parsed.data.caseId === file.slice(0, -5)) {
        comboResults.set(parsed.data.caseId, parsed.data);
        matrixResults.push({ name: `results/matrix/${combo.id}/${file}`, text });
      } else malformed.push(`results/matrix/${combo.id}/${file}: not a valid results file`);
    }
    for (const c of evaluateCases(plan, comboResults, manifest, manifestCheck))
      if (comboResults.has(c.caseId))
        perCombination.set(c.caseId, [
          ...(perCombination.get(c.caseId) ?? []),
          { combo: ranIn(comboResults.get(c.caseId), combo.id), status: c.status },
        ]);
  }
  // REQ-EXEC-20/AC3: in matrix mode every further device is evaluated by the same code; a mobile case is PASSED only
  // when it passed on every device.
  const mobile = session.project.config.mobile;
  const devices = mobile?.distribute === "matrix" ? mobileDevices(mobile).map((d) => d.name) : [];
  const perDevice = new Map<string, { combo: string; status: TestStatus }[]>();
  for (const name of devices.slice(1)) {
    const dir = ws.path("results", "devices", name);
    const deviceResults = new Map<string, CaseResultFile>();
    for (const file of (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"))) {
      const text = await readFile(join(dir, file), "utf8");
      const parsed = CaseResultFileSchema.safeParse(JSON.parse(text) as unknown);
      if (parsed.success && parsed.data.caseId === file.slice(0, -5)) {
        deviceResults.set(parsed.data.caseId, parsed.data);
        matrixResults.push({ name: `results/devices/${name}/${file}`, text });
      } else malformed.push(`results/devices/${name}/${file}: not a valid results file`);
    }
    for (const c of plan.cases.filter((x) => x.type === "mobile")) {
      // A device that left no result for a case that ran on the primary device is BLOCKED, never skipped.
      const status = deviceResults.has(c.id)
        ? evaluateCases({ ...plan, cases: [c] }, deviceResults, manifest, manifestCheck)[0]?.status
        : results.has(c.id)
          ? ("BLOCKED" as TestStatus)
          : undefined;
      if (status !== undefined)
        perDevice.set(c.id, [...(perDevice.get(c.id) ?? []), { combo: name, status }]);
    }
  }
  // REQ-EXEC-14: each locale run is evaluated against the plan resolved for that locale.
  const perLocale = new Map<string, { locale: string; status: TestStatus }[]>();
  for (const name of (await readdir(ws.path("results", "locale")).catch(() => [] as string[])).sort()) {
    const dir = ws.path("results", "locale", name);
    const localeResults = new Map<string, CaseResultFile>();
    for (const file of (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"))) {
      const text = await readFile(join(dir, file), "utf8");
      const parsed = CaseResultFileSchema.safeParse(JSON.parse(text) as unknown);
      if (parsed.success && parsed.data.caseId === file.slice(0, -5)) {
        localeResults.set(parsed.data.caseId, parsed.data);
        matrixResults.push({ name: `results/locale/${name}/${file}`, text });
      } else malformed.push(`results/locale/${name}/${file}: not a valid results file`);
    }
    for (const c of evaluateCases(planForLocale(plan, name), localeResults, manifest, manifestCheck))
      if (localeResults.has(c.caseId))
        perLocale.set(c.caseId, [...(perLocale.get(c.caseId) ?? []), { locale: name, status: c.status }]);
  }
  const combined = evaluated.cases.map((c) => {
    const others = [
      ...(perCombination.get(c.caseId) ?? []),
      ...(perDevice.get(c.caseId) ?? []),
      ...(perLocale.get(c.caseId) ?? []),
    ];
    return others.length > 0
      ? { ...c, status: combineStatuses([c.status, ...others.map((o) => o.status)]) }
      : c;
  });
  const localesOf = (caseId: string, primaryStatus: TestStatus): string | undefined => {
    const runs = perLocale.get(caseId);
    return runs
      ? [`default ${primaryStatus}`, ...runs.map((r) => `${r.locale} ${r.status}`)].join(", ")
      : undefined;
  };
  const combinationsOf = (caseId: string, primaryStatus: TestStatus): string | undefined => {
    const onDevices = perDevice.get(caseId);
    if (onDevices && devices[0])
      return [`${devices[0]} ${primaryStatus}`, ...onDevices.map((o) => `${o.combo} ${o.status}`)].join(", ");
    const others = perCombination.get(caseId);
    return others && combos[0]
      ? [
          `${ranIn(results.get(caseId), combos[0].id)} ${primaryStatus}`,
          ...others.map((o) => `${o.combo} ${o.status}`),
        ].join(", ")
      : undefined;
  };
  // REQ-VER-06, REQ-VER-09: the auditor and the canary can only move PASSED to NEEDS_REVIEW.
  // Records are hashed into run.json when written; a missing, unreadable or changed record fails
  // closed when the configuration says the check runs and something PASSED.
  const hashes = (ws.record.data["checks"] ?? {}) as Record<string, string | undefined>;
  const anyPassed = combined.some((c) => c.status === "PASSED");
  const verification = session.project.config.verification;
  const integrity: string[] = [];
  const readChecked = async <T>(
    name: string,
    schema: z.ZodType<T>,
    expected: boolean,
  ): Promise<T | undefined> => {
    const text = await readFile(ws.path("checks", name), "utf8").catch(() => undefined);
    if (text === undefined) {
      if (expected && anyPassed && options.checksPending !== true)
        integrity.push(
          ws.record.data["noAuthor"] === true && name === "audit.json"
            ? "checks/audit.json is missing: a --no-author run calls no auditor, and this project expects one (verification.auditor)"
            : `checks/${name} is missing`,
        );
      return undefined;
    }
    if (hashes[name] !== sha256(text)) {
      integrity.push(`checks/${name} does not match the hash recorded in run.json`);
      return undefined;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      integrity.push(`checks/${name} is not valid JSON`);
      return undefined;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) integrity.push(`checks/${name} is not a valid record`);
    return parsed.success ? parsed.data : undefined;
  };
  // REQ-EXEC-17/AC1: a regression run calls no model, so no auditor or canary record can exist; its specs were audited
  // when they passed and were promoted, and their hashes are checked before they run (dogfood C5). The mark is the
  // orchestrator's, in run.json, which agents cannot write (invariant 2). A record that does exist is still checked.
  const regression = ws.record.data["regression"] !== undefined;
  // REQ-GEN-07/AC3: a handed-over spec that is not the same file any more after the run is an integrity problem.
  for (const [caseId, hash] of Object.entries(
    z.record(z.string(), z.string()).catch({}).parse(ws.record.data["externalSpecs"]),
  )) {
    const now = await readFile(ws.path("specs", `${caseId}.spec.ts`)).catch(() => undefined);
    if (now !== undefined && sha256(now) !== hash)
      integrity.push(`specs/${caseId}.spec.ts changed after it was handed over with qajitsu spec`);
  }
  const audit = await readChecked(
    "audit.json",
    AuditRecordSchema,
    verification.auditor !== "off" && !regression,
  );
  const canary = await readChecked("canary.json", CanaryRecordSchema, verification.canary && !regression);
  // REQ-VER-12: hints are shown next to the results and never read by status computation (invariant 1).
  const triage = await readChecked("triage.json", TriageRecordSchema, false);
  // REQ-VER-13: hints for BLOCKED cases, shown the same way, with the next step.
  const blockedHints = await readChecked("blocked.json", BlockedRecordSchema, false);
  const hintOf = new Map([
    ...(triage?.status === "done" ? triage.hints : []).map(
      (h) => [h.caseId, masker.maskText(`${h.category}: ${h.justification}`)] as const,
    ),
    ...(blockedHints?.status === "done" ? blockedHints.hints : []).map(
      (h) => [h.caseId, masker.maskText(`${h.category}: ${h.justification} Next: ${h.next}`)] as const,
    ),
  ]);
  // REQ-PLAN-10/AC5+AC6: the approval records must match the journal; a plan no person approved is always said so,
  // and its PASSED results need a person when the project asks for it (approval.model_only: review).
  const journalText = await readFile(ws.path("journal", "events.jsonl"), "utf8").catch(() => "");
  const steps = ws.record.data["approvals"];
  const approvalCheck = checkApprovalRecords(
    approval,
    Array.isArray(steps) ? (steps as ApprovalStep[]) : [],
    parseEventLines(journalText).events,
  );
  const approvalNote = approvalCheck.modelOnly
    ? `Plan v${String(approval.version)} was approved by a model only (${approval.approver.replace(/^model:/, "")}, ${approval.at}): no person approved it; steps and hashes in run.json (approvals) and the journal (approval.step).`
    : undefined;
  const approvalReason =
    approvalCheck.problems.length > 0
      ? `approval records not trustworthy: ${approvalCheck.problems.join("; ")}`
      : approvalCheck.modelOnly && session.project.config.approval.model_only === "review"
        ? `plan approved by a model only (${approval.approver}); the project reviews such results (approval.model_only: review)`
        : undefined;
  const checked = applyVerificationChecks(combined, audit, canary, integrity, approvalReason);
  const cases = combined.map((c, i) => ({ ...c, status: checked[i]?.status ?? c.status }));
  const checkNotes = [
    ...(approvalNote ? [approvalNote] : []),
    // REQ-VER-24/AC4: which specs a person reviewed, by whom, on which version.
    ...specReviewNotes(ws.record.data),
    // REQ-WEB-05/AC7: cases a person held between steps; their timing is not the run's own.
    ...Object.entries(z.record(z.string(), z.number()).catch({}).parse(ws.record.data["stepHolds"])).map(
      ([caseId, ms]) =>
        `${caseId}: a person held it ${String(Math.round(ms / 1000))} s between steps (step controls); its timing is not the run's own`,
    ),
    // REQ-GEN-07/AC3: specs written outside QAJitsu, by their hash.
    ...Object.entries(z.record(z.string(), z.string()).catch({}).parse(ws.record.data["externalSpecs"])).map(
      ([caseId, hash]) =>
        `${caseId}: spec written by an external agent (sha256 ${hash.slice(0, 16)}…), checked by code`,
    ),
    ...approvalCheck.problems.map((p) => `Approval record problem: ${p}`),
    ...(audit?.status === "done"
      ? [
          `Auditor ${audit.model}: ${String(audit.findings.filter((f) => f.weak).length)} of ${String(audit.findings.length)} PASSED case(s) flagged.${audit.sameModelAsAuthor ? " Warning: the auditor used the author's model (configure models.roles.auditor or a second model)." : ""}`,
        ]
      : audit?.status === "failed"
        ? [`Auditor did not complete (${audit.mode}): ${audit.error}`]
        : audit?.status === "queued"
          ? [
              `Audit pending: batch ${audit.batch.id} of ${audit.model}, queued ${audit.submittedAt}${audit.expiresAt ? `, answered by ${audit.expiresAt} at the latest` : ""}; collect it with qajitsu audit collect ${ws.ticket} --run ${ws.runId}.`,
            ]
          : []),
    ...integrity.map((p) => `Verification record problem: ${p}`),
    ...(canary?.status === "skipped"
      ? ["Canary skipped: no PASSED case with a structured expectation."]
      : []),
    ...(canary?.status === "error" ? [`Canary could not run: ${canary.detail}`] : []),
    ...(canary?.status === "ran"
      ? [
          canary.caught
            ? `Canary: ${canary.caseId} ${canary.stepId} ${canary.field} failed with an inverted expectation, as it must.`
            : `Canary: ${canary.caseId} ${canary.stepId} ${canary.field} PASSED with an inverted expectation; every PASSED is NEEDS_REVIEW.`,
        ]
      : []),
    ...(triage?.status === "done" && triage.hints.length > 0
      ? [`Failure hints by ${triage.model}: suggestions with cited evidence, not statuses.`]
      : []),
    ...(triage?.status === "failed" ? [`Failure hints not available: ${triage.error}`] : []),
    ...(blockedHints?.status === "done" && blockedHints.hints.length > 0
      ? [`Hints for BLOCKED cases by ${blockedHints.model}: likely cause and next step, not statuses.`]
      : []),
    ...(blockedHints?.status === "failed"
      ? [`Hints for BLOCKED cases not available: ${blockedHints.error}`]
      : []),
    ...checked
      .filter((c) => c.downgradedBy)
      .map((c) => `${c.caseId} → NEEDS_REVIEW (${c.downgradedBy ?? ""})`),
  ].map((n) => masker.maskText(n));
  // REQ-EXEC-11/AC6: which steps a person performed, from the runner's record of the last attempt.
  const manualOf = (caseId: string): { manual?: string } => {
    const done = (results.get(caseId)?.attempts.at(-1)?.assertions ?? []).filter(
      (a) => a.source === "manual",
    );
    return done.length === 0
      ? {}
      : {
          manual: masker.maskText(
            done.map((a) => `${a.stepId} ${String(a.actual)} by ${a.by ?? "?"}`).join(", "),
          ),
        };
  };
  const rows: MatrixRow[] = cases.map((c) => {
    const p = plan.cases.find((x) => x.id === c.caseId);
    return {
      caseId: c.caseId,
      title: p?.title ?? c.caseId,
      requirement: (p?.source ?? [])
        .map((s) =>
          s.kind === "ac" || s.kind === "imported"
            ? s.id
            : s.kind === "diff"
              ? `${s.repo}:${s.file}`
              : s.kind,
        )
        .join(", "),
      type: p?.type ?? "api",
      status: c.status,
      stepsPassed: c.stepsPassed,
      stepsTotal: c.stepsTotal,
      ...((c.status === "FAILED" || c.status === "BLOCKED") && hintOf.has(c.caseId)
        ? { hint: hintOf.get(c.caseId) }
        : {}),
      ...manualOf(c.caseId),
      ...(() => {
        const primaryStatus = evaluated.cases.find((e) => e.caseId === c.caseId)?.status ?? c.status;
        const combinations = combinationsOf(c.caseId, primaryStatus);
        const locales = localesOf(c.caseId, primaryStatus);
        return { ...(combinations ? { combinations } : {}), ...(locales ? { locales } : {}) };
      })(),
      evidence:
        c.evidence.length > 0
          ? `${String(c.evidence.length)} file(s)`
          : c.error
            ? masker.maskText(c.error).slice(0, 80)
            : "–",
    };
  });
  // REQ-WEB-12/AC4: a cancelled run (its journal, or the person's cancel file) never reads GO and fails its gate.
  const cancelGate = gateRunNotCancelled(parseEventLines(journalText).events, {
    cancelRequested: await lstat(ws.path("control", "cancel.json")).then(
      () => true,
      () => false,
    ),
  });
  // REQ-PUB-10: the release decision, computed by code from the statuses and the plan's priorities.
  const computedDecision = computeDecision(
    rows.map((r) => ({
      caseId: r.caseId,
      priority: plan.cases.find((p) => p.id === r.caseId)?.priority ?? "high",
      status: r.status,
    })),
    session.project.config.decision,
  );
  const decision: DecisionResult = cancelGate.ok
    ? computedDecision
    : {
        ...computedDecision,
        decision: computedDecision.decision === "GO" ? "NO DECISION" : computedDecision.decision,
      };
  const decisionLine = cancelGate.ok
    ? formatDecision(decision)
    : `${formatDecision({ ...decision, causes: [] }).replace(/: no cases ran$/, "")}: the run was cancelled`;
  const summary = chooseSummary(undefined, rows, decision.decision).text;
  const evidenceText = new Map<string, string>();
  const evidenceBytes = new Map<string, Buffer>();
  for (const m of manifest) {
    const bytes = await readFile(ws.path("evidence", m.path)).catch(() => Buffer.alloc(0));
    evidenceBytes.set(m.path, bytes);
    if (m.kind !== "screenshot" && m.kind !== "video" && m.kind !== "trace")
      evidenceText.set(m.path, bytes.toString("utf8"));
  }

  // REQ-OBS-06: transition graph from the last attempt of every case, built by code.
  const graphCases: GraphCase[] = [...results.values()].map((r) => {
    const last = r.attempts.at(-1);
    const calls = manifest
      .filter((m) => last?.evidence.includes(m.path) === true && m.kind === "response")
      .map((m) => {
        try {
          const c = JSON.parse(evidenceText.get(m.path) ?? "{}") as { method?: string; url?: string };
          return { stepId: m.stepId ?? "", method: c.method ?? "GET", url: c.url ?? "" };
        } catch {
          return { stepId: m.stepId ?? "", method: "GET", url: "" };
        }
      });
    return {
      caseId: r.caseId,
      steps: last?.steps ?? [],
      calls,
      failedSteps: (last?.assertions ?? []).filter((a) => !a.pass).map((a) => a.stepId),
    };
  });
  const graph = buildTransitionGraph(graphCases, await routeRules(session));

  // REQ-OBS-02/AC2: timeline with links to the evidence of the moment.
  // REQ-OBS-05: chain intact, journal present, and not shorter than the anchor recorded in run.json.
  const journalCheck = checkJournal(
    journalText,
    ws.record.data["journal"] as { lines: number; tail: string } | undefined,
  );
  const { events } = parseEventLines(journalText);
  // Publishing, certifying and promoting come after the verdict and are not part of the run: rendering the report
  // again after them gives the same report, so its certificate stays valid (REQ-VER-15).
  const timeline = events
    .filter((e) => !["tool_result", "model.usage"].includes(e.event) && !AFTER_VERDICT.has(e.stage))
    .map((e) => {
      const d = (e.details ?? {}) as Record<string, unknown>;
      const caseId = typeof d["caseId"] === "string" ? d["caseId"] : undefined;
      const attempt = typeof d["attempt"] === "number" ? d["attempt"] : undefined;
      const step = typeof d["step"] === "string" ? d["step"] : undefined;
      // Canary events are not attempts of the case: no link to the case's evidence.
      const prefix =
        caseId && attempt !== undefined && step && e.stage !== "canary"
          ? `${caseId}/attempt-${String(attempt)}/${step}`
          : undefined;
      const evidencePath = prefix
        ? (
            manifest.find((x) => x.path === `${prefix}.png`) ??
            manifest.find((x) => x.path.startsWith(`${prefix}-`))
          )?.path
        : undefined;
      return {
        ts: e.ts,
        stage: e.stage,
        actor: `${e.actor.kind}:${e.actor.name}`,
        event: e.event,
        text: masker.maskText(JSON.stringify(e.details ?? {})).slice(0, 200),
        evidencePath,
      };
    });
  // REQ-EVD-09/AC2: which case reached which endpoint of the change, from the requests the runner recorded.
  const analysis = AnalysisSchema.safeParse(
    JSON.parse(await readFile(ws.path("analysis.json"), "utf8").catch(() => "null")) as unknown,
  );
  const reached = new Map(
    [...results]
      .filter(([, r]) => r.attempts.some((a) => a.requests !== undefined))
      .map(([id, r]) => [id, r.attempts.flatMap((a) => a.requests ?? [])] as const),
  );
  const endpoints =
    analysis.success && analysis.data.endpoints.length > 0 && reached.size > 0
      ? endpointReach(analysis.data.endpoints, reached)
      : undefined;
  const attempts: Record<string, ReportAttempt[]> = {};
  for (const [id, r] of results) {
    attempts[id] = r.attempts.map((a) => ({
      attempt: a.attempt,
      outcome: a.outcome,
      error: a.error,
      assertions: a.assertions,
      // REQ-EVD-09/AC1: what went wrong in the traffic of the failed steps, next to the failure.
      network: a.steps.flatMap((s) => (s.network ? [{ stepId: s.id, problems: s.network }] : [])),
      // REQ-EXEC-46/AC2: how long each waiting step took.
      waits: a.steps.flatMap((s) => (s.wait ? [{ stepId: s.id, ...s.wait }] : [])),
      // REQ-EVD-08/AC5: the screenshots that mark where the step failed come first.
      evidence: annotatedFirst(
        manifest.filter((m) => a.evidence.includes(m.path)),
        (m) => m.path,
      ).map((m) => ({
        path: m.path,
        sha256: m.sha256,
        kind: m.kind,
        stepId: m.stepId,
        ...(m.kind === "screenshot"
          ? {
              dataUri: `data:image/png;base64,${(evidenceBytes.get(m.path) ?? Buffer.alloc(0)).toString("base64")}`,
            }
          : m.kind === "video" || m.kind === "trace"
            ? {}
            : { text: masker.maskText(evidenceText.get(m.path) ?? "") }),
      })),
    }));
  }
  // REQ-EVD-07: observations from the last attempt of every case, computed by code, filtered by the config.
  const fileOf = (r: { attempts: readonly { evidence: readonly string[] }[] }, name: string) => {
    const last = r.attempts.at(-1);
    const file = manifest.find(
      (m) => last?.evidence.includes(m.path) === true && m.path.endsWith(`/${name}`),
    );
    return file ? evidenceText.get(file.path) : undefined;
  };
  // REQ-EVD-09/AC4+AC5: what changed in the traffic since the last run of the same approved plan.
  const earlier = await earlierNetwork(ws);
  const networkChanges: RunObservation[] = [];
  for (const r of results.values()) {
    const before = earlier?.byCase.get(r.caseId);
    const text = fileOf(r, NETWORK_ANALYSIS_FILE);
    if (!before || text === undefined) continue;
    const now = NetworkAnalysisSchema.safeParse(JSON.parse(text));
    if (!now.success) continue;
    for (const c of diffNetwork(before.endpoints, now.data.endpoints))
      networkChanges.push({
        caseId: r.caseId,
        kind: "network-change",
        text: `${c.method} ${c.path} ${c.change}${c.before !== undefined || c.after !== undefined ? ` (${c.before ?? "-"} → ${c.after ?? "-"})` : ""} since run ${earlier?.runId ?? ""}`,
      });
    for (const line of comparePerformance(before.steps, now.data.steps))
      networkChanges.push({ caseId: r.caseId, kind: "performance", text: line });
  }
  const observations = [
    ...collectObservations(
      [...results.values()].map((r) => ({
        caseId: r.caseId,
        assertions: r.attempts.at(-1)?.assertions ?? [],
        observationsFile: fileOf(r, OBSERVATIONS_FILE),
        networkFile: fileOf(r, NETWORK_ANALYSIS_FILE),
      })),
      session.project.config.observations.ignore,
    ),
    ...networkChanges.filter(
      (o) => !session.project.config.observations.ignore.some((i) => o.text.includes(i)),
    ),
  ].map((o) => ({ ...o, text: masker.maskText(o.text) }));
  const fixCheckData = FixCheckDataSchema.safeParse(ws.record.data["fixCheck"]);
  const fixCheck = fixCheckData.success ? fixCheckData.data : undefined;
  const fixCheckLines = fixCheck
    ? [
        `Fix ${fixCheck.verified ? "verified" : "NOT verified"}: before ${fixCheck.repo}@${fixCheck.baseSha.slice(0, 12)} (run ${fixCheck.baseRun}), with the fix ${fixCheck.fixSha.slice(0, 12)}`,
        ...fixCheck.cases.map(
          (c) => `${c.caseId}: ${c.before} before, ${c.after} with the fix (${c.reason})`,
        ),
        `Evidence before the fix: qajitsu evidence ${ws.ticket} --run ${fixCheck.baseRun}`,
      ]
    : [];
  // REQ-FLOW-06/AC8: what a ticket or month budget stopped, from the journal and the computed statuses.
  const budget = budgetLines(
    parseEventLines(journalText).events,
    cases.map((c) => ({
      caseId: c.caseId,
      status: c.status,
      reason: results.get(c.caseId)?.attempts.at(-1)?.error,
    })),
  ).map((l) => masker.maskText(l));
  const matrixMd = `${renderMatrixMarkdown(rows)}\n**${decisionLine}**\n${approvalNote ? `\n_${approvalNote}_\n` : ""}`;
  const csv = renderMatrixCsv(rows);
  // REQ-EXEC-23/AC2: the tested mobile app, recorded by code when the devices were prepared.
  const testedApp = z
    .strictObject({
      platform: z.string(),
      id: z.string(),
      source: z.string(),
      version: z.string().optional(),
      sha256: z.string().optional(),
    })
    .safeParse(ws.record.data["app"]);
  const html = (g: readonly GateResult[]): string =>
    renderReportHtml({
      ticket: ws.ticket,
      summary,
      runId: ws.runId,
      // The time the run finished, not the time of this rendering: rendering again gives the same report, so a
      // certificate over it stays valid (REQ-VER-15).
      generatedAt: ws.record.checkpoints.filter((c) => c.stage === "run").at(-1)?.at ?? now().toISOString(),
      ...(certificateOf(ws.record.data) ? { certificate: certificateOf(ws.record.data) } : {}),
      plan,
      planSha256: approval.sha256,
      ...(approvalNote ? { approvalNote } : {}),
      decision: decisionLine,
      rows,
      attempts,
      environment,
      repos: Object.fromEntries(Object.entries(ws.record.repos).map(([k, v]) => [k, v.sha])),
      ...(codeAccessNote(ws.record.data) ? { codeAccess: codeAccessNote(ws.record.data) } : {}),
      ...(testedApp.success ? { app: testedApp.data } : {}),
      ...(versions ? { versions } : {}),
      gates: g,
      timeline,
      graphSvg: graph.edges.length > 0 ? renderGraphSvg(graph) : undefined,
      checks: checkNotes,
      observations,
      fixCheck,
      endpoints,
    });
  const secretGate = gateNoSecrets(
    [
      { name: "matrix.md", text: matrixMd },
      { name: "matrix.csv", text: csv },
      { name: "report.html", text: html(evaluated.gates) },
      // Evidence and results leave the machine with the report (REQ-PUB-02), so they are scanned too.
      ...manifest.map((m) => ({ name: `evidence/${m.path}`, text: evidenceText.get(m.path) ?? "" })),
      ...(await Promise.all(
        reported.map(async (id) => ({
          name: `results/${id}.json`,
          text: await readFile(ws.path("results", `${id}.json`), "utf8"),
        })),
      )),
      ...matrixResults,
    ],
    (t) => masker.containsSecret(t),
  );
  // Every file under evidence/ must be in the manifest: unlisted files are neither hash-checked nor
  // secret-scanned, so they would leave the machine unverified (invariants 7 and 8).
  const listed = new Set(manifest.map((m) => m.path));
  const unlisted = (await listEvidenceFiles(ws.path("evidence"))).filter(
    (p) => p !== "manifest.json" && !listed.has(p),
  );
  const sealed = await sealProblems(session, journalText);
  const gates: GateResult[] = [
    ...evaluated.gates,
    secretGate,
    {
      gate: "evidence-listed",
      ok: unlisted.length === 0,
      problems: unlisted.map((p) => `evidence/${p}: not in the manifest`),
    },
    { gate: "results-valid", ok: malformed.length === 0, problems: malformed },
    { gate: "checks-intact", ok: integrity.length === 0, problems: integrity },
    // REQ-WEB-12/AC4: a run a person cancelled is never published as finished (journal and cancel file).
    cancelGate,
    // REQ-VER-06/AC4: a queued audit has reviewed nothing yet; its PASSED are not published as NEEDS_REVIEW.
    {
      gate: "audit-collected",
      ok: audit?.status !== "queued",
      problems:
        audit?.status === "queued"
          ? [
              `the audit is still in batch ${audit.batch.id}; run qajitsu audit collect ${ws.ticket} --run ${ws.runId}`,
            ]
          : [],
    },
    {
      gate: "approval-intact",
      ok: approvalCheck.problems.length === 0,
      problems: [...approvalCheck.problems],
    },
    // REQ-VER-15/AC8: results, specs and the manifest are the ones the run sealed when it ended.
    { gate: "run-sealed", ok: sealed.length === 0, problems: sealed },
    // REQ-OBS-05: the journal published with the results must be the one that was written.
    {
      gate: "journal-intact",
      ok: journalCheck.problems.length === 0,
      problems: journalCheck.problems.map((p) => `journal/events.jsonl: ${p}`),
    },
  ];
  const verdict = combineGates(gates);
  return {
    plan,
    approval,
    environment,
    results,
    manifest,
    cases,
    rows,
    summary,
    matrixMd,
    csv,
    html: masker.maskText(html(gates)),
    graph,
    gates,
    ok: verdict.ok,
    failed: verdict.failed,
    checks: checkNotes,
    observations,
    fixCheck: fixCheckLines,
    budget,
    ...(versions ? { versions } : {}),
    ...(approvalNote ? { approvalNote } : {}),
    decision,
    junit: masker.maskText(
      renderJUnit(
        {
          ticket: ws.ticket,
          runId: ws.runId,
          properties: {
            "qajitsu.decision": decisionLine,
            ...(approvalNote ? { "qajitsu.plan.approval": approvalNote } : {}),
          },
        },
        cases.map((c) => {
          const p = plan.cases.find((x) => x.id === c.caseId);
          return {
            caseId: c.caseId,
            title: p?.title ?? c.caseId,
            type: p?.type ?? "api",
            status: c.status,
            durationMs: results.get(c.caseId)?.attempts.reduce((n, a) => n + (a.durationMs ?? 0), 0),
            // Masked before XML escaping: an escaped secret (&amp;, &quot;) would no longer match the masker.
            failures: c.failures.map((f) => ({
              ...f,
              expected: masker.maskJson(f.expected),
              actual: masker.maskJson(f.actual),
            })),
            error: c.error === undefined ? undefined : masker.maskText(c.error),
            reportPath: "report/report.html",
          };
        }),
      ),
    ),
  };
}

/** Route patterns from `.qa/routes.yaml` (a list, or `routes:` with a list) for URL normalisation (REQ-OBS-06/AC3). */
async function routeRules(session: RunSession): Promise<string[]> {
  try {
    const raw = parse(await readFile(`${session.project.qaDir}/routes.yaml`, "utf8")) as unknown;
    const list = Array.isArray(raw) ? raw : (raw as { routes?: unknown } | null)?.routes;
    return Array.isArray(list)
      ? list.filter((r): r is string => typeof r === "string" && r.startsWith("/"))
      : [];
  } catch {
    return [];
  }
}

/** Relative paths of every file under `evidence/`. */
export async function listEvidenceFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await listEvidenceFiles(`${dir}/${entry.name}`, rel)));
    else out.push(rel);
  }
  return out;
}

/** Writes `report/matrix.md`, `.csv`, `.xlsx`, `report.html` and `gates.json` (REQ-EVD-05). */
export async function writeReports(session: RunSession, v: RunVerdict): Promise<void> {
  const { ws } = session;
  await writeFile(ws.path("report", "matrix.md"), v.matrixMd, "utf8");
  await writeFile(ws.path("report", "matrix.csv"), v.csv, "utf8");
  await writeFile(ws.path("report", "matrix.xlsx"), renderMatrixXlsx(v.rows));
  await writeFile(ws.path("report", "report.html"), v.html, "utf8");
  await writeFile(ws.path("report", "junit.xml"), v.junit, "utf8");
  await writeFile(ws.path("report", "graph.json"), `${JSON.stringify(v.graph, null, 2)}\n`, "utf8");
  await writeFile(
    ws.path("report", "gates.json"),
    `${JSON.stringify({ ok: v.ok, gates: v.gates }, null, 2)}\n`,
    "utf8",
  );
}

/**
 * Records the journal's line count and tail hash in `run.json` at the end of a command (REQ-OBS-05),
 * so a journal cut short or rewritten afterwards fails the `journal-intact` gate.
 */
export async function anchorJournal(session: RunSession): Promise<void> {
  const text = await readFile(session.ws.path("journal", "events.jsonl"), "utf8").catch(() => "");
  await session.ws.update({ data: { ...session.ws.record.data, journal: journalAnchor(text) } });
}
