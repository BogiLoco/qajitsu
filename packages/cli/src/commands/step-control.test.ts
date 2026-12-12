import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeControlFile } from "./cancel-request.js";
import { controlStepPause, readStepControl } from "./step-control.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
const runDir = async () => {
  const d = await mkdtemp(join(tmpdir(), "qj-step-"));
  dirs.push(d);
  return d;
};
const step = { caseId: "TC-01", stepId: "S1", action: "a", expected: "e" };
const journal = () => {
  const events: string[] = [];
  return { events, log: { emit: (_s: string, _a: unknown, event: string) => events.push(event) } as never };
};

describe("step controls of a run (REQ-WEB-05/AC7)", () => {
  it("REQ-WEB-05/AC7: without controls every step goes on; a pace waits before each step", async () => {
    const dir = await runDir();
    const waits: number[] = [];
    const { log } = journal();
    const pause = controlStepPause(dir, { events: log, sleep: (ms) => (waits.push(ms), Promise.resolve()) });
    expect(await pause(step)).toBe("continue");
    expect(waits).toEqual([]);
    await writeControlFile(dir, "step.json", { paused: false, next: 0, paceMs: 1500 });
    expect(await pause(step)).toBe("continue");
    expect(waits).toEqual([1500]);
  });

  it("REQ-WEB-05/AC7: a pause holds; next step lets exactly one step through; resume goes on", async () => {
    const dir = await runDir();
    await writeControlFile(dir, "step.json", { paused: true, next: 4, paceMs: 0 });
    const { log, events } = journal();
    let polls = 0;
    const pause = controlStepPause(dir, {
      events: log,
      sleep: async () => {
        polls += 1;
        // A person presses "next step" while the run holds.
        if (polls === 3) await writeControlFile(dir, "step.json", { paused: true, next: 5, paceMs: 0 });
      },
    });
    expect(await pause(step)).toBe("continue");
    expect(events).toEqual(["step.paused", "step.next"]);
    // Still paused: the next step holds again until resumed.
    polls = 100;
    const held = pause({ ...step, stepId: "S2" });
    await new Promise((r) => setTimeout(r, 20));
    await writeControlFile(dir, "step.json", { paused: false, next: 5, paceMs: 0 });
    expect(await held).toBe("continue");
    expect(events).toEqual(["step.paused", "step.next", "step.paused", "step.resumed"]);
  });

  it("REQ-WEB-05/AC7 + REQ-WEB-12/AC4: a cancel ends a hold; presses from before the run let nothing through", async () => {
    const dir = await runDir();
    await writeControlFile(dir, "step.json", { paused: true, next: 9, paceMs: 0 });
    const cancel = new AbortController();
    const { log } = journal();
    const pause = controlStepPause(dir, {
      events: log,
      signal: cancel.signal,
      sleep: () => {
        cancel.abort();
        return Promise.resolve();
      },
    });
    expect(await pause(step)).toBe("stop");
  });

  it("REQ-WEB-05/AC7: a control file that is not valid, not private or a link counts as no controls", async () => {
    const dir = await runDir();
    await mkdir(join(dir, "control"), { mode: 0o700 });
    await writeFile(
      join(dir, "control", "step.json"),
      JSON.stringify({ paused: true, next: 0, paceMs: 99_999 }),
      {
        mode: 0o600,
      },
    );
    expect(await readStepControl(dir)).toEqual({ paused: false, next: 0, paceMs: 0 });
    await rm(join(dir, "control", "step.json"));
    await writeFile(join(dir, "elsewhere.json"), JSON.stringify({ paused: true, next: 0, paceMs: 0 }), {
      mode: 0o600,
    });
    await symlink(join(dir, "elsewhere.json"), join(dir, "control", "step.json"));
    expect((await readStepControl(dir)).paused).toBe(false);
  });

  it("REQ-WEB-05/AC7: a hold longer than its limit stops the case, with the time it held", async () => {
    const dir = await runDir();
    await writeControlFile(dir, "step.json", { paused: true, next: 0, paceMs: 0 });
    let clock = 0;
    const held: number[] = [];
    const { log, events } = journal();
    const pause = controlStepPause(dir, {
      events: log,
      now: () => clock,
      maxHoldMs: 60_000,
      onHold: (_c, ms) => held.push(ms),
      sleep: () => {
        clock += 20_000;
        return Promise.resolve();
      },
    });
    expect(await pause(step)).toBe("stop");
    expect(events).toEqual(["step.paused", "step.hold_expired"]);
    expect(held).toEqual([60_000]);
  });

  it("REQ-WEB-05/AC7 + REQ-WEB-12/AC4: a cancel ends a pace wait at once", async () => {
    const dir = await runDir();
    await writeControlFile(dir, "step.json", { paused: false, next: 0, paceMs: 10_000 });
    const cancel = new AbortController();
    const { log } = journal();
    const pause = controlStepPause(dir, { events: log, signal: cancel.signal });
    const started = Date.now();
    setTimeout(() => {
      cancel.abort();
    }, 50);
    expect(await pause(step)).toBe("stop");
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
