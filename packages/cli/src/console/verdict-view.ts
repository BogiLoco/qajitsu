import { dirname } from "node:path";
import { createGitExec, listProjects, projectPaths, QajitsuError, qajitsuHome } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import { computeVerdict } from "../commands/verdict.js";
import { openSession } from "../session.js";

/** A run's verdict as `qj run` computes it, for a local surface that shows it (REQ-GEN-16/AC2). */
export interface RunVerdictView {
  readonly ticket: string;
  readonly run: string;
  /** GO, NO-GO or NO DECISION under the project's policy (REQ-PUB-10). */
  readonly decision: string;
  readonly policyVersion: string;
  /** Every gate passed: the run may be published. */
  readonly gatesOk: boolean;
  readonly failedGates: readonly { readonly gate: string; readonly problems: readonly string[] }[];
  /** Case statuses computed by code from the runner's results and evidence (invariant 1). */
  readonly cases: readonly {
    readonly caseId: string;
    readonly status: string;
    readonly stepsPassed: number;
    readonly stepsTotal: number;
    readonly attempts: number;
  }[];
  readonly summary: string;
}

/**
 * Computes a run's verdict from its files, exactly as `qj run` and `qj publish` do (statuses, gates, decision), without writing
 * anything (REQ-GEN-16/AC2). Nothing is taken from earlier reports: a file changed after the run fails its gate here.
 *
 * @param env - The environment (`QAJITSU_HOME`).
 * @param userHome - The user's home.
 * @param slug - The project.
 * @param ticket - The ticket key.
 * @param runId - The run id.
 * @returns The verdict, or the reason it cannot be computed (no approved plan, no such project).
 */
export async function readRunVerdict(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  slug: string,
  ticket: string,
  runId: string,
): Promise<RunVerdictView | { readonly problem: string }> {
  const home = qajitsuHome(env, userHome);
  const record = (await listProjects(home)).find((p) => p.slug === slug);
  if (record === undefined) return { problem: `No project ${slug}.` };
  const masker = createMasker();
  try {
    const session = await openSession(
      ticket,
      runId,
      dirname(record.qa_dir),
      {
        env,
        home: userHome,
        now: () => new Date(),
        random: Math.random,
        fetch: globalThis.fetch,
        gitExec: createGitExec(env),
        masker,
        project: { slug: record.slug, record, paths: projectPaths(home, record.slug), via: "console" },
      },
      masker,
    );
    const v = await computeVerdict(session, () => new Date());
    return {
      ticket,
      run: runId,
      decision: v.decision.decision,
      policyVersion: v.decision.policyVersion,
      gatesOk: v.ok,
      failedGates: v.failed.map((g) => ({
        gate: g.gate,
        problems: g.problems.map((p) => masker.maskText(p)),
      })),
      cases: v.cases.map((c) => ({
        caseId: c.caseId,
        status: c.status,
        stepsPassed: c.stepsPassed,
        stepsTotal: c.stepsTotal,
        attempts: c.attempts,
      })),
      summary: masker.maskText(v.summary),
    };
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    return { problem: masker.maskText(`${error instanceof Error ? error.message : String(error)}${code}`) };
  }
}
