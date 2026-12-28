import { describe, expect, it } from "vitest";
import { renderReleaseCheckMarkdown, type ReleaseCheckModel } from "./release-check.js";

const model: ReleaseCheckModel = {
  date: "2026-12-28 14:00",
  verdict: "NOT READY",
  file: { name: "app.apk", sha256: "a".repeat(64), version: "1.2.0 (7)" },
  source: "build of app@0123456789ab",
  checks: [
    { id: "signed", title: "Signed", result: "OK", observed: "CN=Shop", expected: "a release key" },
    { id: "links", title: "Links", result: "NOT CHECKED", observed: "no links", expected: "not configured" },
    { id: "starts", title: "Starts", result: "PROBLEM", observed: "crash | <b>", expected: "no crash" },
  ],
};

describe("release check report (REQ-VER-26)", () => {
  it("REQ-VER-26/AC6: names the file by SHA-256, version and source, problems first", () => {
    const text = renderReleaseCheckMarkdown(model);
    expect(text).toContain("**NOT READY**: 1 PROBLEM, 1 NOT CHECKED, 1 OK");
    expect(text).toContain("- File: app.apk, version 1.2.0 (7)");
    expect(text).toContain(`- SHA-256: ${"a".repeat(64)}`);
    expect(text).toContain("- Source: build of app@0123456789ab");
    expect(text).toContain("| PROBLEM | Starts | crash \\| &lt;b> | no crash |");
    expect(text.indexOf("| PROBLEM |")).toBeLessThan(text.indexOf("| NOT CHECKED |"));
    expect(text.indexOf("| NOT CHECKED |")).toBeLessThan(text.indexOf("| OK |"));
  });

  it("REQ-VER-26/AC7: says that it covers the package only", () => {
    const text = renderReleaseCheckMarkdown({ ...model, file: undefined });
    expect(text).toContain("covers the package only");
    expect(text).toContain("changes no test status");
    expect(text).toContain("- File: none");
  });
});
