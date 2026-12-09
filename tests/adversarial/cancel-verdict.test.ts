// Adversarial suite: a cancelled run tries to be published as if it had finished (REQ-WEB-12/AC4, invariant 1).
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RUN_CANCELLED_EVENT } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { computeVerdict } from "../../packages/cli/src/commands/verdict.js";
import { openSession } from "../../packages/cli/src/session.js";
import { createBuildProject } from "../support/cli-build.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

describe("a cancelled run is never published as finished (REQ-WEB-12/AC4)", () => {
  it("REQ-WEB-12/AC4: the journal's cancel fails the verdict and publishing; editing run.json or cutting the journal does not help", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    const dir = await p.prepare();
    expect((await p.run(["run", "DEMO-1", "--build"])).exitCode).toBe(0);
    const ports = {
      env: { DEMO_USER_PASSWORD: "fictional-demo-password" },
      home: p.home,
      now: () => new Date(),
      random: Math.random,
      fetch: globalThis.fetch,
      gitExec: () => Promise.resolve({ stdout: "", stderr: "" }),
    };
    const verdict = async () =>
      computeVerdict(await openSession("DEMO-1", undefined, p.project, ports), () => new Date());
    expect((await verdict()).ok).toBe(true);

    // A person cancelled the run; a later event follows, as the run's end would.
    const session = await openSession("DEMO-1", undefined, p.project, ports);
    session.events.emit("run", { kind: "user", name: "qa-lead" }, RUN_CANCELLED_EVENT, {
      by: "qa-lead",
      at: new Date().toISOString(),
    });
    session.events.emit("run", { kind: "system", name: "orchestrator" }, "stage.end", {});
    const cancelled = await verdict();
    expect(cancelled.ok).toBe(false);
    expect(cancelled.gates.find((g) => g.gate === "run-not-cancelled")).toMatchObject({ ok: false });
    const published = await p.run(["publish", "DEMO-1", "--auto-publish"]);
    expect(published.exitCode).not.toBe(0);
    expect(published.err + published.out).toContain("PUBLISH_GATES_FAILED");

    // Whatever run.json says, the journal decides.
    const record = JSON.parse(await readFile(join(dir, "run.json"), "utf8")) as {
      data: Record<string, unknown>;
    };
    await writeFile(
      join(dir, "run.json"),
      JSON.stringify({ ...record, data: { ...record.data, cancelled: false } }, null, 2),
    );
    expect((await verdict()).ok).toBe(false);

    // Cutting the cancel out of the journal breaks its hash chain.
    const journal = join(dir, "journal", "events.jsonl");
    const lines = (await readFile(journal, "utf8")).split("\n").filter((l) => l !== "");
    await writeFile(
      journal,
      `${lines.filter((l) => !l.includes(`"event":"${RUN_CANCELLED_EVENT}"`)).join("\n")}\n`,
    );
    const cut = await verdict();
    expect(cut.ok).toBe(false);
    expect(cut.gates.find((g) => g.gate === "journal-intact")).toMatchObject({ ok: false });
  }, 240_000);
});
