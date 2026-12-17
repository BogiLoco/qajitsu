import { assertLedgerTrusted } from "../budget-admission.js";
import { modelForRole } from "@qajitsu/agents";
import { graphqlSchemaOf } from "../graphql-schema.js";
import { soapContractOf } from "../soap-contract.js";
import { warnStageBudgets } from "../timing.js";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  AgentOutputError,
  isScopeBudgetStop,
  TokenBudgetExceededError,
  buildChangeContext,
  checkAnalysisDraft,
  checkPlanDraft,
  loadKnowledge,
  runAnalyst,
  runPlanner,
  sourceContext,
  type AgentStageDeps,
  type ChangeContext,
} from "@qajitsu/agents";
import {
  AnalysisSchema,
  ConfigError,
  DepthSchema,
  applyDepth,
  collectLessons,
  PlanDraftSchema,
  PlanSchema,
  QajitsuError,
  approvePlan,
  diffPlans,
  checkJournal,
  openRunWorkspace,
  parseEventLines,
  readRunIndex,
  resolveEnvironment,
  formatPlanDiff,
  maskCredentials,
  parsePlan,
  readPlan,
  sha256,
  writePlanVersion,
  type Analysis,
  type MapAround,
  type Plan,
} from "@qajitsu/core";
import { mapAroundChange } from "@qajitsu/report";
import { z } from "zod";
import { explorationLines } from "./explore-review.js";
import { approvalCommenter, recordReviewApproval, runApprovalFlow } from "./approval-flow.js";
import { publisherFor } from "./publish.js";
import { recordReadinessOverride, runReadinessGate } from "./readiness.js";
import { moveToRole, runWorkflow } from "./workflow.js";
import { createMasker } from "@qajitsu/steps";
import { runUsage, saveRunUsage } from "../run-usage.js";
import { exportRunTelemetry } from "./telemetry.js";
import { anchorJournal } from "./verdict.js";
import { approvalContext } from "./context-fingerprint.js";
import {
  checkPlanCoverage,
  checkPlanExpectations,
  checkPlanSources,
  formatCoverageGaps,
  type CoverageGap,
  convertNumericStrings,
  formatNumericConversions,
  formatPlanFlags,
  isAdvisoryFlag,
  formatSourceIssues,
  graphqlOperations,
  type PlanFlag,
} from "@qajitsu/verifier";
import { parse } from "yaml";
import type { RuntimePorts } from "../adapters.js";
import { codeIndexCache, knowledgeDir, openSession, type ModelPorts, type RunSession } from "../session.js";
import type { CommandIO } from "./fetch.js";
import { openRunKnowledge, type KnowledgePorts } from "./knowledge.js";
import { collectAppMap } from "./map.js";
import { planSnapshot, readPlanSnapshot, type SnapshotPorts } from "./app-snapshot.js";
import { notifyNow } from "./notify.js";

/** Options of `qajitsu plan`. */
export interface PlanOptions {
  readonly run?: string | undefined;
  readonly revise?: string | undefined;
  /** Test depth (REQ-PLAN-08): smoke, standard or full; remembered for revisions of the run. */
  readonly depth?: string | undefined;
  /** Environment whose pages are recorded for the planner (REQ-EXEC-22/AC7). */
  readonly env?: string | undefined;
  /** Record the environment's pages also when the code is available, or record them again. */
  readonly snapshot?: boolean | undefined;
  /** Start the environment and the app from the worktree to record them, then stop them (REQ-EXEC-22/AC9). */
  readonly build?: boolean | undefined;
  /** Plan although the readiness gate did not find the ticket READY, with the reason (REQ-PLAN-13/AC3). */
  readonly overrideReadiness?: string | undefined;
  /**
   * A plan draft written outside QAJitsu (JSON file, REQ-GEN-07/AC2): no model is called; the draft gets every check of
   * planning and becomes the next plan version for review, or is refused with its problems.
   */
  readonly draft?: string | undefined;
  /** An analysis draft (JSON file) for `--draft`, needed when the run has no analysis yet. */
  readonly analysisDraft?: string | undefined;
  /** Who wrote the drafts, as journaled (an agent's name, e.g. the MCP client). */
  readonly draftBy?: string | undefined;
}

/** Ports of the review loop (REQ-PLAN-04/AC1). */
export interface ReviewPorts {
  /** Opens a file in the user's editor and resolves when it is closed. */
  readonly openEditor?: ((file: string) => Promise<void>) | undefined;
  /** Name recorded as approver. */
  readonly user: string;
}

const formatError = (error: unknown, mask: (t: string) => string): string => {
  const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
  const ctx = error instanceof QajitsuError ? error.context : {};
  const message = error instanceof Error ? error.message : String(error);
  // A message that already lists its issues (CONFIG_INVALID) does not get them twice.
  const list = (
    Array.isArray(ctx["issues"]) ? ctx["issues"] : Array.isArray(ctx["errors"]) ? ctx["errors"] : []
  ).filter((i: unknown) => !message.includes(String(i))) as unknown[];
  return mask(
    // Issues may come with their own marker ("  ! TC-01 ..."); each gets exactly one.
    `Error${code}: ${message}\n${list.map((i) => `  - ${String(i).replace(/^\s*[!✘•-]?\s*/, "")}\n`).join("")}`,
  );
};

/**
 * Exit code for a failure: BLOCKED (2) when the token budget stopped the run (REQ-LLM-07/AC2),
 * otherwise a configuration/framework error (3).
 */
const exitFor = (error: unknown): number => (error instanceof TokenBudgetExceededError ? 2 : 3);

function stageDeps(session: RunSession, ports: RuntimePorts): AgentStageDeps & { save: () => Promise<void> } {
  const usage = runUsage(session);
  return {
    ws: session.ws,
    models: session.models,
    events: session.events,
    usage,
    now: ports.now,
    maskJson: (v) => session.masker.maskJson(v),
    maskText: (t) => session.masker.maskText(t),
    contextSummaries: session.project.config.models.context_summaries,
    save: () => saveRunUsage(session.ws, usage),
  };
}

/**
 * Validates a manually edited plan file and stores it as a new version (REQ-PLAN-04/AC3).
 *
 * @returns The new plan, or the problems found.
 */
