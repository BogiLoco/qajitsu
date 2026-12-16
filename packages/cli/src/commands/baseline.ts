import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readManifest } from "@qajitsu/adapter-evidence-local";
import { CaseResultFileSchema, ConfigError, QajitsuError, sha256, type CaseResultFile } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import type { RuntimePorts } from "../adapters.js";
import { openSession, type ModelPorts } from "../session.js";
import type { CommandIO } from "./fetch.js";

/** A screenshot of a run that can become a baseline (REQ-EXEC-12/AC3, REQ-WEB-15/AC3). */
export interface BaselineCandidate {
  readonly caseId: string;
  readonly stepId: string;
  /** The baseline's key: `.qa/baselines/<key>.png`. */
  readonly key: string;
  /** Evidence path of the screenshot. */
  readonly evidence: string;
  /** Evidence path of the difference image, when the runner wrote one. */
  readonly diff?: string;
  readonly reason: "no baseline" | "differs from the baseline";
}

/** A baseline key: a case, a step and the check's name with its browser and viewport. */
export const BASELINE_KEY = /^TC-\d{2,4}\/S\d{1,3}-[a-z0-9][a-z0-9-]{0,40}\.[a-z0-9.-]{1,80}$/;
const KEY = BASELINE_KEY;

/** An evidence path as runners write it: relative, plain names, no `.` or `..` segment. */
const evidencePath = (path: string): boolean =>
  /^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/.test(path) && !path.split("/").some((p) => p === "..");

/**
 * The screenshots of a run that can become baselines: those without one and, with `includeFailed`, those that differ
 * from theirs; optionally only some cases or one key.
 *
 * @param results - The run's results files.
 * @param options - Which screenshots.
 */
export function baselineCandidates(
  results: readonly CaseResultFile[],
  options: { readonly includeFailed: boolean; readonly cases?: readonly string[]; readonly key?: string },
): BaselineCandidate[] {
  const candidates: BaselineCandidate[] = [];
  for (const result of results) {
    if (options.cases && !options.cases.includes(result.caseId)) continue;
    const last = result.attempts.at(-1);
    for (const a of last?.assertions ?? []) {
      if (a.field !== "visual") continue;
      const missing = a.review === true;
      if (!missing && (a.pass || !options.includeFailed)) continue;
      const key = (a.expected as { baseline?: unknown } | undefined)?.baseline;
      const evidence = last?.evidence.find((e) => e.endsWith(`/${a.stepId}-visual-actual.png`));
      if (typeof key !== "string" || !KEY.test(key) || evidence === undefined || !evidencePath(evidence))
        continue;
      if (options.key !== undefined && key !== options.key) continue;
      const diff = last?.evidence.find((e) => e.endsWith(`/${a.stepId}-visual-diff.png`) && evidencePath(e));
      candidates.push({
        caseId: result.caseId,
        stepId: a.stepId,
        key,
        evidence,
        ...(diff === undefined ? {} : { diff }),
        reason: missing ? "no baseline" : "differs from the baseline",
      });
    }
  }
  return candidates;
}

/**
 * Every results file of a run folder: primary, browser combinations and locales; a file that does not parse is left out.
 *
 * @param runDir - The run folder.
 */
