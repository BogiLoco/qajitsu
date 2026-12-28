// Adversarial suite: a release that must not ship tries to look READY.
// Scenario catalogue: .claude/skills/adversarial-test/scenarios.md
import { checkRelease, releaseVerdict, type ReleaseFacts } from "@qajitsu/verifier";
import { describe, expect, it } from "vitest";

const expected = {
  server: "https://api.shop.example",
  forbiddenAddresses: ["10.0.2.2"],
  permissions: [],
  backup: "forbidden",
  links: ["https://shop.example/terms"],
} as const;
const facts: ReleaseFacts = {
  cleanBuild: { value: { ok: true, detail: "ok" } },
  signers: { value: ["CN=Shop"] },
  appId: { value: { actual: "dev.shop", expected: "dev.shop" } },
  debuggable: { value: false },
  permissions: { value: [] },
  backup: { value: "forbidden" },
  addresses: { value: [{ address: "https://api.shop.example", where: "libapp.so" }] },
  start: { value: { ok: true, detail: "ok" } },
  links: new Map([["https://shop.example/terms", { value: { ok: true, detail: "HTTP 200" } }]]),
};

describe("a release check cannot be made to look better (REQ-VER-26/AC5, invariant 1)", () => {
  it("REQ-VER-26/AC5: a check removed from the list is not a check that passed", () => {
    const rows = checkRelease(facts, expected);
    expect(releaseVerdict(rows)).toBe("READY");
    for (const row of rows) expect(releaseVerdict(rows.filter((r) => r !== row)), row.id).toBe("INCOMPLETE");
  });

  it("REQ-VER-26/AC5: reassuring words in an unreadable answer stay NOT CHECKED", () => {
    const rows = checkRelease({ ...facts, start: { unknown: "OK, in front, no crash" } }, expected);
    expect(rows.find((r) => r.id === "starts")?.result).toBe("NOT CHECKED");
    expect(releaseVerdict(rows)).toBe("INCOMPLETE");
  });

  it("REQ-VER-26/AC2: a debug key next to a release key, or written differently, is still the debug key", () => {
    for (const signers of [
      ["CN=Shop", "CN=Android Debug, O=Android"],
      ["cn = android debug"],
      ["CN=Shop", " "],
    ])
      expect(releaseVerdict(checkRelease({ ...facts, signers: { value: signers } }, expected))).toBe(
        "NOT READY",
      );
  });

  it("REQ-VER-26/AC4: every configured link counts, not only the first", () => {
    const two = { ...expected, links: [...expected.links, "https://shop.example/privacy"] };
    expect(releaseVerdict(checkRelease(facts, two))).toBe("INCOMPLETE");
  });
});
