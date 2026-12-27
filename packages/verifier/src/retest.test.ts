import { describe, expect, it } from "vitest";
import { compareVersions, evaluateRetest, type RetestInput } from "./retest.js";

const fixed: RetestInput = {
  before: "FAILED",
  earlier: [],
  after: "PASSED",
  specBefore: "s",
  specAfter: "s",
  versionBefore: { deployedSha: "a" },
  versionAfter: { deployedSha: "b" },
};
const outcome = (change: Partial<RetestInput>): string => evaluateRetest({ ...fixed, ...change }).outcome;

describe("retest outcome (REQ-VER-25)", () => {
  it("REQ-VER-25/AC3: fixed needs FAILED before and PASSED now, with the same spec, on another version", () => {
    expect(evaluateRetest(fixed)).toEqual({ outcome: "FIXED", reason: "failed before and passes now" });
    expect(evaluateRetest({ ...fixed, versionBefore: {}, versionAfter: {} })).toEqual({
      outcome: "FIXED",
      reason: "failed before and passes now; the records do not show whether the version changed",
    });
    expect(outcome({ specAfter: "other" })).toBe("NOT VERIFIED");
    expect(outcome({ versionAfter: { deployedSha: "a" } })).toBe("NOT VERIFIED");
    expect(outcome({ before: "BLOCKED" })).toBe("NOT VERIFIED");
  });

  it("REQ-VER-25/AC3: a failure stays a failure whatever else changed; passed once and failing again is returned", () => {
    expect(outcome({ after: "FAILED" })).toBe("STILL FAILING");
    expect(outcome({ after: "FAILED", earlier: ["FAILED", "BLOCKED"] })).toBe("STILL FAILING");
    expect(outcome({ after: "FAILED", earlier: ["PASSED", "BLOCKED"] })).toBe("RETURNED");
    expect(outcome({ after: "FAILED", specAfter: "other", versionAfter: { deployedSha: "a" } })).toBe(
      "STILL FAILING",
    );
  });

  it.each(["FLAKY", "BLOCKED", "NOT_RUN", "NEEDS_REVIEW", "missing"])(
    "REQ-VER-25/AC3: %s now is not verified, never fixed",
    (after) => {
      expect(evaluateRetest({ ...fixed, after })).toEqual({
        outcome: "NOT VERIFIED",
        reason: `${after} now: not conclusive, it must be PASSED`,
      });
    },
  );

  it("REQ-VER-25/AC4: versions differ when any part differs; a shared version name proves nothing", () => {
    expect(compareVersions({ appSha256: "a" }, { appSha256: "b" })).toBe("different");
    expect(compareVersions({ appSha256: "a", deployedSha: "x" }, { appSha256: "a", deployedSha: "y" })).toBe(
      "different",
    );
    expect(compareVersions({ appVersion: "1.0" }, { appVersion: "1.1" })).toBe("different");
    expect(compareVersions({ appVersion: "1.0" }, { appVersion: "1.0" })).toBe("unknown");
    expect(compareVersions({ appSha256: "a", appVersion: "1.0" }, { appSha256: "a" })).toBe("same");
    expect(compareVersions({ appSha256: "a" }, { deployedSha: "a" })).toBe("unknown");
  });
});
