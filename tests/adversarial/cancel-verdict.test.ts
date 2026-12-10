// Adversarial suite: a cancelled run tries to be published as if it had finished (REQ-WEB-12/AC4, invariant 1).
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RUN_CANCELLED_EVENT } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { computeVerdict } from "../../packages/cli/src/commands/verdict.js";
import { openSession } from "../../packages/cli/src/session.js";
import { createBuildProject } from "../support/cli-build.js";
import { createDemoPipeline } from "../support/cli-pipeline.js";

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

  it("REQ-WEB-12/AC4: the cancel file alone fails the gate, and a cancelled run never reads GO", async () => {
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
    // A journal without the event (its chain anchor gone, say) still has the person's cancel file next to it.
    await mkdir(join(dir, "control"), { recursive: true });
    await writeFile(join(dir, "control", "cancel.json"), "{}");
    const verdict = await computeVerdict(
      await openSession("DEMO-1", undefined, p.project, ports),
      () => new Date(),
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.gates.find((g) => g.gate === "run-not-cancelled")).toMatchObject({ ok: false });
    // Every case PASSED before the cancel, yet the decision is not GO.
    expect(verdict.decision.decision).not.toBe("GO");
    expect(verdict.matrixMd).toContain("the run was cancelled");
  }, 240_000);

  it("REQ-WEB-12/AC4: a cancel that is there before the verdict is journaled before the seal; no certificate, no canary, no GO", async () => {
    const env: Record<string, string> = {};
    let runDir = "";
    const p = await createDemoPipeline({
      config: [
        "certificate: { signing_key: secret://env/QAJITSU_SIGNING_KEY }",
        "verification: { auditor: off, triage: off, canary: true }",
      ],
      env,
      // The person's cancel lands as the run starts, before any poll of it: only the run's last check can see it.
      beforeRun: async (dir) => {
        runDir = dir;
        await mkdir(join(dir, "control"), { recursive: true });
        await writeFile(
          join(dir, "control", "cancel.json"),
          JSON.stringify({ by: "qa-lead", at: new Date().toISOString() }),
        );
      },
    });
    cleanups.push(p.cleanup);
    const keygen = await p.run(["audit", "keygen"]);
    env["QAJITSU_SIGNING_KEY"] = Buffer.from(
      await readFile(/Private key \(mode 0600\): (\S+)/.exec(keygen.out)?.[1] ?? ""),
    ).toString("base64");
    const r = await p.executed();
    expect(r.exitCode).not.toBe(0);
    expect(r.out).toContain("No certificate: the run was cancelled.");
    expect(r.out).not.toMatch(/Decision: GO/);
    await expect(stat(join(runDir, "certificate", "certificate.dsse.json"))).rejects.toThrow();
    const journal = await readFile(join(runDir, "journal", "events.jsonl"), "utf8");
    const cancelAt = journal.indexOf('"event":"run.cancelled"');
    expect(cancelAt).toBeGreaterThan(-1);
    expect(cancelAt).toBeLessThan(journal.indexOf('"event":"run.sealed"'));
    // No canary ran for the cancelled run.
    expect(journal).not.toContain('"stage":"canary"');
    // The cancel file is sealed: removing it afterwards is a gap, so the run stays unpublishable.
    await rm(join(runDir, "control", "cancel.json"));
    expect((await p.run(["publish", "DEMO-1", "--auto-publish"])).exitCode).not.toBe(0);
  }, 240_000);
});