export async function readRunResults(runDir: string): Promise<CaseResultFile[]> {
  const out: CaseResultFile[] = [];
  const read = async (dir: string): Promise<void> => {
    for (const file of (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"))) {
      let json: unknown;
      try {
        json = JSON.parse(await readFile(join(dir, file), "utf8")) as unknown;
      } catch {
        continue;
      }
      const parsed = CaseResultFileSchema.safeParse(json);
      if (parsed.success) out.push(parsed.data);
    }
  };
  await read(join(runDir, "results"));
  for (const group of ["matrix", "locale"])
    for (const name of await readdir(join(runDir, "results", group)).catch(() => [] as string[]))
      await read(join(runDir, "results", group, name));
  return out;
}

/**
 * `qajitsu baseline accept <TICKET>`: makes screenshots of a run the approved baselines in `.qa/baselines/`
 * (REQ-EXEC-12/AC3+AC4). By default only screenshots without a baseline (NEEDS_REVIEW); with `--include-failed`
 * also those that differ (an intended design change). Every screenshot is checked against its SHA-256 in the
 * evidence manifest before it is copied. This is a person's command: agents and the healer have no tool that
 * writes `.qa/`, and the run never updates a baseline.
 *
 * @returns 0 accepted (or nothing to accept), 2 not confirmed, 3 errors.
 */
export async function runBaselineAccept(
  rawKey: string,
  options: {
    readonly run?: string | undefined;
    readonly cases?: string | undefined;
    readonly includeFailed?: boolean | undefined;
    /** One screenshot only, by its baseline key (REQ-WEB-15/AC3: the console accepts image by image). */
    readonly key?: string | undefined;
    readonly yes?: boolean | undefined;
  },
  io: CommandIO,
  ports: RuntimePorts & ModelPorts,
  user: string,
): Promise<number> {
  const masker = ports.masker ?? createMasker();
  try {
    const session = await openSession(rawKey, options.run, io.cwd, ports, masker);
    const wanted = options.cases
      ?.split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    if (options.key !== undefined && !KEY.test(options.key))
      throw new ConfigError(
        "BASELINE_KEY_INVALID",
        `${options.key} is not a baseline key (TC-01/S2-name.browser-viewport).`,
        {},
      );
    const candidates = baselineCandidates(await readRunResults(session.ws.dir), {
      includeFailed: options.includeFailed === true,
      ...(wanted ? { cases: wanted } : {}),
      ...(options.key === undefined ? {} : { key: options.key }),
    });
    if (candidates.length === 0) {
      io.write(
        options.includeFailed === true
          ? "No screenshot to accept in this run.\n"
          : "No screenshot without a baseline in this run; add --include-failed to accept changed screenshots.\n",
      );
      return 0;
    }
    // Only evidence that is intact (same SHA-256 as when the runner stored it) can become a baseline.
    const manifest = new Map(
      (await readManifest(session.ws.path("evidence"))).map((e) => [e.path, e.sha256]),
    );
    for (const c of candidates) {
      const bytes = await readFile(session.ws.path("evidence", c.evidence)).catch(() => undefined);
      if (!bytes || manifest.get(c.evidence) !== sha256(bytes))
        throw new ConfigError(
          "BASELINE_EVIDENCE_CHANGED",
          `${c.evidence} is missing or does not match the evidence manifest; nothing was accepted.`,
          {},
        );
    }
    const target = join(session.project.qaDir, "baselines");
    io.write(
      [
        `Baselines to accept into ${target}:`,
        ...candidates.map((c) => `  ${c.key}.png  (${c.caseId}, ${c.reason})`),
        "",
      ].join("\n"),
    );
    if (options.yes !== true) {
      const answer = io.ask ? (await io.ask("Accept these screenshots as baselines? [y/N] ")).trim() : "";
      if (!/^y(es)?$/i.test(answer)) {
        io.writeError(
          io.ask ? "Nothing accepted.\n" : "Not interactive: nothing accepted; confirm with --yes.\n",
        );
        return 2;
      }
    }
    for (const c of candidates) {
      const file = join(target, `${c.key}.png`);
      await mkdir(dirname(file), { recursive: true });
      await copyFile(session.ws.path("evidence", c.evidence), file);
    }
    session.events.emit("run", { kind: "user", name: user }, "baseline.accepted", {
      keys: candidates.map((c) => c.key),
    });
    io.write(
      `Accepted ${String(candidates.length)} baseline(s). Commit .qa/baselines/ so the team and CI use them.\n`,
    );
    return 0;
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(
      masker.maskText(`Error${code}: ${error instanceof Error ? error.message : String(error)}\n`),
    );
    return 3;
  }
}
