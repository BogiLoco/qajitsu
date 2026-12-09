import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { watchCancel } from "./cancel-watch.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const lab = async () => {
  const dir = await mkdtemp(join(tmpdir(), "qj-cancel-watch-"));
  dirs.push(dir);
  const emitted: { event: string; details: unknown }[] = [];
  const ws = { path: (...p: string[]) => join(dir, ...p) };
  const events = {
    emit: (_s: string, _a: unknown, event: string, details?: unknown) => emitted.push({ event, details }),
  };
  return { dir, emitted, ws, events };
};

describe("the run's watch for a cancel (REQ-WEB-12/AC4, ADR-0020)", () => {
  it("REQ-WEB-12/AC4: a cancel that lands after the last poll is caught by the run's last check, before its verdict", async () => {
    const l = await lab();
    const watch = watchCancel(l.ws, l.events, () => new Date("2026-12-09T16:00:00.000Z"), 60_000);
    await new Promise((r) => setTimeout(r, 20));
    await mkdir(join(l.dir, "control"), { recursive: true });
    await writeFile(
      join(l.dir, "control", "cancel.json"),
      JSON.stringify({ by: "qa-lead", at: "2026-12-09T16:00:00.000Z" }),
    );
    expect(watch.cancel.signal.aborted).toBe(false);
    await watch.settle();
    expect(watch.cancel.signal.aborted).toBe(true);
    expect(l.emitted).toEqual([
      { event: "run.cancelled", details: { by: "qa-lead", at: "2026-12-09T16:00:00.000Z" } },
    ]);
    expect(watch.cancel.reason()).toBe("cancelled by qa-lead");
  });

  it("REQ-WEB-12/AC4: after its last check the watch writes nothing more to the journal", async () => {
    const l = await lab();
    const watch = watchCancel(l.ws, l.events, () => new Date(), 5);
    await watch.settle();
    await mkdir(join(l.dir, "control"), { recursive: true });
    await writeFile(join(l.dir, "control", "cancel.json"), "{}");
    await new Promise((r) => setTimeout(r, 50));
    expect(l.emitted).toEqual([]);
  });

  it("REQ-WEB-12/AC4: a cancel file that cannot be read still cancels, once", async () => {
    const l = await lab();
    await mkdir(join(l.dir, "control", "cancel.json"), { recursive: true });
    const watch = watchCancel(l.ws, l.events, () => new Date("2026-12-09T16:00:00.000Z"), 5);
    await new Promise((r) => setTimeout(r, 40));
    await watch.settle();
    expect(watch.cancel.signal.aborted).toBe(true);
    expect(l.emitted).toHaveLength(1);
    expect(watch.cancel.reason()).toBe("cancelled by a person");
  });
});
