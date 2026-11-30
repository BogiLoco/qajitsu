import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { platformDigest } from "./platform-digest.mjs";

const amd = `sha256:${"a".repeat(64)}`;
const arm = `sha256:${"b".repeat(64)}`;
const index = (manifests) => Buffer.from(JSON.stringify({ schemaVersion: 2, manifests }));
const digestOf = (b) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
const published = index([
  { digest: amd, platform: { os: "linux", architecture: "amd64" } },
  { digest: arm, platform: { os: "linux", architecture: "arm64" } },
  { digest: `sha256:${"c".repeat(64)}`, platform: { os: "unknown", architecture: "unknown" } },
]);

describe("the manifest of one platform of the published image (REQ-GEN-09/AC2+AC6)", () => {
  it("REQ-GEN-09/AC6: gives the arm64 manifest of the index with the published digest, with or without a final newline", () => {
    expect(platformDigest(published, digestOf(published), "linux/arm64")).toEqual({ digest: arm });
    expect(platformDigest(published, digestOf(published), "linux/amd64")).toEqual({ digest: amd });
    const printed = Buffer.concat([published, Buffer.from("\n")]);
    expect(platformDigest(printed, digestOf(published), "linux/arm64")).toEqual({ digest: arm });
  });

  it("REQ-GEN-09/AC6: refuses an index that is not the published one, so the digest comes from what was verified", () => {
    const other = index([{ digest: amd, platform: { os: "linux", architecture: "arm64" } }]);
    expect(platformDigest(other, digestOf(published), "linux/arm64")).toEqual({
      problem: `the index does not have the digest ${digestOf(published)}`,
    });
    expect(platformDigest(published, "latest", "linux/arm64").problem).toBe("latest is not an image digest");
  });

  it("REQ-GEN-09/AC6: refuses no manifest, two manifests, or one without a digest for the platform", () => {
    const none = index([{ digest: amd, platform: { os: "linux", architecture: "amd64" } }]);
    expect(platformDigest(none, digestOf(none), "linux/arm64").problem).toBe(
      "the index has 0 manifests for linux/arm64, not one",
    );
    const two = index([
      { digest: amd, platform: { os: "linux", architecture: "arm64" } },
      { digest: arm, platform: { os: "linux", architecture: "arm64" } },
    ]);
    expect(platformDigest(two, digestOf(two), "linux/arm64").problem).toBe(
      "the index has 2 manifests for linux/arm64, not one",
    );
    const bad = index([{ digest: "sha256:short", platform: { os: "linux", architecture: "arm64" } }]);
    expect(platformDigest(bad, digestOf(bad), "linux/arm64").problem).toBe(
      "the linux/arm64 manifest has no valid digest",
    );
    const text = Buffer.from("not json");
    expect(platformDigest(text, digestOf(text), "linux/arm64").problem).toBe("the index is not JSON");
  });
});
