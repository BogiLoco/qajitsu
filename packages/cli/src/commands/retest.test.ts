import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEventLines, readRunIndex, type TicketKey } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { startShop } from "../../../../examples/demo-shop/api/server.mjs";
import { createDemoPipeline, DEMO_PASSWORD } from "../../../../tests/support/cli-pipeline.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const BUG = "BUG_CART_TOTAL_ROUNDING";

/** DEMO-1 executed on a shop with the rounding bug: TC-01 FAILED, TC-02 PASSED; `deploy` adds another shop. */
const failedRun = async (flag: string | undefined = BUG) => {
  let n = 0;
  const start = Date.parse("2026-10-03T10:46:00Z");
  const p = await createDemoPipeline({
    ...(flag ? { flag } : {}),
    // Every run gets its own id and a later time.
    ports: { random: () => (n++ % 97) / 97, now: () => new Date(start + n * 60_000) },
  });
  cleanups.push(p.cleanup);
  const runs = join(p.home, "runs");
  const ticket = "DEMO-1" as TicketKey;
  const latest = async () => (await readRunIndex(runs, ticket)).latest ?? "";
  await p.run(["fetch", "DEMO-1"]);
  const fixtures = new URL("../../../../fixtures/", import.meta.url);
  const draft = await readFile(new URL("plans/demo-1-draft.json", fixtures), "utf8");
  const analysis = JSON.stringify({
    summary: "Cart API.",
    change_type: ["api"],
    endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
    confidence: "high",
  });
  await p.run(["plan", "DEMO-1"], { script: [{ text: analysis }, { text: draft }] });
  await p.run(["approve", "DEMO-1"]);
  const source = await latest();
  const dir = join(runs, "DEMO-1", source);
  for (const id of ["TC-01", "TC-02"])
    await writeFile(
      join(dir, "specs", `${id}.spec.ts`),
      await readFile(new URL(`specs/demo-1/${id}.spec.ts`, fixtures), "utf8"),
    );
  const executed = await p.run(["run", "DEMO-1"]);
  expect(executed.exitCode).toBe(flag ? 1 : 0);
  /** Another deployed version, as an environment profile of the project. */
  const deploy = async (name: string, bug?: string) => {
    const shop = await startShop({
      env: { DEMO_USER_PASSWORD: DEMO_PASSWORD, ...(bug ? { [bug]: "1" } : {}) },
    });
    cleanups.push(() => shop.close());
    const qa = join(p.project, ".qa");
    const local = await readFile(join(qa, "envs", "local.yaml"), "utf8");
    await writeFile(
      join(qa, "envs", `${name}.yaml`),
      local.replace(/^base_url: .*$/m, `base_url: ${shop.url}`),
    );
    const yaml = join(qa, "qa.project.yaml");
    await writeFile(
      yaml,
      (await readFile(yaml, "utf8")).replace(/allowlist: \[/, `allowlist: ['${shop.url}', `),
    );
  };
  const report = async () => {
    const base = join(p.home, ".qajitsu", "projects", "demo", "exports", "retest");
    const last = (await readdir(base)).sort().at(-1) ?? "";
    return readFile(join(base, last, "report.html"), "utf8");
  };
  return { ...p, runs, dir, source, latest, deploy, report };
};

describe("qj retest (REQ-VER-25)", () => {
  it("REQ-VER-25/AC1+AC3+AC4+AC5+AC6: the failed case runs again unchanged on each new version: still failing, fixed, returned", async () => {
    const p = await failedRun();
    await p.deploy("v2", BUG);
    await p.deploy("v3");
    const recordFile = join(p.dir, "run.json");
    const record = JSON.parse(await readFile(recordFile, "utf8")) as { data: Record<string, unknown> };
    record.data["bugs"] = [{ caseId: "TC-01", key: "DEMO-90" }];
    await writeFile(recordFile, JSON.stringify(record));

    const still = await p.run(["retest", "--env", "v2"]);
    expect(still.err).toBe("");
    expect(still.out).toContain("**1 known failure(s) retested: 1 STILL FAILING.**");
    expect(still.out).toMatch(
      /\| STILL FAILING \| DEMO-1 \| TC-01 \| .* \| DEMO-90 \| .*fails as before \(S1 /,
    );
    expect(still.exitCode).toBe(1);

    const fixed = await p.run(["retest", "--env", "v3", "--tickets", "DEMO-1"]);
    expect(fixed.out).toContain("**1 known failure(s) retested: 1 FIXED.**");
    expect(fixed.out).toContain(
      "unknown version: FAILED → unknown version: FAILED → unknown version: PASSED",
    );
    expect(fixed.exitCode).toBe(0);
    expect(await p.report()).toContain('<td class="ok">FIXED</td>');

    const returned = await p.run(["retest", "--env", "v2"]);
    expect(returned.out).toContain("1 RETURNED");
    expect(returned.exitCode).toBe(1);

    // Only the failed case ran, with the spec that failed and without any model.
    const index = await readRunIndex(p.runs, "DEMO-1" as TicketKey);
    expect(index.runs).toHaveLength(4);
    const retest = join(p.runs, "DEMO-1", index.runs[1]?.runId ?? "");
    expect(await readdir(join(retest, "specs"))).toEqual(["TC-01.spec.ts"]);
    expect(await readFile(join(retest, "specs", "TC-01.spec.ts"), "utf8")).toBe(
      await readFile(join(p.dir, "specs", "TC-01.spec.ts"), "utf8"),
    );
    const { events } = parseEventLines(await readFile(join(retest, "journal", "events.jsonl"), "utf8"));
    expect(events.filter((e) => e.actor.kind === "agent" || e.event === "model.usage")).toEqual([]);

    // A retest never stands for the ticket.
    expect(index.latest).toBe(p.source);
    const published = await p.run(["publish", "DEMO-1", "--run", index.runs[2]?.runId ?? ""]);
    expect(published.exitCode).toBe(3);
    expect(published.err).toContain("[RETEST_NOT_PUBLISHABLE]");
  }, 240_000);

  it("REQ-VER-25/AC6 + REQ-PUB-09/AC1: a release stays not ready when only the retest of its failed case passed", async () => {
    const p = await failedRun();
    await p.deploy("v3");
    const file = join(p.project, "tickets", "DEMO-1.json");
    const ticket = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    await writeFile(file, JSON.stringify({ ...ticket, fixVersions: ["2.4"] }));
    expect((await p.run(["retest", "--env", "v3"])).exitCode).toBe(0);
    const release = await p.run(["release", "2.4"]);
    expect(release.out).toContain("NOT READY: 0 of 1 ticket(s) ready");
    expect(release.out).toContain("1 PASSED, 1 FAILED");
  }, 240_000);

  it("REQ-VER-25/AC5: nothing failed is exit 0; a ticket asked for without a run is exit 2; a bad key is an error", async () => {
    const p = await failedRun("");
    const none = await p.run(["retest"]);
    expect([none.exitCode, none.out]).toEqual([0, expect.stringContaining("nothing to retest")]);
    const unknown = await p.run(["retest", "--tickets", "DEMO-77"]);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.out).toContain("- DEMO-77: no executed run to retest");
    const bad = await p.run(["retest", "--tickets", "nope"]);
    expect([bad.exitCode, bad.err]).toEqual([3, expect.stringContaining("TICKET_KEY_INVALID")]);
  }, 240_000);
});
