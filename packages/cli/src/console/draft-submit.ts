import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createGitExec, listProjects, projectPaths, qajitsuHome } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import { runHealDraft } from "../commands/external-heal.js";
import { runPlan } from "../commands/plan.js";
import { runSpecDraft } from "../commands/spec-draft.js";
import type { CommandIO } from "../commands/fetch.js";
import { readConsoleInfo } from "./signin.js";

/** What became of drafts handed over by an external agent (REQ-GEN-16/AC3). */
export type DraftSubmission =
  | {
      readonly accepted: true;
      readonly run: string;
      /** The plan version the draft became, waiting for a person's review. */
      readonly version: number;
      /** The plan review in the running console, when one runs. */
      readonly reviewUrl?: string | undefined;
      readonly output: string;
    }
  | {
      readonly accepted: false;
      /** Every problem found, for the agent to fix; empty when the command failed for another reason. */
      readonly problems: readonly string[];
      readonly output: string;
    };

/** The largest draft taken, as JSON text. */
const MAX_DRAFT_CHARS = 2 * 1024 * 1024;

/**
 * Hands drafts written by an external agent to `qj plan --draft` (REQ-GEN-16/AC3, REQ-GEN-07/AC2): the same code with
 * every check of planning, the secret scan, and nothing written when a draft is refused. The drafts pass through a
 * private temporary folder that is removed afterwards. A clean plan draft becomes the next version for a person's
 * review; nothing here approves it.
 *
 * @param env - The environment (`QAJITSU_HOME`).
 * @param userHome - The user's home.
 * @param target - The project, ticket and (optionally) run.
 * @param drafts - The plan draft and, for a run without one, the analysis draft (parsed JSON, untrusted).
 * @param by - Who wrote them, as journaled (the agent's name).
 */
