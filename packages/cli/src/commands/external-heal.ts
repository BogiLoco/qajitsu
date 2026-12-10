import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { checkHealDraft } from "@qajitsu/agents";
import { ConfigError, loadApprovedPlan, maskCredentials, QajitsuError, type Plan } from "@qajitsu/core";
import { createMasker, type Masker } from "@qajitsu/steps";
import { formatSpecProblems } from "@qajitsu/verifier";
import { z } from "zod";
import type { RuntimePorts } from "../adapters.js";
import { openSession, type ModelPorts, type RunSession } from "../session.js";
import type { CommandIO } from "./fetch.js";

/** The largest healed spec taken. */
const MAX_SPEC_BYTES = 512 * 1024;
/** The most failure DOM a heal request carries. */
const MAX_DOM_CHARS = 200_000;

const HealRequestSchema = z.strictObject({
  caseId: z.string().regex(/^TC-\d{2,4}$/),
  attempt: z.number().int().min(1).max(20),
  error: z.string(),
  dom: z.string().optional(),
  spec: z.string(),
  created: z.string(),
});

const base = (caseId: string, attempt: number): string => `${caseId}.${String(attempt)}`;

const secretIn = (masker: Masker, text: string): boolean =>
  masker.containsSecret(text) || maskCredentials(text) !== text;

/** Writes a file atomically, readable by its owner only. */
const writePrivate = async (path: string, data: string | Uint8Array): Promise<void> => {
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, data, { mode: 0o600, flag: "wx" });
  await rename(temp, path);
};

/**
 * The run's side of a heal by an external agent (REQ-GEN-07/AC3, ADR-0021), for `qajitsu run --no-author
 * --external-heal <s>`: a failed web or mobile case writes `heal/<TC>.<attempt>.request.json` (the masked error and
 * failure DOM, and the spec that failed) and waits for `qajitsu heal` to hand over a healed spec. The run checks it
 * again itself, exactly as the healer's answer (assertion lock, static checks, typecheck) plus a secret scan; a spec
 * that passes runs as the next attempt, so a case that then passes is NEEDS_REVIEW, never PASSED (invariant 4). No
 * answer in time, a cancel or a draft that fails the checks leaves the case as it failed.
 *
 * @returns The healed spec to run with the SHA-256 of the checked bytes (the runner runs only those), or `undefined`.
 */
export async function waitForExternalHeal(
  session: RunSession,
  plan: Plan,
  request: {
    readonly caseId: string;
    /** The case's spec as the run checked it before it ran: the lock compares with these bytes, never a re-read. */
    readonly original: string;
    readonly error: string;
    readonly dom?: string | undefined;
    readonly attempt: number;
  },
  options: {
    readonly timeoutMs: number;
    readonly specChecks: Parameters<typeof checkHealDraft>[4];
    readonly signal?: AbortSignal | undefined;
    readonly io: CommandIO;
    readonly now: () => Date;
    readonly sleep?: (ms: number) => Promise<void>;
  },
): Promise<{ readonly file: string; readonly sha256: string } | undefined> {
  const { ws, events, masker } = session;
  const system = { kind: "system", name: "orchestrator" } as const;
  const sleep = options.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const dir = ws.path("heal");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const name = base(request.caseId, request.attempt);
  const original = request.original;
  // Known secrets and anything shaped like a credential, in the error and the page, before they leave the run.
  const mask = (text: string): string => maskCredentials(masker.maskText(text));
  await writePrivate(
    ws.path("heal", `${name}.request.json`),
    `${JSON.stringify(
      HealRequestSchema.parse({
        caseId: request.caseId,
        attempt: request.attempt,
        error: mask(request.error),
        ...(request.dom === undefined ? {} : { dom: mask(request.dom).slice(0, MAX_DOM_CHARS) }),
        spec: original,
        created: options.now().toISOString(),
      }),
      null,
      2,
    )}\n`,
  );
  events.emit("heal", system, "heal.external_waiting", { caseId: request.caseId, attempt: request.attempt });
  options.io.write(
    `Waiting for a heal of ${request.caseId} (${String(Math.round(options.timeoutMs / 1000))} s): qajitsu heal ${ws.ticket} --case ${request.caseId} --draft <file> --run ${ws.runId}\n`,
  );
  const draftFile = ws.path("heal", `${name}.draft.spec.ts`);
  const deadline = options.now().getTime() + options.timeoutMs;
  try {
    while (options.now().getTime() < deadline && options.signal?.aborted !== true) {
      const info = await lstat(draftFile).catch(() => undefined);
      if (info === undefined) {
        await sleep(500);
        continue;
      }
      // Read once; whatever runs is these bytes, checked here by the run itself.
      const bytes =
        info.isFile() && info.size <= MAX_SPEC_BYTES
          ? await readFile(draftFile).catch(() => undefined)
          : undefined;
      await rm(draftFile, { recursive: true, force: true });
      if (bytes === undefined) continue;
      const healed = bytes.toString("utf8");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const problems = secretIn(masker, healed)
        ? "  - it contains a secret"
        : formatSpecProblems(
            await checkHealDraft(original, healed, request.caseId, plan, options.specChecks),
          );
      if (problems !== "") {
        events.emit("heal", system, "heal.external_refused", { caseId: request.caseId, sha256 });
        options.io.write(`Heal of ${request.caseId} refused:\n${problems}\n`);
        continue;
      }
      const candidate = ws.path(
        "specs",
        "healed",
        `external-v${String(request.attempt)}`,
        `${request.caseId}.spec.ts`,
      );
      await mkdir(dirname(candidate), { recursive: true });
      await writePrivate(candidate, bytes);
      events.emit("heal", system, "heal.external_checked", {
        caseId: request.caseId,
        attempt: request.attempt,
        sha256,
        checks: ["assertion-lock", "static", "typecheck", "secret-scan"],
      });
      return { file: candidate, sha256 };
    }
    events.emit(
      "heal",
      system,
      options.signal?.aborted === true ? "heal.external_cancelled" : "heal.external_timeout",
      { caseId: request.caseId, attempt: request.attempt },
    );
    return undefined;
  } finally {
    await rm(ws.path("heal", `${name}.request.json`), { force: true });
  }
}