async function acceptEditedPlan(
  session: RunSession,
  file: string,
): Promise<{ plan?: Plan; problems: string[] }> {
  let draft;
  try {
    const raw = parse(await readFile(file, "utf8")) as Record<string, unknown>;
    draft = PlanDraftSchema.parse({
      summary: raw["summary"],
      cases: raw["cases"],
      open_questions: raw["open_questions"],
      out_of_scope: raw["out_of_scope"],
    });
    const candidate = parsePlan({ schema: 1, ticket: session.ws.ticket, version: 1, ...draft });
    const issues = checkPlanSources(
      candidate,
      sourceContext(
        await buildChangeContext(session.ws, [], {
          indexCache: codeIndexCache(session.project),
          testIdAttribute: session.project.config.web.test_id_attribute,
        }),
      ),
    );
    if (issues.length > 0) return { problems: formatSourceIssues(issues).split("\n") };
  } catch (error) {
    const issues =
      error instanceof QajitsuError && Array.isArray(error.context["issues"])
        ? (error.context["issues"] as string[])
        : [];
    return {
      problems:
        issues.length > 0
          ? issues
          : [error instanceof Error ? (error.message.split("\n")[0] ?? "invalid plan") : String(error)],
    };
  }
  return {
    plan: await writeConvertedVersion(session, draft, { kind: "user", name: "editor" }),
    problems: [],
  };
}

/**
 * `qajitsu plan <TICKET>`: analyst + planner write `plan.vN.yaml`/`.md`; in a terminal the user then
 * accepts, revises, edits or quits (REQ-PLAN-01..05, REQ-PLAN-04).
 *
 * @returns Exit code: 0 plan written (or approved), 2 token budget exceeded, 3 errors.
 */

/** Tells the project's channels that a plan version waits for a person's review (REQ-PUB-12/AC1): counts from the plan. */
async function tellPlanWaits(
  session: RunSession,
  ports: { readonly fetch: typeof globalThis.fetch; readonly now: () => Date },
  plan: Plan,
): Promise<void> {
  await notifyNow(session, ports, "plan-approval", {
    title: `${session.ws.ticket}: plan v${String(plan.version)} waits for approval`,
    lines: [`${String(plan.cases.length)} case(s), ${String(plan.open_questions.length)} open question(s)`],
  }); // The questions are for the ticket's author; the message says how many, never the agent's wording (ADR-0022).
  if (plan.open_questions.length > 0)
    await notifyNow(session, ports, "author-question", {
      title: `${session.ws.ticket}: ${String(plan.open_questions.length)} open question(s) for the ticket's author`,
      lines: [
        `Plan v${String(plan.version)} asks before it can be approved; the questions are in the console.`,
      ],
    });
}

/** The application's OpenAPI document from the run's worktree, when a repository declares one (REQ-PLAN-09/AC2). */
async function runOpenApi(session: RunSession): Promise<unknown> {
  for (const [alias, repo] of Object.entries(session.project.config.repos)) {
    if (repo.openapi === undefined || session.ws.record.repos[alias] === undefined) continue;
    const text = await readFile(session.ws.path("repos", alias, repo.openapi), "utf8").catch(() => undefined);
    if (text !== undefined) return parse(text) as unknown;
  }
  return undefined;
}

/** Expectations of a plan a test could not compare with (REQ-PLAN-09), from its OpenAPI and the code inventory. */
async function planFlagsOf(session: RunSession, context: ChangeContext): Promise<(plan: Plan) => PlanFlag[]> {
  const openapi = await runOpenApi(session);
  // REQ-EXEC-22/AC8: elements are also checked against the pages recorded before planning.
  const snapshot = context.snapshot ?? (await readPlanSnapshot(session.ws));
  const testData = session.project.config.test_data;
  // REQ-PLAN-12: what code converts itself is not a flag, so the planner is not sent back for it.
  return (plan) =>
    checkPlanExpectations(convertNumericStrings(plan, openapi).plan, {
      openapi,
      inventory: context.ui,
      snapshot,
      // REQ-EXEC-53: with test data the project can create, a case must not read records it never gets.
      testDataKinds: testData
        ? [...Object.keys(testData.kinds), ...(testData.hook ? ["any kind of the data hook"] : [])]
        : undefined,
    });
}

/**
 * Stores a plan version with numbers written as text converted where the OpenAPI document leaves no doubt
 * (REQ-PLAN-12/AC1): the conversions are kept in `run.json` (`planConversions`) and journaled.
 */
