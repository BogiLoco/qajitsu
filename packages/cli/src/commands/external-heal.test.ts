import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGitExec, listProjects, loadApprovedPlan, projectPaths, qajitsuHome } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { openSession } from "../session.js";
import { waitForExternalHeal } from "./external-heal.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../../fixtures/${name}`, import.meta.url));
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

describe("heals from an external agent during the run (REQ-GEN-07/AC3)", () => {
  it("REQ-GEN-07/AC3: a heal that keeps every verify() is checked by the run and becomes the next attempt's spec", async () => {
    const s = await setup();
    const waiting = s.wait(30_000);
    await s.requested();
    const request = JSON.parse(await readFile(join(s.p.runDir, "heal", "TC-01.1.request.json"), "utf8")) as {
      spec: string;
      error: string;
    };
    expect(request.spec).toBe(s.original);
    const healed = join(s.p.home, "healed.spec.ts");
    await writeFile(healed, `${s.original}\n// healed: waits for the cart\n`);
    const r = await s.p.run([
      "heal",
      "DEMO-1",
      "--case",
      "TC-01",
      "--draft",
      healed,
      "--draft-by",
      "claude-code",
    ]);
    expect(r.err).toBe("");
    expect(r.exitCode).toBe(0);
    const healedSpec = await waiting;
    expect(healedSpec?.file).toMatch(/specs\/healed\/external-v1\/TC-01\.spec\.ts$/);
    expect(await readFile(healedSpec?.file ?? "", "utf8")).toContain("healed: waits for the cart");
    expect(healedSpec?.sha256).toMatch(/^[0-9a-f]{64}$/);
    const journal = await s.journal();
    expect(journal).toContain('"event":"heal.draft_handed_over"');
    expect(journal).toContain('"event":"heal.external_checked"');
  }, 300_000);

  it("REQ-GEN-07/AC3 + INV-4: a heal that changes a verify() is refused by qj heal and by the run; time out leaves the case as it failed", async () => {
    const s = await setup();
    const waiting = s.wait(1_500);
    await s.requested();
    const lying = s.original.replace(/plan\.expect\(([^)]*)\)/, "1.01");
    const file = join(s.p.home, "lying.spec.ts");
    await writeFile(file, lying);
    const r = await s.p.run(["heal", "DEMO-1", "--case", "TC-01", "--draft", file]);
    expect(r.exitCode).toBe(2);
    expect(r.out).toContain("refused");
    // The agent goes around qj heal and drops the draft where the run looks: the run checks it itself.
    await writeFile(join(s.p.runDir, "heal", "TC-01.1.draft.spec.ts"), lying);
    expect(await waiting).toBeUndefined();
    const journal = await s.journal();
    expect(journal).toContain('"event":"heal.external_refused"');
    expect(journal).toContain('"event":"heal.external_timeout"');
    expect(journal).not.toContain('"event":"heal.external_checked"');
  }, 300_000);

  it("REQ-GEN-07/AC3: qj heal needs a run that waits for a heal of the case", async () => {
    const s = await setup();
    const r = await s.p.run([
      "heal",
      "DEMO-1",
      "--case",
      "TC-01",
      "--draft",
      fixture("specs/demo-1/TC-01.spec.ts"),
    ]);
    expect(r.exitCode).toBe(3);
    expect(r.err).toContain("not waiting for a heal");
  }, 300_000);
});
