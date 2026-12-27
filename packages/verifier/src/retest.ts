/** The version a run tested, as far as its records tell (REQ-VER-25/AC4). */
export interface TestedVersion {
  /** SHA-256 of the mobile app's file. */
  readonly appSha256?: string | undefined;
  /** Version name the app reports, e.g. `1.4.2`; two builds may share it. */
  readonly appVersion?: string | undefined;
  /** Commit the environment reports as deployed. */
  readonly deployedSha?: string | undefined;
}

/** Outcome of one retested case. */
export type RetestOutcome = "FIXED" | "STILL FAILING" | "RETURNED" | "NOT VERIFIED";

/** A case that FAILED, with what the runner says now. */
export interface RetestInput {
  /** Status in the run it is retested from. */
  readonly before: string;
  /** Statuses of earlier retests, oldest first. */
  readonly earlier: readonly string[];
  /** Status on the version under test; `missing` without a result. */
  readonly after: string;
  /** SHA-256 of the spec that failed and of the spec that ran now. */
  readonly specBefore: string;
  readonly specAfter: string;
  readonly versionBefore: TestedVersion;
  readonly versionAfter: TestedVersion;
}

/**
 * Whether two runs tested the same version: `different` when anything both report differs, `same` when something both
 * report is equal and nothing differs, `unknown` when they report nothing in common. The app's version name alone proves
 * a difference but never sameness, since two builds may share it.
 */
export function compareVersions(a: TestedVersion, b: TestedVersion): "same" | "different" | "unknown" {
  const pairs = [
    [a.appSha256, b.appSha256],
    [a.deployedSha, b.deployedSha],
  ].filter(([x, y]) => x !== undefined && y !== undefined);
  if (pairs.some(([x, y]) => x !== y)) return "different";
  if (a.appVersion !== undefined && b.appVersion !== undefined && a.appVersion !== b.appVersion)
    return "different";
  return pairs.length > 0 ? "same" : "unknown";
}

/**
 * Decides what a retest shows (REQ-VER-25/AC3) from computed statuses only (invariant 1): FIXED needs FAILED before and
 * PASSED now with the same spec, and not on the version it failed on. A FAILED case is never softened. Anything else is
 * NOT VERIFIED with the reason.
 *
 * @param c - The case before and now.
 */
export function evaluateRetest(c: RetestInput): { readonly outcome: RetestOutcome; readonly reason: string } {
  if (c.after === "FAILED")
    return c.earlier.includes("PASSED")
      ? { outcome: "RETURNED", reason: "passed in an earlier retest and fails again" }
      : { outcome: "STILL FAILING", reason: "fails as before" };
  const problem =
    c.before !== "FAILED"
      ? `was ${c.before} before, not FAILED`
      : c.after !== "PASSED"
        ? `${c.after} now: not conclusive, it must be PASSED`
        : c.specBefore !== c.specAfter
          ? "the spec is not the one that failed"
          : compareVersions(c.versionBefore, c.versionAfter) === "same"
            ? "passes on the same version it failed on: the failure is not stable, or its data changed"
            : undefined;
  if (problem !== undefined) return { outcome: "NOT VERIFIED", reason: problem };
  // REQ-VER-25/AC4: when the records name no version in common, the report says so next to the outcome.
  const known = compareVersions(c.versionBefore, c.versionAfter) === "different";
  return {
    outcome: "FIXED",
    reason: `failed before and passes now${known ? "" : "; the records do not show whether the version changed"}`,
  };
}