/**
 * `qajitsu heal <TICKET> --case <id> --draft <file> [--run <id>] [--draft-by <name>]` (REQ-GEN-07/AC3): hands a
 * healed spec to a run that waits for one (`--external-heal`). It is checked here first, so the agent learns at once
 * what to fix: the assertion lock against the spec that failed, the static checks, the typecheck and a secret scan.
 * The run checks it again before it runs it, against the original it checked itself: this pre-check is advisory and
 * uses the request's copy of the spec.
 *
 * @returns 0 when handed over, 2 when refused, 3 when no run waits for a heal of the case, or on errors.
 */
export async function runHealDraft(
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
      throw new ConfigError("HEAL_CASE_INVALID", "Expected a case like TC-01.", {});
    const session = await openSession(rawKey, options.run, io.cwd, ports, masker);
    const { ws, events, project } = session;
    const requests = (await readdir(ws.path("heal")).catch(() => [] as string[]))
      .map((f) => new RegExp(`^${options.case}\\.(\\d{1,2})\\.request\\.json$`).exec(f)?.[1])
      .filter((a): a is string => a !== undefined)
      .map(Number)
      .sort((a, b) => a - b);
    const attempt = requests.at(-1);
    if (attempt === undefined)
      throw new ConfigError(
        "NO_HEAL_WAITING",
        `Run ${ws.runId} is not waiting for a heal of ${options.case} (start it with --no-author --external-heal <s>).`,
        {},
      );
    const request = HealRequestSchema.parse(
      JSON.parse(await readFile(ws.path("heal", `${base(options.case, attempt)}.request.json`), "utf8")),
    );
    const file = resolve(io.cwd, options.draft);
    const info = await lstat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > MAX_SPEC_BYTES)
      throw new ConfigError(
        "DRAFT_UNREADABLE",
        `The draft ${options.draft} is not a file of at most 512 kB.`,
        {},
      );
    const bytes = await readFile(file);
    const healed = bytes.toString("utf8");
    const { plan } = await loadApprovedPlan(ws);
    const apps = [project.config.mobile?.android, project.config.mobile?.ios].filter((a) => a !== undefined);
    const problems = secretIn(masker, healed)
      ? "  - it contains a secret (a credential, or a value of the project's secrets)"
      : formatSpecProblems(
          await checkHealDraft(request.spec, healed, options.case, plan, {
            deepLinks: apps.length > 0 && apps.every((a) => a.deep_link_scheme !== undefined),
          }),
        );
    const by = (options.draftBy ?? "external agent").slice(0, 200);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (problems !== "") {
      io.write(`Heal of ${options.case} refused; fix it and send it again:\n${problems}\n`);
      events.emit("heal", { kind: "agent", name: "external" }, "heal.draft_refused", {
        caseId: options.case,
        sha256,
        by,
      });
      return 2;
    }
    await writePrivate(ws.path("heal", `${base(options.case, attempt)}.draft.spec.ts`), bytes);
    events.emit("heal", { kind: "agent", name: "external" }, "heal.draft_handed_over", {
      caseId: options.case,
      attempt,
      sha256,
      by,
    });
    io.write(
      `Heal of ${options.case} handed over; the run checks it again and repeats the case (a passing healed case is NEEDS_REVIEW).\n`,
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
