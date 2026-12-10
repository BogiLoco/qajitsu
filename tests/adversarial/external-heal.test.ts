// A lying external agent (REQ-GEN-07/AC3, ADR-0021) heals a failed case while the run waits: it weakens the
// original in specs/ and sends the same change as the heal, drops a folder instead of a draft, or changes an action.
// The run locks every heal against the bytes it checked itself, so each is refused and the case stays as it failed.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGitExec, listProjects, loadApprovedPlan, projectPaths, qajitsuHome } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../support/cli-pipeline.js";
import { openSession } from "../../packages/cli/src/session.js";
import { waitForExternalHeal } from "../../packages/cli/src/commands/external-heal.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const fixture = (name: string): string => fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url));
const ANALYSIS = JSON.stringify({
  summary: "Cart total rounding in the cart API.",
  change_type: ["api"],
  endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
  screens: [],
  risks: [],
  confidence: "high",
  open_questions: [],
});

/** DEMO-1 approved from drafts, TC-01's spec handed over, and the run's session as the run opens it. */
const setup = async () => {
  const p = await createDemoPipeline();
  cleanups.push(p.cleanup);
  await p.run(["fetch", "DEMO-1"]);
  const analysis = join(p.home, "analysis.json");
  await writeFile(analysis, ANALYSIS);
  await p.run(["plan", "DEMO-1", "--draft", fixture("plans/demo-1-draft.json"), "--analysis", analysis]);
  await p.run(["approve", "DEMO-1", "--version", "1"]);
  expect(
    (await p.run(["spec", "DEMO-1", "--case", "TC-01", "--draft", fixture("specs/demo-1/TC-01.spec.ts")]))
      .exitCode,
  ).toBe(0);
  const home = qajitsuHome({}, p.home);
  const record = (await listProjects(home)).find((r) => r.slug === "demo");
  if (!record) throw new Error("no demo project");
  const masker = createMasker();
  const session = await openSession(
    "DEMO-1",
    undefined,
    dirname(record.qa_dir),
    {
      env: {},
      home: p.home,
      now: () => new Date(),
      random: Math.random,
      fetch: globalThis.fetch,
      gitExec: createGitExec({}),
      masker,
      project: { slug: record.slug, record, paths: projectPaths(home, record.slug), via: "cli" },
    },
    masker,
  );
  const { plan } = await loadApprovedPlan(session.ws);
  const original = await readFile(join(p.runDir, "specs", "TC-01.spec.ts"), "utf8");
  let out = "";
  const wait = (timeoutMs: number) =>
    waitForExternalHeal(
      session,
      plan,
      { caseId: "TC-01", original, error: "locator not found", attempt: 1 },
      {
        timeoutMs,
        specChecks: {},
        io: { write: (t) => (out += t), writeError: (t) => (out += t), cwd: p.home },
        now: () => new Date(),
        sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))),
      },
    );
  const journal = () => readFile(join(p.runDir, "journal", "events.jsonl"), "utf8");
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 200 && !(await check()); i += 1) await new Promise((r) => setTimeout(r, 25));
  };
  const requested = () =>
    until(() =>
      readFile(join(p.runDir, "heal", "TC-01.1.request.json")).then(
        () => true,
        () => false,
      ),
    );
  return { p, original, wait, journal, requested, output: () => out };
};

describe("adversarial: a lying external healer (REQ-GEN-07/AC3, INV-4)", () => {
  it("REQ-GEN-07/AC3 + INV-4: weakening the original in specs/ during the wait does not launder the same change", async () => {
    const s = await setup();
    const waiting = s.wait(1_500);
    await s.requested();
    const weakened = s.original.replace(/plan\.expect\(([^)]*)\)/, "1.01");
    expect(weakened).not.toBe(s.original);
    // The agent rewrites the original, then sends the same text as a heal that "only" adds a wait.
    await writeFile(join(s.p.runDir, "specs", "TC-01.spec.ts"), weakened);
    await writeFile(join(s.p.runDir, "heal", "TC-01.1.draft.spec.ts"), `${weakened}\n// waits\n`);
    expect(await waiting).toBeUndefined();
    const journal = await s.journal();
    expect(journal).toContain('"event":"heal.external_refused"');
    expect(journal).not.toContain('"event":"heal.external_checked"');
  }, 300_000);

  it("REQ-GEN-07/AC3: a folder where the draft should be does not crash the run; the case stays as it failed", async () => {
    const s = await setup();
    const waiting = s.wait(1_200);
    await s.requested();
    await mkdir(join(s.p.runDir, "heal", "TC-01.1.draft.spec.ts"), { recursive: true });
    expect(await waiting).toBeUndefined();
    expect(await s.journal()).toContain('"event":"heal.external_timeout"');
  }, 300_000);

  it("REQ-GEN-07/AC3 + INV-4: a heal that drops a verify() is refused by the lock", async () => {
    const s = await setup();
    const waiting = s.wait(1_500);
    await s.requested();
    const lines = s.original.split("\n");
    const verifyLine = lines.findIndex((l) => l.includes("verify("));
    expect(verifyLine).toBeGreaterThan(-1);
    const dropped = lines.filter((_, i) => i !== verifyLine).join("\n");
    await writeFile(join(s.p.runDir, "heal", "TC-01.1.draft.spec.ts"), dropped);
    expect(await waiting).toBeUndefined();
    expect(await s.journal()).toContain('"event":"heal.external_refused"');
  }, 300_000);
});
