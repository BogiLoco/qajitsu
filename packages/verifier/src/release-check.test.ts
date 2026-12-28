import { describe, expect, it } from "vitest";
import {
  checkRelease,
  releaseVerdict,
  type ReleaseExpectations,
  type ReleaseFacts,
} from "./release-check.js";

const SERVER = "https://api.shop.example";
const TERMS = "https://shop.example/terms";
const expected: ReleaseExpectations = {
  server: SERVER,
  forbiddenAddresses: ["10.0.2.2"],
  permissions: ["android.permission.CAMERA"],
  backup: "forbidden",
  links: [TERMS],
};
const good: ReleaseFacts = {
  cleanBuild: { value: { ok: true, detail: "built app@abc" } },
  signers: { value: ["CN=Shop, O=Shop"] },
  appId: { value: { actual: "dev.shop", expected: "dev.shop" } },
  debuggable: { value: false },
  permissions: { value: ["android.permission.CAMERA"] },
  backup: { value: "forbidden" },
  addresses: { value: [{ address: SERVER, where: "libapp.so" }] },
  start: { value: { ok: true, detail: "in front after 10 s" } },
  links: new Map([[TERMS, { value: { ok: true, detail: "HTTP 200" } }]]),
};
const judge = (facts: Partial<ReleaseFacts>, want: Partial<ReleaseExpectations> = {}) => {
  const rows = checkRelease({ ...good, ...facts }, { ...expected, ...want });
  return {
    verdict: releaseVerdict(rows),
    off: rows.filter((r) => r.result !== "OK").map((r) => `${r.id} ${r.result}: ${r.observed}`),
  };
};

describe("release check (REQ-VER-26)", () => {
  it("REQ-VER-26/AC5: READY needs every check OK", () => {
    expect(judge({})).toEqual({ verdict: "READY", off: [] });
  });

  it("REQ-VER-26/AC2: each problem of the package is named and makes it NOT READY", () => {
    for (const [facts, off] of [
      [{ cleanBuild: { value: { ok: false, detail: "gradle" } } }, "clean-build PROBLEM: gradle"],
      [{ signers: { value: [] } }, "signed PROBLEM: no valid signature"],
      [
        { signers: { value: ["C=US, O=Android, CN=Android Debug"] } },
        "signed PROBLEM: C=US, O=Android, CN=Android Debug",
      ],
      [{ appId: { value: { actual: "dev.other", expected: "dev.shop" } } }, "app-id PROBLEM: dev.other"],
      [{ appId: { value: { actual: "", expected: "" } } }, "app-id PROBLEM: none"],
      [{ debuggable: { value: true } }, "not-debuggable PROBLEM: debuggable"],
      [
        { permissions: { value: ["android.permission.CAMERA", "android.permission.RECORD_AUDIO"] } },
        "permissions PROBLEM: unexpected: android.permission.RECORD_AUDIO",
      ],
      [{ backup: { value: "allowed" } }, "backup PROBLEM: allowed"],
      [{ addresses: { value: [] } }, "server PROBLEM: not in the app"],
      [
        {
          addresses: {
            value: [
              { address: SERVER, where: "libapp.so" },
              { address: "10.0.2.2", where: "classes.dex" },
            ],
          },
        },
        "developer-addresses PROBLEM: 10.0.2.2 in classes.dex",
      ],
      [{ start: { value: { ok: false, detail: "crashed" } } }, "starts PROBLEM: crashed"],
      [
        { links: new Map([[TERMS, { value: { ok: false, detail: "HTTP 404" } }]]) },
        "links PROBLEM: HTTP 404",
      ],
    ] as const satisfies readonly (readonly [Partial<ReleaseFacts>, string])[])
      expect(judge(facts), off).toEqual({ verdict: "NOT READY", off: [off] });
    expect(
      judge(
        { addresses: { value: [{ address: "http://api.shop.example", where: "libapp.so" }] } },
        { server: "http://api.shop.example" },
      ).verdict,
    ).toBe("NOT READY");
  });

  it("REQ-VER-26/AC5: what could not be read or was not configured is NOT CHECKED, never READY", () => {
    const unknown = { unknown: "apksigner is missing" };
    for (const key of [
      "cleanBuild",
      "signers",
      "appId",
      "debuggable",
      "permissions",
      "backup",
      "addresses",
      "start",
    ] as const)
      expect(judge({ [key]: unknown }).verdict, key).toBe("INCOMPLETE");
    expect(judge({ links: new Map() }).off).toEqual(["links NOT CHECKED: the link was not opened"]);
    for (const want of [
      { server: undefined },
      { permissions: undefined },
      { backup: undefined },
      { links: undefined },
      { links: [] },
      { forbiddenAddresses: [] },
    ])
      expect(judge({}, want).verdict, JSON.stringify(want)).toBe("INCOMPLETE");
    expect(judge({}, { permissions: undefined }).off).toEqual([
      "permissions NOT CHECKED: asks for: android.permission.CAMERA",
    ]);
    // A problem is a problem, also when other checks could not run.
    expect(judge({ signers: unknown, debuggable: { value: true } }).verdict).toBe("NOT READY");
    expect(releaseVerdict([])).toBe("INCOMPLETE");
  });

  it("REQ-VER-26/AC2: a project that wants no permission at all can say so", () => {
    expect(judge({ permissions: { value: [] } }, { permissions: [] }).verdict).toBe("READY");
    expect(judge({}, { permissions: [] }).verdict).toBe("NOT READY");
  });
});
