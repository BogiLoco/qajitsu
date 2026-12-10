import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { EXPECTED } from "./provenance-check.mjs";
import { PUBLISHER, trustAll, trustArgs } from "./trusted-publishing.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
/** A fake npm on the terminal: records each call and exits with the status `statusOf` gives for it. */
function fakeNpm(statusOf = () => 0) {
  const calls = [];
  const npm = async (args) => {
    calls.push(args);
    return statusOf(args);
  };
  return { npm, calls };
}

describe("npm trusted publishing of every package (REQ-GEN-15/AC6)", () => {
  it("REQ-GEN-15/AC6: the trusted publisher is this repository's Release workflow in its npm-publish environment", () => {
    const release = parse(readFileSync(join(root, ".github", "workflows", PUBLISHER.file), "utf8"));
    expect(release.jobs.release.environment).toBe(PUBLISHER.environment);
    expect(`https://github.com/${PUBLISHER.repository}`).toBe(EXPECTED.repository);
    expect(EXPECTED.path).toBe(`.github/workflows/${PUBLISHER.file}`);
    expect(trustArgs("@qajitsu/core")).toEqual([
      "trust",
      "github",
      "@qajitsu/core",
      "--file",
      "release.yml",
      "--repository",
      "BogiLoco/qajitsu",
      "--environment",
      "npm-publish",
      "--allow-publish",
      "--yes",
    ]);
  });

  it("REQ-GEN-15/AC6: setting is one call, so one approval, per package, on the terminal", async () => {
    const { npm, calls } = fakeNpm();
    expect(await trustAll(["@qajitsu/core", "@qajitsu/cli"], npm, false)).toEqual([]);
    expect(calls).toEqual([trustArgs("@qajitsu/core"), trustArgs("@qajitsu/cli")]);
  });

  it("REQ-GEN-15/AC6: a call npm did not finish is named, never counted as set", async () => {
    const { npm } = fakeNpm((args) => (args[2] === "@qajitsu/cli" ? 1 : 0));
    expect(await trustAll(["@qajitsu/core", "@qajitsu/cli"], npm, false)).toEqual([
      "@qajitsu/cli: not set by this run (npm said why above; one that already had it ends here too)",
    ]);
    // A call stopped by a signal has no status: not set either.
    expect(await trustAll(["@qajitsu/core"], fakeNpm(() => null).npm, false)).toHaveLength(1);
  });

  it("REQ-GEN-15/AC6: --check only lists, for the person to read, and names a listing that failed", async () => {
    const { npm, calls } = fakeNpm((args) => (args[2] === "@qajitsu/guard" ? 1 : 0));
    expect(await trustAll(["@qajitsu/core", "@qajitsu/guard"], npm, true)).toEqual([
      "@qajitsu/guard: not listed (npm said why above)",
    ]);
    expect(calls).toEqual([
      ["trust", "list", "@qajitsu/core"],
      ["trust", "list", "@qajitsu/guard"],
    ]);
  });
});