/** Reads a draft file (JSON, at most 2 MB) and its SHA-256, as journaled with the draft (REQ-GEN-07/AC6). */
async function readDraft(file: string, cwd: string): Promise<{ json: unknown; sha256: string }> {
  const path = resolve(cwd, file);
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile() || info.size > 2 * 1024 * 1024)
    throw new ConfigError("DRAFT_UNREADABLE", `The draft ${file} is not a file of at most 2 MB.`, {});
  const bytes = await readFile(path);
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ConfigError("DRAFT_NOT_JSON", `The draft ${file} is not JSON.`, {});
  }
  return { json, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function writeConvertedVersion(
  session: RunSession,
  draft: Parameters<typeof writePlanVersion>[1],
  actor: { readonly kind: "agent" | "user"; readonly name: string },
): Promise<Plan> {
  const { plan: converted, conversions } = convertNumericStrings(draft, await runOpenApi(session));
  const plan = await writePlanVersion(session.ws, converted);
  if (conversions.length > 0) {
    const previous = (session.ws.record.data["planConversions"] ?? {}) as Record<string, unknown>;
    await session.ws.update({
      data: {
        ...session.ws.record.data,
        planConversions: { ...previous, [`v${String(plan.version)}`]: conversions },
      },
    });
    session.events.emit("plan", actor, "plan.converted", { version: plan.version, conversions });
  }
  return plan;
}

/** The conversions code made in a plan version, as lines next to the plan (REQ-PLAN-12/AC1). */
function conversionLines(session: RunSession, plan: Plan): string | undefined {
  const all = (session.ws.record.data["planConversions"] ?? {}) as Record<
    string,
    Parameters<typeof formatNumericConversions>[0]
  >;
  const mine = all[`v${String(plan.version)}`] ?? [];
  return mine.length > 0
    ? `Numbers written as text, converted by code (${String(mine.length)}):\n${formatNumericConversions(mine)}`
    : undefined;
}

/** What of the ticket and the change no case covers (REQ-PLAN-14), from the ticket and the run's analysis. */
async function coverageOf(
  session: RunSession,
  context: ChangeContext,
): Promise<(plan: Plan) => CoverageGap[]> {
  const analysis = AnalysisSchema.safeParse(
    JSON.parse(await readFile(session.ws.path("analysis.json"), "utf8").catch(() => "null")) as unknown,
  );
  const endpoints = analysis.success ? analysis.data.endpoints : [];
  return (plan) =>
    checkPlanCoverage(plan, { acceptanceCriteria: context.ticket.acceptanceCriteria, endpoints });
}

/** Records what was approved although no case covers it (REQ-PLAN-14/AC4). */
async function recordCoverageGaps(
  session: RunSession,
  gaps: readonly CoverageGap[],
  approver: string,
): Promise<void> {
  if (gaps.length === 0) return;
  await session.ws.update({
    data: { ...session.ws.record.data, planCoverage: { confirmedBy: approver, gaps: [...gaps] } },
  });
  session.events.emit("approve", { kind: "user", name: approver }, "plan.coverage_confirmed", {
    gaps: gaps.map((g) => g.id),
  });
}

/** One line per gap, as the approval flow and its comments show them. */
const gapLines = (gaps: readonly CoverageGap[]): string[] =>
  gaps.map((g) => (g.kind === "criterion" ? `${g.id} "${g.text ?? ""}"` : `${g.id} changed in the diff`));

/**
 * What a reviewer of a plan version must see besides its cases (REQ-FLOW-03/AC1): what no case covers (REQ-PLAN-14)
 * and the expectations code cannot check as written (REQ-PLAN-09), one line each.
 */
export async function planRisks(
  session: RunSession,
  plan: Plan,
): Promise<{ readonly gaps: string[]; readonly flags: string[] }> {
  const context = await buildChangeContext(session.ws, [], {
    indexCache: codeIndexCache(session.project),
    testIdAttribute: session.project.config.web.test_id_attribute,
  });
  const flags = (await planFlagsOf(session, context))(plan);
  const gaps = (await coverageOf(session, context))(plan);
  return {
    gaps: gapLines(gaps),
    flags:
      flags.length > 0
        ? formatPlanFlags(flags)
            .split("\n")
            .filter((l) => l.trim() !== "")
        : [],
  };
}

/** Flags one per line, without the review's marker. */
const flagLines = (flags: readonly PlanFlag[]): string[] =>
  formatPlanFlags(flags)
    .split("\n")
    .map((l) => l.replace(/^\s*!\s*/, ""))
    .filter((l) => l !== "");

/** What a person confirms against the recorded pages, for the review and the approval; empty without any. */
const advisoryLines = (flags: readonly PlanFlag[]): string => {
  const advisory = flags.filter((f) => isAdvisoryFlag(f));
  return advisory.length === 0
    ? ""
    : `To confirm against the recorded pages, not blocking (${String(advisory.length)}):\n${formatPlanFlags(advisory)}\n`;
};

/** Records what was approved although code could not check it (REQ-PLAN-09/AC4). */
async function recordPlanFlags(
  session: RunSession,
  flags: readonly PlanFlag[],
  approver: string,
): Promise<void> {
  if (flags.length === 0) return;
  await session.ws.update({
    data: {
      ...session.ws.record.data,
      planFlags: { confirmedBy: approver, flags: session.masker.maskJson(flags) },
    },
  });
  session.events.emit("approve", { kind: "user", name: approver }, "plan.flags_confirmed", {
    flags: flags.length,
  });
}

/**
 * Computes the application map around the change from every past run of the project and stores it in
 * `map/around.json` (REQ-OBS-08). The planner may propose regression cases for it; a map that cannot be built is
 * reported and planning continues without it.
 */
async function writeMapAround(
  session: RunSession,
  ports: RuntimePorts,
  analysis: Analysis,
  context: ChangeContext,
  io: CommandIO,
): Promise<MapAround | undefined> {
  try {
    const map = await collectAppMap(session.project, ports);
    if (map.nodes.length === 0) return undefined;
    const around = mapAroundChange(map, {
      endpoints: analysis.endpoints.map((e) => (e.method ? `${e.method.toUpperCase()} ${e.path}` : e.path)),
      screens: analysis.screens.map((s) => s.name),
      files: context.repos.flatMap((r) => r.files.map((f) => f.path)),
    });
    await mkdir(session.ws.path("map"), { recursive: true });
    await writeFile(session.ws.path("map", "around.json"), `${JSON.stringify(around, null, 2)}\n`);
    session.events.emit("plan", { kind: "system", name: "orchestrator" }, "map.around", {
      changed: around.changed.length,
      untested: around.untested.length,
      transitions: around.transitions.length,
    });
    if (around.untested.length > 0)
      io.write(
        `Application map: ${String(around.untested.length)} never tested screen(s) or endpoint(s) next to the change.\n`,
      );
    return around;
  } catch (error) {
    io.writeError(
      `Warning: the application map is not available (${session.masker.maskText(error instanceof Error ? error.message : String(error))}); planning continues without it.\n`,
    );
    return undefined;
  }
}

export async function runPlan(
  rawKey: string,
  options: PlanOptions,
  io: CommandIO,
  ports: RuntimePorts & ModelPorts & KnowledgePorts & SnapshotPorts,
  review: ReviewPorts,
): Promise<number> {
  const masker = ports.masker ?? createMasker();
  let session: RunSession | undefined;
  let closeKnowledge: () => Promise<void> = () => Promise.resolve();
  let saveUsage: (() => Promise<void>) | undefined;
  try {
    session = await openSession(rawKey, options.run, io.cwd, ports, masker);
    // REQ-FLOW-06/AC2: no spending on a ledger the journals do not prove.
    await assertLedgerTrusted(session);
    const ws = session.ws;
    if (!ws.record.checkpoints.some((c) => c.stage === "fetch")) {
      throw new ConfigError(
        "RUN_NOT_FETCHED",
        `Run ${ws.runId} has no fetched context; run 'qajitsu fetch' first.`,
        {},
      );
    }
    if (ws.record.data["approval"] !== undefined) {
      throw new ConfigError(
        "PLAN_ALREADY_APPROVED",
        "The plan of this run is approved and frozen; start a new run to plan again.",
        {},
      );
    }
    const docs = await openRunKnowledge(session.project, masker, session.resolveSecret, io, ports);
    closeKnowledge = docs.close;
    const deps = {
      ...stageDeps(session, ports),
      ...(docs.access ? { knowledge: docs.access } : {}),
      ...(docs.semantic ? { semantic: docs.semantic } : {}),
    };
    saveUsage = deps.save;
    const depthOption = options.depth === undefined ? undefined : DepthSchema.safeParse(options.depth);
    if (depthOption && !depthOption.success)
      throw new ConfigError("PLAN_DEPTH_INVALID", "--depth must be smoke, standard or full.", {});
    const depth = depthOption?.data ?? DepthSchema.optional().parse(ws.record.data["depth"]);
    if (depthOption?.success) await ws.update({ data: { ...ws.record.data, depth: depthOption.data } });
    // Every model this command needs is checked before any work: a model that cannot plan is named at once, not after
    // the analysis and the page recording (dogfood pass 2026-10-25).
    // REQ-GEN-07/AC2: a draft from outside calls no model, so it needs none.
    const external = options.draft !== undefined;
    if (!external) {
      await modelForRole(session.models, "analyst");
      await modelForRole(session.models, "planner");
    }
    const draftBy = (options.draftBy ?? "external agent").slice(0, 200);
    const knowledge = await loadKnowledge(knowledgeDir(session.project), (t) => masker.containsSecret(t));
    let context = await buildChangeContext(ws, knowledge, {
      indexCache: codeIndexCache(session.project),
      testIdAttribute: session.project.config.web.test_id_attribute,
    });
    // REQ-CTX-20/AC5: what people taught earlier runs of the project reaches the analyst and planner as context.
    context = { ...context, lessons: await collectLessons(ws.root, { exclude: ws.runId }) };
    // REQ-EXEC-48/AC1: the GraphQL operations of the analysed commit; an endpoint is introspected on the environment.
    const graphqlEnv = await resolveEnvironment({
      config: session.project.config,
      qaDir: session.project.qaDir,
      env: options.env ?? session.project.config.environments.default,
    }).catch(() => undefined);
    const graphql = await graphqlSchemaOf(session, { env: graphqlEnv, fetch: ports.fetch }).catch(
      (error: unknown) => {
        io.writeError(`GraphQL schema not read: ${error instanceof Error ? error.message : String(error)}\n`);
        return undefined;
      },
    );
    if (graphql)
      context = {
        ...context,
        graphql: { operations: graphqlOperations(graphql.schema), source: graphql.source },
      };
    // REQ-EXEC-50/AC1: the SOAP operations of the analysed commit's WSDL.
    const soap = await soapContractOf(session).catch((error: unknown) => {
      io.writeError(`WSDL not read: ${error instanceof Error ? error.message : String(error)}\n`);
      return undefined;
    });
    if (soap)
      context = {
        ...context,
        soap: { operations: soap.operations, elements: soap.elements, source: soap.source },
      };
    // REQ-EXEC-53: the kinds of test data this project can create for a case.
    const testData = session.project.config.test_data;
    if (testData)
      context = {
        ...context,
        testData: { kinds: Object.keys(testData.kinds), hook: testData.hook !== undefined },
      };
    // REQ-GEN-07/AC2: drafts from outside are read, scanned for secrets and checked before anything is written; the
    // analysis is written only together with the accepted plan version, so a refused draft leaves the run as it was.
    let planDraftIn: { readonly json: unknown; readonly sha256: string } | undefined;
    let analysisIn: { readonly value: Analysis; readonly sha256: string } | undefined;
    const draftOptions = { maxAgeDays: deps.knowledge?.maxAgeDays, now: ports.now() };
    const events = session.events;
    const refuse = (what: "Plan" | "Analysis", problems: readonly string[], sha: string): number => {
      io.write(
        `${what} draft refused (${String(problems.length)} problem(s)); fix them and send it again:\n`,
      );
      for (const p of problems) io.write(`  - ${p}\n`);
      events.emit("plan", { kind: "agent", name: "external" }, "plan.draft_refused", {
        draft: what.toLowerCase(),
        sha256: sha,
        by: draftBy,
        problems: problems.length,
      });
      return 2;
    };
    // The project's secrets as the masker knows them, and anything shaped like a credential.
    const secretIn = (json: unknown): boolean => {
      const text = JSON.stringify(json);
      return masker.containsSecret(text) || maskCredentials(text) !== text;
    };
    const SECRET =
      "it contains a secret (a credential, or a value of the project's secrets); a draft never carries one";
    if (options.draft !== undefined) {
      if (options.revise !== undefined)
        throw new ConfigError(
          "DRAFT_WITH_REVISE",
          "--draft is a whole new version and --revise asks a model for one; use one of them.",
          {},
        );
      planDraftIn = await readDraft(options.draft, io.cwd);
      if (secretIn(planDraftIn.json)) return refuse("Plan", [SECRET], planDraftIn.sha256);
      if (options.analysisDraft !== undefined) {
        if (
          await stat(ws.path("analysis.json")).then(
            () => true,
            () => false,
          )
        )
          throw new ConfigError(
            "ANALYSIS_EXISTS",
            `Run ${ws.runId} has its analysis already; a draft never replaces it (start a new run for a new analysis).`,
            {},
          );
        const a = await readDraft(options.analysisDraft, io.cwd);
        if (secretIn(a.json)) return refuse("Analysis", [SECRET], a.sha256);
        const checked = checkAnalysisDraft(a.json, context, draftOptions);
        if (!checked.ok) return refuse("Analysis", checked.problems, a.sha256);
        analysisIn = { value: checked.value, sha256: a.sha256 };
      }
      const early = checkPlanDraft(planDraftIn.json, context, draftOptions);
      if (!early.ok) return refuse("Plan", early.problems, planDraftIn.sha256);
    } else if (options.analysisDraft !== undefined)
      throw new ConfigError("ANALYSIS_NEEDS_DRAFT", "--analysis goes with --draft.", {});
    let analysis: Analysis;
    if (analysisIn !== undefined) analysis = analysisIn.value;
    else
      try {
        analysis = AnalysisSchema.parse(JSON.parse(await readFile(ws.path("analysis.json"), "utf8")));
      } catch {
        if (external)
          throw new ConfigError(
            "ANALYSIS_DRAFT_REQUIRED",
            `Run ${ws.runId} has no analysis yet: send one with --analysis <file> together with the plan draft.`,
            {},
          );
        io.write("Analysing the change…\n");
        analysis = await runAnalyst(deps, context);
        await deps.save();
      }
    // REQ-PLAN-13: before the first plan, code checks that the ticket can be tested at all.
    const planned = await readPlan(ws).then(
      () => true,
      () => false,
    );
    if (!planned && ws.record.data["readiness"] === undefined) {
      const readiness = await runReadinessGate(session, io, {
        analysis,
        env: options.env,
        publisher: publisherFor(session, ports),
        now: ports.now,
      });
      if (readiness.result !== "READY") {
        if (options.overrideReadiness === undefined) {
          io.write(
            `No plan for ${ws.ticket}: answer the questions in the ticket and run qajitsu plan ${ws.ticket} again in a new run, or plan anyway with --override-readiness "<reason>".\n`,
          );
          // REQ-PLAN-13/AC2: in the team's workflow the ticket waits for its author in "needs info".
          const workflow = runWorkflow(session, ports);
          if (workflow)
            await moveToRole(
              session,
              io,
              workflow,
              publisherFor(session, ports),
              "needs_info",
              `readiness ${readiness.result}`,
            );
          return 2;
        }
        await recordReadinessOverride(session, {
          user: review.user,
          reason: options.overrideReadiness,
          result: readiness.result,
          now: ports.now,
        });
        io.write(
          session.masker.maskText(
            `Planning although the ticket is ${readiness.result}: ${options.overrideReadiness}\n`,
          ),
        );
      }
    } else if (!planned && options.overrideReadiness !== undefined) {
      const recorded = (ws.record.data["readiness"] as { result?: string } | undefined)?.result;
      if (recorded !== undefined && recorded !== "READY")
        await recordReadinessOverride(session, {
          user: review.user,
          reason: options.overrideReadiness,
          result: recorded,
          now: ports.now,
        });
    } else if (!planned) {
      const recorded = (ws.record.data["readiness"] as { result?: string } | undefined)?.result;
      if (
        recorded !== undefined &&
        recorded !== "READY" &&
        ws.record.data["readinessOverride"] === undefined
      ) {
        io.write(
          `No plan for ${ws.ticket}: the readiness gate found it ${recorded} (readiness.json); plan anyway with --override-readiness "<reason>".\n`,
        );
        return 2;
      }
    }
    const mapAround = await writeMapAround(session, ports, analysis, context, io);
    if (mapAround) context = { ...context, mapAround };
    // REQ-EXEC-22/AC7: without the code, the planner names elements as the environment's pages show them.
    const pages = await planSnapshot(session, io, ports, {
      env: options.env,
      force: options.snapshot === true,
      build: options.build === true,
      paths: context.ui?.pages,
      web: analysis.change_type.includes("web") || session.project.config.test_types.includes("web"),
    });
    if (pages) context = { ...context, snapshot: pages };
    const flagsOf = await planFlagsOf(session, context);
    const gapsOf = await coverageOf(session, context);

    let current: Plan | undefined;
    try {
      current = (await readPlan(ws)).plan;
    } catch {
      current = undefined;
    }
    let instruction = options.revise;
    // Who asked for a revision and what, as the interactive review records it (masked by the journal).
    if (current && instruction !== undefined)
      session.events.emit("plan", { kind: "user", name: review.user }, "plan.revision_requested", {
        instruction,
      });
    // REQ-GEN-07/AC2: an external draft is checked like the planner's answer, plus the plan-quality flags code cannot
    // check; a clean one becomes the next version for a person to review (never approved here).
    if (planDraftIn !== undefined) {
      // Checked again with everything the planner would have had (map around the change, recorded pages).
      const checked = checkPlanDraft(planDraftIn.json, context, draftOptions);
      const asPlan = checked.ok
        ? PlanSchema.parse({ schema: 1, ticket: ws.ticket, version: 1, ...checked.value })
        : undefined;
      const problems = checked.ok
        ? (asPlan === undefined ? [] : flagsOf(asPlan))
            .filter((f) => !isAdvisoryFlag(f))
            .map((f) => formatPlanFlags([f]))
        : checked.problems;
      if (!checked.ok || problems.length > 0) return refuse("Plan", problems, planDraftIn.sha256);
      const external = { kind: "agent", name: "external" } as const;
      if (analysisIn !== undefined) {
        await writeFile(ws.path("analysis.json"), `${JSON.stringify(analysisIn.value, null, 2)}\n`, "utf8");
        session.events.emit("analyze", external, "analysis.draft_accepted", {
          sha256: analysisIn.sha256,
          by: draftBy,
        });
      }
      if (checked.filledEvidence.length > 0)
        session.events.emit("plan", external, "plan.evidence_filled", {
          cases: checked.filledEvidence,
          by: draftBy,
        });
      const sha256 = planDraftIn.sha256;
      const next = await writeConvertedVersion(
        session,
        depth ? applyDepth(checked.value, depth) : checked.value,
        external,
      );
      // REQ-GEN-07/AC2 + INV-3: a version from outside is approved only by its number, so it never lands under a person's
      // approval of the version they reviewed.
      const known = z.array(z.number()).catch([]).parse(ws.record.data["externalPlanVersions"]);
      await ws.update({ data: { ...ws.record.data, externalPlanVersions: [...known, next.version] } });
      session.events.emit("plan", external, "plan.draft_accepted", {
        version: next.version,
        sha256,
        by: draftBy,
      });
      session.events.emit("plan", external, "plan.version", {
        version: next.version,
        cases: next.cases.length,
      });
      io.write(
        `Plan v${String(next.version)} from ${draftBy}: ${String(next.cases.length)} case(s), ${String(next.open_questions.length)} open question(s), waiting for a person's review\n${ws.path("plan", `plan.v${String(next.version)}.md`)}\n`,
      );
      // REQ-EXEC-22/AC11: the person reviewing the version sees what only they can confirm.
      io.write(advisoryLines(flagsOf(next)));
      await tellPlanWaits(session, ports, next);
      return 0;
    }
    // A console job writes the plan and stops: its review is the console's page (ADR-0020), never a loop here.
    const reviewHere = io.ask !== undefined && io.mode !== "job";
    if (current && instruction === undefined && !reviewHere) {
      io.write(
        `Plan v${String(current.version)} exists: ${ws.path("plan", `plan.v${String(current.version)}.md`)}\n`,
      );
      return 0;
    }
    for (;;) {
      if (!current || instruction !== undefined) {
        io.write(current ? `Revising plan v${String(current.version)}…\n` : "Writing the test plan…\n");
        const draft = await runPlanner(
          { ...deps, planQuality: flagsOf },
          context,
          analysis,
          current && instruction !== undefined ? { previous: current, instruction } : undefined,
        );
        await deps.save();
        // REQ-PLAN-08/AC1: code selects the cases for the depth and records why; the person reviews that selection.
        const next = await writeConvertedVersion(session, depth ? applyDepth(draft, depth) : draft, {
          kind: "agent",
          name: "planner",
        });
        session.events.emit("plan", { kind: "agent", name: "planner" }, "plan.version", {
          version: next.version,
          cases: next.cases.length,
        });
        if (current)
          io.write(
            `Changes v${String(current.version)} → v${String(next.version)}:\n${formatPlanDiff(diffPlans(current, next))}\n`,
          );
        current = next;
        instruction = undefined;
      }
      const mdFile = ws.path("plan", `plan.v${String(current.version)}.md`);
      io.write(
        `Plan v${String(current.version)}: ${String(current.cases.length)} case(s), ${String(current.open_questions.length)} open question(s)\n${mdFile}\n`,
      );
      for (const q of current.open_questions) io.write(`  ? ${q.id}: ${q.question}\n`);
      // REQ-PLAN-11/AC3+AC6: what a person accepted from exploration, and what of it no case covers.
      for (const line of await explorationLines(current, session)) io.write(`${line}\n`);
      // REQ-PLAN-12/AC1: what code converted, next to the plan.
      const converted = conversionLines(session, current);
      if (converted) io.write(`${converted}\n`);
      // REQ-PLAN-09/AC3: what code cannot check, next to the plan.
      const flags = flagsOf(current);
      const blocking = flags.filter((f) => !isAdvisoryFlag(f));
      if (blocking.length > 0)
        io.write(
          `Cannot be checked as written (${String(blocking.length)}):\n${formatPlanFlags(blocking)}\n`,
        );
      io.write(advisoryLines(flags));
      // REQ-PLAN-14/AC3: what of the ticket and the change no case covers, next to the plan.
      const gaps = gapsOf(current);
      // REQ-PLAN-16, REQ-LLM-14/AC2: what code found in this version, for the plan and agent metrics.
      session.events.emit("plan", { kind: "system", name: "orchestrator" }, "plan.coverage", {
        version: current.version,
        flags: flags.length,
        gaps: gaps.length,
      });
      if (gaps.length > 0)
        io.write(`Not covered by any case (${String(gaps.length)}):\n${formatCoverageGaps(gaps)}\n`);
      // REQ-NFR-11/AC3: a stage over its time budget is a warning, never a status.
      await warnStageBudgets(session, io, ["analyze", "plan"]);
      if (!io.ask || !reviewHere) {
        await tellPlanWaits(session, ports, current);
        return 0;
      }

      const answer = (await io.ask("[a]ccept, [r]evise, [e]dit, [q]uit? ")).trim().toLowerCase();
      if (answer === "a" || answer === "accept") {
        let confirm = false;
        if (current.open_questions.length > 0) {
          confirm =
            (
              await io.ask(
                `Approve with ${String(current.open_questions.length)} open question(s)? Type 'yes' to confirm: `,
              )
            ).trim() === "yes";
          if (!confirm) continue;
        }
        // REQ-PLAN-09/AC4: approving what code cannot check is a decision of its own, recorded with the approval.
        if (
          flags.length > 0 &&
          (
            await io.ask(
              `Approve with ${String(flags.length)} expectation(s) that cannot be checked as written? Type 'yes' to confirm: `,
            )
          ).trim() !== "yes"
        )
          continue;
        // REQ-PLAN-14/AC4: leaving part of the ticket or the change untested is a decision of its own.
        if (
          gaps.length > 0 &&
          (
            await io.ask(
              `Approve with ${String(gaps.length)} item(s) no case covers? Type 'yes' to confirm: `,
            )
          ).trim() !== "yes"
        )
          continue;
        const issues = checkPlanSources(current, sourceContext(context));
        if (issues.length > 0) {
          io.write(
            `The plan has ungrounded sources and cannot be approved:\n${formatSourceIssues(issues)}\n`,
          );
          continue;
        }
        // REQ-PLAN-10/AC3: the person's decision is a step of the approval record like any other.
        const comment = await approvalCommenter(session, io, publisherFor(session, ports));
        await recordReviewApproval(session, io, {
          plan: current,
          planText: (await readPlan(ws, current.version)).text,
          person: review.user,
          now: ports.now,
          comment,
        });
        // Approve exactly the version the user reviewed, never whatever is newest on disk.
        const approval = await approvePlan(ws, {
          approver: review.user,
          now: ports.now,
          version: current.version,
          confirmOpenQuestions: confirm,
        });
        session.events.emit("approve", { kind: "user", name: review.user }, "plan.approved", { ...approval });
        await recordPlanFlags(session, flags, review.user);
        await recordCoverageGaps(session, gaps, review.user);
        await recordApprovalContext(session);
        await comment?.(
          "approval-frozen",
          `QAJitsu plan v${String(approval.version)} of ${ws.ticket} approved and frozen (run ${ws.runId})`,
          [`Approved by ${review.user}.`, `Plan sha256 ${approval.sha256}`, `At ${approval.at}`],
        );
        io.write(`Approved plan v${String(approval.version)} (sha256 ${approval.sha256.slice(0, 16)}…)\n`);
        return 0;
      }
      if (answer === "r" || answer === "revise") {
        instruction = (await io.ask("What should change? ")).trim();
        session.events.emit("plan", { kind: "user", name: review.user }, "plan.revision_requested", {
          instruction,
        });
        if (instruction === "") instruction = undefined;
        continue;
      }
      if ((answer === "e" || answer === "edit") && review.openEditor) {
        const draftFile = ws.path("plan", "plan.edit.yaml");
        await copyFile(ws.path("plan", `plan.v${String(current.version)}.yaml`), draftFile);
        await review.openEditor(draftFile);
        const { plan, problems } = await acceptEditedPlan(session, draftFile);
        if (!plan) {
          io.write(`The edited plan was rejected:\n${problems.map((p) => `  - ${p}`).join("\n")}\n`);
          continue;
        }
        session.events.emit("plan", { kind: "user", name: review.user }, "plan.edited", {
          version: plan.version,
        });
        io.write(
          `Changes v${String(current.version)} → v${String(plan.version)}:\n${formatPlanDiff(diffPlans(current, plan))}\n`,
        );
        current = plan;
        continue;
      }
      if (answer === "q" || answer === "quit") return 0;
    }
  } catch (error) {
    if (error instanceof AgentOutputError)
      io.writeError("The model did not produce a valid result; nothing was guessed.\n");
    if (error instanceof TokenBudgetExceededError && session) {
      // What the calls before the stop cost belongs to the run (REQ-LLM-09/AC4).
      await saveUsage?.();
      await session.ws.update({
        status: "failed",
        // REQ-FLOW-06/AC6: a stopped model stage is BLOCKED with the scope, spent amount, limit and period.
        data: {
          ...session.ws.record.data,
          blocked: {
            reason: error.code,
            detail: masker.maskText(error.message),
            ...(isScopeBudgetStop(error) ? { budget: error.context } : {}),
          },
        },
      });
    }
    io.writeError(formatError(error, (t) => masker.maskText(t)));
    return exitFor(error);
  } finally {
    await closeKnowledge();
  }
}

/**
 * Stores an edited plan as a new version (REQ-PLAN-04/AC3, REQ-WEB-07/AC3): the same checks as editing in `qajitsu
 * plan` (schema, grounded sources); an approved plan is never edited.
 *
 * @param rawKey - The ticket.
 * @param options - The run and the edited plan as YAML.
 * @returns 0 stored, 2 rejected (the problems are written), 3 errors.
 */
export async function applyPlanEdit(
  rawKey: string,
  options: { readonly run?: string | undefined; readonly text: string },
  io: CommandIO,
  ports: RuntimePorts & ModelPorts,
  review: ReviewPorts,
): Promise<number> {
  const masker = ports.masker ?? createMasker();
  try {
    const session = await openSession(rawKey, options.run, io.cwd, ports, masker);
    const { ws } = session;
    if (ws.record.data["approval"] !== undefined)
      throw new ConfigError(
        "PLAN_ALREADY_APPROVED",
        "The plan of this run is approved and frozen; it is not edited.",
        {},
      );
    const current = await readPlan(ws).then(
      (r) => r.plan,
      () => undefined,
    );
    if (!current) throw new ConfigError("PLAN_MISSING", "This run has no plan to edit yet.", {});
    const draftFile = ws.path("plan", "plan.edit.yaml");
    await writeFile(draftFile, options.text, "utf8");
    const { plan, problems } = await acceptEditedPlan(session, draftFile);
    if (!plan) {
      io.write(`The edited plan was rejected:\n${problems.map((p) => `  - ${p}`).join("\n")}\n`);
      return 2;
    }
    session.events.emit("plan", { kind: "user", name: review.user }, "plan.edited", {
      version: plan.version,
    });
    io.write(
      `Plan v${String(plan.version)} stored. Changes v${String(current.version)} → v${String(plan.version)}:\n${formatPlanDiff(diffPlans(current, plan))}\n`,
    );
    await anchorJournal(session);
    return 0;
  } catch (error) {
    io.writeError(formatError(error, (t) => masker.maskText(t)));
    return 3;
  }
}

/**
 * What code cannot check or asks a person to confirm in a plan version, for the console's review before its approve
 * button (REQ-EXEC-22/AC11), by the checks `qj approve` runs.
 */
export async function planFlagsForReview(
  rawKey: string,
  options: { readonly run: string; readonly version: number },
  io: CommandIO,
  ports: RuntimePorts & ModelPorts,
): Promise<string[]> {
  const masker = ports.masker ?? createMasker();
  const session = await openSession(rawKey, options.run, io.cwd, ports, masker);
  const { plan } = await readPlan(session.ws, options.version);
  const context = await buildChangeContext(session.ws, [], {
    indexCache: codeIndexCache(session.project),
    testIdAttribute: session.project.config.web.test_id_attribute,
  });
  return flagLines((await planFlagsOf(session, context))(plan)).map((l) => masker.maskText(l));
}

/** Options of `qajitsu approve`. */
export interface ApproveOptions {
  readonly run?: string | undefined;
  readonly version?: string | undefined;
  readonly confirmOpenQuestions?: boolean | undefined;
  /** Approve although code flags expectations it cannot check (REQ-PLAN-09/AC4). */
  readonly confirmPlaceholders?: boolean | undefined;
  /** Approve although no case covers some criteria or changed endpoints (REQ-PLAN-14/AC4). */
  readonly confirmUncovered?: boolean | undefined;
  /** Who approves, e.g. the reviewer of a GitHub protected environment or a `/qa approve` comment (CI). */
  readonly approver?: string | undefined;
  /**
   * Reuse the plan approved in this earlier run of the ticket (new commits, same ticket) when the ticket
   * did not change since; otherwise refused (REQ-CI-03/AC4). Never approves a new plan.
   */
  readonly reuseFrom?: string | undefined;
  /** A person approves now, in place of the model steps of the approval flow (REQ-PLAN-10/AC2). */
  readonly person?: boolean | undefined;
}

/**
 * `qajitsu approve <TICKET>`: freezes a plan version without the interactive loop, e.g. in CI
 * (REQ-PLAN-06, REQ-PLAN-05/AC2). The version is re-validated and its sources re-checked first.
 */
export async function runApprove(
  rawKey: string,
  options: ApproveOptions,
  io: CommandIO,
  ports: RuntimePorts & ModelPorts,
  review: ReviewPorts,
): Promise<number> {
  const masker = ports.masker ?? createMasker();
  try {
    const session = await openSession(rawKey, options.run, io.cwd, ports, masker);
    // REQ-FLOW-06/AC2: no spending on a ledger the journals do not prove.
    await assertLedgerTrusted(session);
    const approver = options.approver ?? review.user;
    if (options.reuseFrom !== undefined) {
      const reused = await reuseApprovedPlan(session, options.reuseFrom, approver, ports.now);
      io.write(
        `Reused plan v${String(reused.version)} approved in run ${reused.from}; sha256 ${reused.sha256}\n`,
      );
      await anchorJournal(session);
      return 0;
    }
    const version = options.version === undefined ? undefined : Number(options.version);
    const { plan, text } = await readPlan(session.ws, version);
    if (
      version === undefined &&
      z
        .array(z.number())
        .catch([])
        .parse(session.ws.record.data["externalPlanVersions"])
        .includes(plan.version)
    )
      throw new ConfigError(
        "PLAN_VERSION_REQUIRED",
        `Plan v${String(plan.version)} was written by an external agent; approve it by its number after reviewing it: --version ${String(plan.version)}.`,
        {},
      );
    const context = await buildChangeContext(session.ws, [], {
      indexCache: codeIndexCache(session.project),
      testIdAttribute: session.project.config.web.test_id_attribute,
    });
    const issues = checkPlanSources(plan, sourceContext(context));
    if (issues.length > 0) {
      throw new ConfigError("PLAN_SOURCES_INVALID", "The plan has ungrounded sources.", {
        issues: formatSourceIssues(issues).split("\n"),
      });
    }
    // REQ-PLAN-09/AC4: expectations code cannot check need an explicit confirmation.
    // Advisory flags are shown with the plan; only expectations code cannot check block the approval.
    const allFlags = (await planFlagsOf(session, context))(plan);
    const flags = allFlags.filter((f) => !isAdvisoryFlag(f));
    io.write(advisoryLines(allFlags));
    // REQ-PLAN-14/AC4: what no case covers needs its own confirmation.
    const gaps = (await coverageOf(session, context))(plan);
    const checkPerson = (): void => {
      if (gaps.length > 0 && options.confirmUncovered !== true)
        throw new ConfigError(
          "PLAN_UNCOVERED",
          `${String(gaps.length)} item(s) of the ticket or the change are covered by no case; add cases or exclusions with a reason, or approve with --confirm-uncovered.`,
          { issues: gapLines(gaps) },
        );
      if (flags.length > 0 && options.confirmPlaceholders !== true)
        throw new ConfigError(
          "PLAN_UNCHECKABLE",
          `${String(flags.length)} expectation(s) cannot be checked as written; revise the plan, or approve them with --confirm-placeholders.`,
          { issues: formatPlanFlags(flags).split("\n") },
        );
      if (plan.open_questions.length > 0 && options.confirmOpenQuestions !== true)
        throw new ConfigError(
          "PLAN_OPEN_QUESTIONS",
          `Plan v${String(plan.version)} has ${String(plan.open_questions.length)} open question(s); confirm explicitly to approve.`,
          { questions: plan.open_questions.map((q) => q.id) },
        );
    };
    // REQ-PLAN-10: the project's approval flow (person and model steps) decides before the plan is frozen.
    const comment = await approvalCommenter(session, io, publisherFor(session, ports));
    const flow = await runApprovalFlow(session, io, {
      comment,
      deps: stageDeps(session, ports),
      plan,
      planText: text,
      context,
      flags: flagLines(flags),
      toConfirm: flagLines(allFlags.filter((f) => f.kind === "later-screen")),
      gaps: gapLines(gaps),
      person: approver,
      asPerson: options.person === true,
      checkPerson,
      now: ports.now,
    });
    if (!flow.approve) {
      await anchorJournal(session);
      return flow.exitCode;
    }
    const approval = await approvePlan(session.ws, {
      approver: flow.approver,
      now: ports.now,
      ...(version === undefined ? {} : { version }),
      confirmOpenQuestions: options.confirmOpenQuestions === true,
      modelOnly: flow.modelOnly,
    });
    session.events.emit(
      "approve",
      flow.modelOnly ? { kind: "agent", name: flow.approver } : { kind: "user", name: approver },
      "plan.approved",
      { ...approval },
    );
    // The warnings the approval showed are kept with the confirmed flags, each with its kind (REQ-EXEC-22/AC11).
    await recordPlanFlags(session, allFlags, flow.approver);
    await recordCoverageGaps(session, gaps, flow.approver);
    await comment?.(
      "approval-frozen",
      `QAJitsu plan v${String(approval.version)} of ${session.ws.ticket} approved and frozen (run ${session.ws.runId})`,
      [
        flow.modelOnly
          ? `Approved by a model only (${flow.approver.replace(/^model:/, "")}): no person approved it.`
          : `Approved by ${flow.approver}.`,
        `Plan sha256 ${approval.sha256}`,
        `At ${approval.at}`,
      ],
    );
    await recordApprovalContext(session);
    io.write(
      `Approved plan v${String(approval.version)} of ${session.ws.ticket} run ${session.ws.runId}${
        flow.modelOnly ? `, approved by a model only (${flow.approver.replace(/^model:/, "")})` : ""
      }\nsha256 ${approval.sha256}\n${join(session.ws.dir, "plan", "plan.approved.yaml")}\n`,
    );
    // REQ-OBS-03: export what this command added to the journal; telemetry never changes the result.
    await anchorJournal(session);
    const telemetry = await exportRunTelemetry(session, ports.fetch);
    if (telemetry?.error !== undefined) io.writeError(`Telemetry export failed: ${telemetry.error}\n`);
    return 0;
  } catch (error) {
    io.writeError(formatError(error, (t) => masker.maskText(t)));
    return 3;
  }
}

/**
 * Copies the plan approved in an earlier run of the same ticket into this run and approves it again with
 * the same bytes (REQ-CI-03/AC4): only when the ticket snapshot is identical, and only a plan that a person
 * approved before. The SHA-256 must match the original approval.
 *
 * @throws {ConfigError} `REUSE_NOT_APPROVED`, `TICKET_CHANGED`, `REUSE_HASH_MISMATCH`.
 */
async function reuseApprovedPlan(
  session: RunSession,
  sourceRunId: string,
  approver: string,
  now: () => Date,
): Promise<{ version: number; sha256: string; from: string }> {
  const { ws } = session;
  // `latest`: the newest earlier run of the ticket that a person approved.
  if (sourceRunId === "latest") {
    const runs = (await readRunIndex(ws.root, ws.ticket)).runs.filter((r) => r.runId !== ws.runId).reverse();
    let found: string | undefined;
    for (const r of runs) {
      const candidate = await openRunWorkspace(ws.root, ws.ticket, r.runId).catch(() => undefined);
      if (candidate?.record.data["approval"] !== undefined) {
        found = r.runId;
        break;
      }
    }
    if (found === undefined)
      throw new ConfigError("REUSE_NOT_APPROVED", `No earlier run of ${ws.ticket} has an approved plan.`, {});
    sourceRunId = found;
  }
  const source = await openRunWorkspace(ws.root, ws.ticket, sourceRunId);
  const original = source.record.data["approval"] as
    { version: number; sha256: string; approver: string; modelOnly?: boolean } | undefined;
  if (!original) throw new ConfigError("REUSE_NOT_APPROVED", `Run ${sourceRunId} has no approved plan.`, {});
  // The approval must be in the source run's intact journal, not only in its run.json.
  const journal = await readFile(source.path("journal", "events.jsonl"), "utf8").catch(() => "");
  const check = checkJournal(
    journal,
    source.record.data["journal"] as { lines: number; tail: string } | undefined,
  );
  const recorded = parseEventLines(journal).events.some((e) => {
    const d = (e.details ?? {}) as { sha256?: unknown; approver?: unknown };
    return (
      (e.event === "plan.approved" || e.event === "plan.reused") &&
      d.sha256 === original.sha256 &&
      d.approver === original.approver
    );
  });
  if (check.legacy || check.problems.length > 0 || !recorded)
    throw new ConfigError(
      "REUSE_NOT_APPROVED",
      `The approval in run ${sourceRunId} is not backed by its journal; approve again.`,
      {},
    );
  const ticketNow = await readFile(ws.path("ticket", "ticket.json"), "utf8");
  const ticketThen = await readFile(source.path("ticket", "ticket.json"), "utf8");
  if (sha256(ticketNow) !== sha256(ticketThen))
    throw new ConfigError(
      "TICKET_CHANGED",
      "The ticket changed since the plan was approved; plan and approve again.",
      {},
    );
  for (const ext of ["yaml", "md"]) {
    const name = `plan.v${String(original.version)}.${ext}`;
    await copyFile(source.path("plan", name), ws.path("plan", name));
  }
  // The author writes the specs of the reused plan from the same analysis (endpoints of the change).
  await copyFile(source.path("analysis.json"), ws.path("analysis.json")).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  });
  const approval = await approvePlan(ws, {
    approver: `${approver} (reusing ${original.approver}, run ${sourceRunId})`,
    now,
    version: original.version,
    confirmOpenQuestions: true,
    modelOnly: original.modelOnly === true,
  });
  if (approval.sha256 !== original.sha256)
    throw new ConfigError("REUSE_HASH_MISMATCH", "The copied plan differs from the approved one.", {});
  session.events.emit("approve", { kind: "user", name: approver }, "plan.reused", {
    from: sourceRunId,
    ...approval,
  });
  await recordApprovalContext(session);
  return { version: approval.version, sha256: approval.sha256, from: sourceRunId };
}

/** Records what the approval depended on besides the plan (REQ-PRJ-06/AC3): environments and secrets. */
async function recordApprovalContext(session: RunSession): Promise<void> {
  await session.ws.update({
    data: { ...session.ws.record.data, approvalContext: await approvalContext(session) },
  });
}