export async function submitDrafts(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  target: { readonly slug: string; readonly ticket: string; readonly run?: string | undefined },
  drafts: { readonly plan: unknown; readonly analysis?: unknown },
  by: string,
): Promise<DraftSubmission> {
  const home = qajitsuHome(env, userHome);
  const record = (await listProjects(home)).find((p) => p.slug === target.slug);
  if (record === undefined) return { accepted: false, problems: [], output: `No project ${target.slug}.` };
  const planText = JSON.stringify(drafts.plan);
  const analysisText = drafts.analysis === undefined ? undefined : JSON.stringify(drafts.analysis);
  if (planText.length > MAX_DRAFT_CHARS || (analysisText?.length ?? 0) > MAX_DRAFT_CHARS)
    return { accepted: false, problems: ["a draft is larger than 2 MB"], output: "" };
  const dir = await mkdtemp(join(tmpdir(), "qj-draft-"));
  try {
    const planFile = join(dir, "plan.json");
    await writeFile(planFile, planText, { mode: 0o600, flag: "wx" });
    let analysisFile: string | undefined;
    if (analysisText !== undefined) {
      analysisFile = join(dir, "analysis.json");
      await writeFile(analysisFile, analysisText, { mode: 0o600, flag: "wx" });
    }
    let output = "";
    const io: CommandIO = {
      write: (t) => (output += t),
      writeError: (t) => (output += t),
      cwd: dirname(record.qa_dir),
    };
    const masker = createMasker();
    const code = await runPlan(
      target.ticket,
      { run: target.run, draft: planFile, analysisDraft: analysisFile, draftBy: by },
      io,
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
      { user: by },
    );
    output = masker.maskText(output);
    const accepted = /^Plan v(\d+) from /m.exec(output);
    if (code === 0 && accepted?.[1] !== undefined) {
      const version = Number(accepted[1]);
      const run =
        /\/([0-9]{8}-[0-9]{4}-[a-z0-9]{4})\/plan\/plan\.v\d+\.md/.exec(output)?.[1] ?? target.run ?? "";
      const info = await readConsoleInfo(home);
      const reviewUrl =
        info === undefined || run === ""
          ? undefined
          : `http://127.0.0.1:${String(info.port)}${info.prefix}/p/${encodeURIComponent(target.slug)}/t/${encodeURIComponent(target.ticket)}/r/${encodeURIComponent(run)}/review`;
      return { accepted: true, run, version, reviewUrl, output };
    }
    const problems = output
      .split("\n")
      .filter((l) => l.startsWith("  - "))
      .map((l) => l.slice(4));
    return { accepted: false, problems, output };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What became of a spec or a heal handed over by an external agent (REQ-GEN-16/AC3). */
export interface SpecSubmission {
  /** Taken: the spec is in the run (`qj spec`), or the heal is handed to the waiting run (`qj heal`). */
  readonly accepted: boolean;
  /** The command's output: what was taken, or every problem to fix. */
  readonly output: string;
}

/** The largest spec or heal taken, as text. */
const MAX_SPEC_CHARS = 512 * 1024;

/**
 * Runs a spec command (`qj spec` or `qj heal`) for an external agent on a spec text, through a private temporary
 * file that is removed afterwards. Same code and checks as on the command line.
 */
async function onSpecText(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  slug: string,
  source: string,
  command: (file: string, io: CommandIO, ports: Parameters<typeof runSpecDraft>[3]) => Promise<number>,
): Promise<SpecSubmission> {
  const home = qajitsuHome(env, userHome);
  const record = (await listProjects(home)).find((p) => p.slug === slug);
  if (record === undefined) return { accepted: false, output: `No project ${slug}.` };
  if (source.length > MAX_SPEC_CHARS) return { accepted: false, output: "The spec is larger than 512 kB." };
  const dir = await mkdtemp(join(tmpdir(), "qj-spec-"));
  try {
    const file = join(dir, "draft.spec.ts");
    await writeFile(file, source, { mode: 0o600, flag: "wx" });
    let output = "";
    const io: CommandIO = {
      write: (t) => (output += t),
      writeError: (t) => (output += t),
      cwd: dirname(record.qa_dir),
    };
    const masker = createMasker();
    const code = await command(file, io, {
      env,
      home: userHome,
      now: () => new Date(),
      random: Math.random,
      fetch: globalThis.fetch,
      gitExec: createGitExec(env),
      masker,
      project: { slug: record.slug, record, paths: projectPaths(home, record.slug), via: "console" },
    });
    return { accepted: code === 0, output: masker.maskText(output) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Hands a spec written by an external agent to `qj spec` (REQ-GEN-16/AC3, REQ-GEN-07/AC3): the author's checks and a
 * secret scan; a clean spec is written into the run by code and runs with `qj run --no-author`.
 *
 * @param env - The environment (`QAJITSU_HOME`).
 * @param userHome - The user's home.
 * @param target - The project, ticket, case and (optionally) run.
 * @param source - The spec (TypeScript, untrusted).
 * @param by - Who wrote it, as journaled.
 */
export function submitSpec(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  target: {
    readonly slug: string;
    readonly ticket: string;
    readonly caseId: string;
    readonly run?: string | undefined;
  },
  source: string,
  by: string,
): Promise<SpecSubmission> {
  return onSpecText(env, userHome, target.slug, source, (file, io, ports) =>
    runSpecDraft(
      target.ticket,
      { run: target.run, case: target.caseId, draft: file, draftBy: by },
      io,
      ports,
    ),
  );
}

/**
 * Hands a healed spec written by an external agent to a run that waits for one (`qj heal`, REQ-GEN-16/AC3,
 * REQ-GEN-07/AC3): the assertion lock, the spec checks and a secret scan here, and again in the run.
 *
 * @param env - The environment (`QAJITSU_HOME`).
 * @param userHome - The user's home.
 * @param target - The project, ticket, case and (optionally) run.
 * @param source - The healed spec (TypeScript, untrusted).
 * @param by - Who wrote it, as journaled.
 */
export function submitHeal(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  target: {
    readonly slug: string;
    readonly ticket: string;
    readonly caseId: string;
    readonly run?: string | undefined;
  },
  source: string,
  by: string,
): Promise<SpecSubmission> {
  return onSpecText(env, userHome, target.slug, source, (file, io, ports) =>
    runHealDraft(
      target.ticket,
      { run: target.run, case: target.caseId, draft: file, draftBy: by },
      io,
      ports,
    ),
  );
}
