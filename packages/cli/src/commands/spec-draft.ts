import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkSpec } from "@qajitsu/agents";
import {
  ConfigError,
  loadApprovedPlan,
  maskCredentials,
  processAlive,
  QajitsuError,
  readHolder,
} from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import { formatSpecProblems } from "@qajitsu/verifier";
import { z } from "zod";
import type { RuntimePorts } from "../adapters.js";
import { openSession, type ModelPorts } from "../session.js";
import type { CommandIO } from "./fetch.js";

/** The largest spec draft taken. */
const MAX_SPEC_BYTES = 512 * 1024;

/**
 * `qajitsu spec <TICKET> --case <id> --draft <file> [--run <id>] [--draft-by <name>]` (REQ-GEN-07/AC3): takes a spec
 * written by an external agent for a case of the approved plan. It gets exactly the checks the author's specs get
 * (static checks, the `verify()`/`plan.expect()` rules and the typecheck) and a secret scan; with problems nothing is
 * written and each is printed for the agent to fix. A clean spec is written by this code into `specs/` and journaled
 * with its SHA-256, and runs with `qajitsu run --no-author`, where every spec is checked again before it executes.
 *
 * @returns 0 when the spec was taken, 2 when it was refused, 3 on errors.
 */
export async function runSpecDraft(
  rawKey: string,
  options: {
    readonly run?: string | undefined;
    readonly case: string;
    readonly draft: string;
    readonly draftBy?: string | undefined;
  },
  io: CommandIO,
  ports: RuntimePorts & ModelPorts,
): Promise<number> {
  const masker = ports.masker ?? createMasker();
  try {
    if (!/^TC-\d{2,4}$/.test(options.case))
      throw new ConfigError("SPEC_CASE_INVALID", "Expected a case like TC-01.", {});
    const session = await openSession(rawKey, options.run, io.cwd, ports, masker);
    const { ws, events, project } = session;
    const by = (options.draftBy ?? "external agent").slice(0, 200);
    if (ws.record.data["regression"] !== undefined)
      throw new ConfigError(
        "SPEC_REGRESSION_RUN",
        "A regression run runs its promoted specs as they are.",
        {},
      );
    if (ws.record.data["results"] !== undefined)
      throw new ConfigError(
        "RUN_ALREADY_EXECUTED",
        `Run ${ws.runId} has run; a spec is taken only before the run (start a new run for new specs).`,
        {},
      );
    const holder = await readHolder(ws.path("run.lock"));
    if (holder !== undefined && processAlive(holder))
      throw new ConfigError(
        "RUN_IN_PROGRESS",
        `Run ${ws.runId} is running; send the spec before it starts.`,
        {},
      );
    // Only for an approved plan, and only for one of its cases (invariant 3).
    const { plan } = await loadApprovedPlan(ws);
    if (!plan.cases.some((c) => c.id === options.case))
      throw new ConfigError(
        "CASE_NOT_IN_PLAN",
        `${options.case} is not a case of the approved plan v${String(plan.version)}.`,
        {},
      );
    const file = resolve(io.cwd, options.draft);
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > MAX_SPEC_BYTES)
      throw new ConfigError(
        "DRAFT_UNREADABLE",
        `The draft ${options.draft} is not a file of at most 512 kB.`,
        {},
      );
    const bytes = await readFile(file);
    const source = bytes.toString("utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const external = { kind: "agent", name: "external" } as const;
    const refuse = (problems: string): number => {
      io.write(`Spec draft for ${options.case} refused; fix it and send it again:\n${problems}\n`);
      events.emit("run", external, "spec.draft_refused", { caseId: options.case, sha256, by });
      return 2;
    };
    // Invariant 8: a spec never carries a secret; accounts are aliases resolved by the framework.
    if (masker.containsSecret(source) || maskCredentials(source) !== source)
      return refuse(
        "  - it contains a secret (a credential, or a value of the project's secrets); use account aliases",
      );
    const apps = [project.config.mobile?.android, project.config.mobile?.ios].filter((a) => a !== undefined);
    const problems = await checkSpec(source, options.case, plan, {
      deepLinks: apps.length > 0 && apps.every((a) => a.deep_link_scheme !== undefined),
    });
    if (problems.length > 0) return refuse(formatSpecProblems(problems));
    await mkdir(ws.path("specs"), { recursive: true });
    const target = ws.path("specs", `${options.case}.spec.ts`);
    const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
    // The bytes that were hashed and checked, unchanged (the journal's hash names this file).
    await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
    await rename(temp, target);
    const known = z.record(z.string(), z.string()).catch({}).parse(ws.record.data["externalSpecs"]);
    await ws.update({ data: { ...ws.record.data, externalSpecs: { ...known, [options.case]: sha256 } } });
    // Code checked it; no person or auditor has read it (REQ-VER-24 is a person's review).
    events.emit("run", { kind: "system", name: "orchestrator" }, "spec.draft_checked", {
      caseId: options.case,
      sha256,
      by,
      checks: ["static", "typecheck", "secret-scan"],
    });
    io.write(
      `Spec for ${options.case} taken from ${by} (sha256 ${sha256.slice(0, 16)}…); it runs with: qajitsu run ${ws.ticket} --run ${ws.runId} --no-author\n`,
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
