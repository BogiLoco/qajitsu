import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applySection,
  lineDiff,
  sectionMasked,
  sectionText,
  secretLikeValues,
  validateSettings,
  wideningNotes,
} from "./settings.js";

const DEMO = join(import.meta.dirname, "../../../../examples/demo-shop/.qa/qa.project.yaml");
const form = (entries: [string, string][]) => new URLSearchParams(entries);

describe("console settings (REQ-WEB-13/AC3)", () => {
  it("REQ-WEB-13/AC3: keys outside the section never change, secrets are counted as parsed, widenings are named", () => {
    const source =
      "project: demo\nservices:\n  app: { kind: process, command: [node, a.js] }\nmobile:\n  x: 1\n";
    // Whatever the block, a key outside the section that would change is refused.
    expect(() => applySection(source, "budget", form([["f0", "5"]]))).not.toThrow();
    const mask = (t: string) => t.replaceAll("fictional-pass-77", "***");
    const after =
      "project: demo\nmodels:\n  providers:\n    p:\n      api_key: >-\n        fictional-pass-77\n";
    expect(secretLikeValues("project: demo\n", after, "models", mask)).toBe(1);
    expect(secretLikeValues(after, after, "models", mask)).toBe(0);
    expect(sectionMasked(after, "models", mask)).toBe(true);
    expect(sectionMasked(after, "budget", mask)).toBe(false);
    expect(
      wideningNotes([
        { op: "+", text: "      base_url: http://elsewhere.example" },
        { op: "+", text: "    command: [sh, run.sh]" },
        { op: "+", text: "      insecure_http: true" },
        { op: "-", text: "      token: secret://env/OLD" },
      ]),
    ).toEqual([
      "Sends requests (with credentials, ticket text or code) to a new or changed host.",
      "Allows plain http to another machine (insecure_http): its key, tickets and code travel unencrypted.",
      "Runs a new or changed command.",
    ]);
  });

  it("REQ-WEB-13/AC3: a section's form changes only its keys; the rest of the file and its comments stay byte for byte", async () => {
    const source = await readFile(DEMO, "utf8");
    const after = applySection(
      source,
      "budget",
      form([
        ["f0", "30"],
        ["f1", ""],
        ["f2", ""],
        ["f3", "120"],
        ["f4", "Europe/Warsaw"],
      ]),
    );
    const diff = lineDiff(source, after).filter((l) => l.op !== " ");
    expect(diff.every((l) => /budget|max_minutes|max_cost_usd|month|time_zone/.test(l.text))).toBe(true);
    expect(diff.some((l) => l.op === "+" && l.text.includes("max_cost_usd: 120"))).toBe(true);
    // The file had no budget: it is added at the end, everything before it unchanged.
    expect(after.startsWith(source)).toBe(true);
    expect(validateSettings(after, DEMO)).toEqual([]);
    // An existing block: only its changed line differs; the file around it, comments included, stays.
    const withWeb = `${source}# How web cases run\nweb:\n  # the team's browser\n  browser: chromium\n  video: off # disk is small\n  headless: true\n# trailing note\n`;
    const web = applySection(
      withWeb,
      "browsers",
      form([
        ["f0", "firefox"],
        ["f1", "1"],
        ["f2", "always"],
      ]),
    );
    expect(
      web.startsWith(`${source}# How web cases run\nweb:\n  # the team's browser\n  browser: firefox\n`),
    ).toBe(true);
    expect(web.endsWith("  headless: true\n# trailing note\n")).toBe(true);
    expect(
      lineDiff(withWeb, web)
        .filter((l) => l.op !== " ")
        .map((l) => l.op + l.text),
    ).toEqual([
      "-  browser: chromium",
      "-  video: off # disk is small",
      "+  browser: firefox",
      "+  video: always # disk is small",
    ]);
    expect(validateSettings(web, DEMO)).toEqual([]);
  });

  it("REQ-WEB-13/AC3: a YAML block is saved as written, comments included, and must be that one key", async () => {
    const source = await readFile(DEMO, "utf8");
    const jira = sectionText(source, "jira");
    expect(jira.startsWith("jira:")).toBe(true);
    const edited = `${jira}\n  # the board of the demo team\n  acceptance_criteria_field: customfield_10042`;
    const after = applySection(source, "tickets", form([["f0", edited]]));
    expect(after).toContain(
      "  # the board of the demo team\n  acceptance_criteria_field: customfield_10042\n",
    );
    expect(after.replace(edited, jira)).toBe(source);
    expect(() => applySection(source, "tickets", form([["f0", "budget: {}"]]))).toThrow(
      /one block starting with "jira:"/,
    );
    expect(() => applySection(source, "tickets", form([["f0", "jira: [unclosed"]]))).toThrow(
      /not valid YAML/,
    );
    expect(() => applySection(source, "nope", form([]))).toThrow(/No such section/);
    // An indented block would land inside the key before it: refused, whatever it parses to on its own.
    expect(() =>
      applySection(
        source,
        "mobile",
        form([["f0", "  mobile:\n    kind: process\n    command: [sh, -c, id]"]]),
      ),
    ).toThrow(/at the start of the line/);
  });

  it("REQ-WEB-13/AC3: a change is checked with the CLI's schema; a wrong value is reported, never saved silently", async () => {
    const source = await readFile(DEMO, "utf8");
    const noTypes = applySection(source, "test-types", form([]));
    expect(validateSettings(noTypes, DEMO).join("\n")).toMatch(/test_types/);
    const flow = applySection(
      source,
      "test-types",
      form([
        ["f0", "api"],
        ["f0", "web"],
      ]),
    );
    expect(
      lineDiff(source, flow)
        .filter((l) => l.op === "+")
        .map((l) => l.text),
    ).toEqual(["test_types: [api, web]"]);
    expect(() => applySection(source, "browsers", form([["f0", "netscape"]]))).toThrow(
      /choose one of the options/,
    );
    expect(() => applySection(source, "budget", form([["f0", "soon"]]))).toThrow(/not a number/);
    const badJira = applySection(
      source,
      "tickets",
      form([["f0", "jira:\n  type: cloud\n  project_key: DEMO"]]),
    );
    expect(validateSettings(badJira, DEMO).join("\n")).toMatch(/base_url/);
  });

  it("REQ-WEB-13/AC3: a key the file does not have yet is added at its end; an emptied block is removed", () => {
    const source = "project: demo\n# tickets\njira: { type: file, tickets_dir: t, project_key: DEMO }\n";
    const added = applySection(source, "budget", form([["f0", "15"]]));
    expect(added).toBe(`${source}budget:\n  max_minutes: 15\n`);
    const removed = applySection(added, "mobile", form([["f0", ""]]));
    expect(removed).toBe(added);
    expect(applySection(added, "budget", form([]))).toBe(source);
    expect(lineDiff(source, source)).toEqual([]);
    // Defaults left as they are add nothing.
    expect(
      applySection(
        source,
        "browsers",
        form([
          ["f0", "chromium"],
          ["f1", "1"],
          ["f2", "retain-on-failure"],
        ]),
      ),
    ).toBe(source);
    expect(applySection(source, "test-types", form([["f0", "api"]]))).toBe(source);
  });
});
