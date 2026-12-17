// The feature guide and the architecture pages (REQ-NFR-03/AC4): every feature says how it works and why it exists,
// every page is in the index and has a diagram, every relative link resolves, and every `qj` command a page names
// exists. A page that drifts from the CLI, or a feature written without its reason, fails here. The diagrams are
// Mermaid, which GitHub renders; `flows.md` shows the everyday flows end to end, so it has flows, not features.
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
    for (const page of featurePages.filter((p) => p !== "flows.md")) {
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

  it("REQ-NFR-03/AC4: every page shows its flows as diagrams, and flows.md has one per everyday flow", () => {
    const diagrams = (page: string): number => [...read(page).matchAll(/^```mermaid$/gm)].length;
    const without = allPages.filter((p) => p !== "docs/features/README.md" && diagrams(p) === 0);
    expect(without).toEqual([]);
    const flows = read("docs/features/flows.md");
    expect(diagrams("docs/features/flows.md")).toBe([...flows.matchAll(/^## \d+\. /gm)].length);
    // An unclosed fence would swallow the rest of the page.
    for (const page of allPages) expect([...read(page).matchAll(/^```/gm)].length % 2, page).toBe(0);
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
