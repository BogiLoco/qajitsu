// The feature guide and the architecture pages (REQ-NFR-03/AC4): every feature says how it works and why it exists,
// every page is in the index, every relative link resolves, and every `qj` command a page names exists. A page that
// drifts from the CLI, or a feature written without its reason, fails here.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createProgram } from "../../packages/cli/src/program.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p: string): string => readFileSync(join(root, p), "utf8");
const featurePages = readdirSync(join(root, "docs/features"))
  .filter((f) => f.endsWith(".md") && f !== "README.md")
  .sort();
const architecturePages = ["overview.md", "pipeline.md", "trust-model.md", "console.md"];
const allPages = [
  "docs/features/README.md",
  ...featurePages.map((f) => `docs/features/${f}`),
  ...architecturePages.map((f) => `docs/architecture/${f}`),
];

/** Top-level command names of the CLI. */
const commandNames = (): Set<string> => {
  const program = createProgram("0.0.0", {
    write: () => undefined,
    writeError: () => undefined,
    cwd: root,
    nodeVersion: "v22.22.0",
    setExitCode: () => undefined,
  });
  return new Set(program.commands.map((c) => c.name()));
};

describe("feature guide and architecture pages (REQ-NFR-03/AC4)", () => {
  it("REQ-NFR-03/AC4: the feature index lists every feature page, and every page it lists exists", () => {
    const index = read("docs/features/README.md");
    const listed = [...index.matchAll(/^\| \[[^\]]+\]\(([a-z-]+\.md)\)/gm)].map((m) => m[1]).sort();
    expect(featurePages.length).toBeGreaterThanOrEqual(10);
    expect(listed).toEqual(featurePages);
  });

  it("REQ-NFR-03/AC4: every feature says how it works and why it exists, and every page gives use cases", () => {
    const missing: string[] = [];
    for (const page of featurePages) {
      const text = read(`docs/features/${page}`);
      const sections = text.split(/\n## /).slice(1);
      expect(sections.length, page).toBeGreaterThan(0);
      for (const section of sections) {
        const title = section.split("\n")[0] ?? "";
        for (const part of ["**How it works.**", "**Why.**"])
          if (!section.includes(part)) missing.push(`${page} › ${title}: ${part}`);
      }
      if (!text.includes("**Use cases.**")) missing.push(`${page}: **Use cases.**`);
    }
    expect(missing).toEqual([]);
  });

  it("REQ-NFR-03/AC4: every relative link of the feature and architecture pages resolves", () => {
    const broken: string[] = [];
    for (const page of allPages)
      for (const m of read(page).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        const target = m[1] ?? "";
        if (/^[a-z]+:/.test(target)) continue;
        if (!existsSync(normalize(join(root, dirname(page), target)))) broken.push(`${page} → ${target}`);
      }
    expect(broken).toEqual([]);
  });

  it("REQ-NFR-03/AC4: every `qj` command the pages name is a command of the CLI", () => {
    const known = commandNames();
    const unknown: string[] = [];
    for (const page of allPages)
      for (const m of read(page).matchAll(/`qj (?:--project \S+ )?([a-z][a-z-]*)/g)) {
        const name = m[1] ?? "";
        if (!known.has(name)) unknown.push(`${page}: qj ${name}`);
      }
    expect(known.has("run")).toBe(true);
    expect(unknown).toEqual([]);
  });
});
