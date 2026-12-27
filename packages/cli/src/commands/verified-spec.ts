import { readFile } from "node:fs/promises";
import { GateFailedError, parseEventLines, sha256, type CaseResultFile } from "@qajitsu/core";
import type { RunSession } from "../session.js";

/**
 * The spec that produced a case's last attempt with this outcome, checked against the SHA-256 the runner recorded when
 * it ran (REQ-PUB-08/AC2, REQ-VER-25/AC1): a spec changed after the run is never promoted or retested.
 *
 * @param session - The run.
 * @param result - The case's results file.
 * @param outcome - The attempt to take: the one that passed, or the one that failed.
 * @throws {GateFailedError} `SPEC_NOT_VERIFIED` or `SPEC_CHANGED_SINCE_RUN`.
 */
export async function verifiedSpec(
  session: RunSession,
  result: CaseResultFile,
  outcome: "passed" | "failed",
): Promise<{ text: string; sha: string }> {
  const attempt = [...result.attempts].reverse().find((a) => a.outcome === outcome);
  if (!attempt?.specSha256)
    throw new GateFailedError(
      "SPEC_NOT_VERIFIED",
      `${result.caseId}: the run did not record which spec ${outcome}; run the plan again first.`,
      { caseId: result.caseId },
    );
  const file =
    attempt.healed === true
      ? session.ws.path("specs", "healed", `v${String(attempt.attempt)}`, `${result.caseId}.spec.ts`)
      : (result.spec ?? session.ws.path("specs", `${result.caseId}.spec.ts`));
  // The hash is also in the hash-chained journal, so rewriting results/ alone cannot vouch for another spec.
  const { events } = parseEventLines(await readFile(session.ws.path("journal", "events.jsonl"), "utf8"));
  const started = events.find(
    (e) =>
      e.event === "case.attempt.start" &&
      e.actor.kind === "runner" &&
      (e.details as Record<string, unknown> | undefined)?.["caseId"] === result.caseId &&
      (e.details as Record<string, unknown> | undefined)?.["attempt"] === attempt.attempt,
  );
  const journaled = (started?.details as Record<string, unknown> | undefined)?.["specSha256"];
  const bytes = await readFile(file).catch(() => undefined);
  if (!bytes || sha256(bytes) !== attempt.specSha256 || journaled !== attempt.specSha256)
    throw new GateFailedError(
      "SPEC_CHANGED_SINCE_RUN",
      `${result.caseId}: the spec is not the one that ${outcome} in run ${session.ws.runId}.`,
      { caseId: result.caseId },
    );
  return { text: bytes.toString("utf8"), sha: attempt.specSha256 };
}
