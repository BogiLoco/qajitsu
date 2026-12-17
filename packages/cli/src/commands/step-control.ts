import { join } from "node:path";
import {
  StepControlSchema,
  type EventLog,
  type PausedStep,
  type StepControl,
  type StepPause,
} from "@qajitsu/core";
import { openPrivateFile } from "../private-file.js";

/** The controls as they are when nobody set any. */
export const NO_STEP_CONTROL: StepControl = { paused: false, next: 0, paceMs: 0 };

/** The longest a run holds before a step; then the case stops and is never PASSED (a pause someone left). */
export const MAX_HOLD_MS = 30 * 60_000;

/**
 * Reads a run's step controls: only a private file of this user that is not a link and holds a valid record; anything
 * else counts as no controls (the run goes on as if nobody pressed anything).
 */
export async function readStepControl(runDir: string): Promise<StepControl> {
  const found = await openPrivateFile(join(runDir, "control", "step.json"));
  if (typeof found === "string") return NO_STEP_CONTROL;
  try {
    return StepControlSchema.parse(JSON.parse(found.text));
  } catch {
    return NO_STEP_CONTROL;
  }
}

/**
 * The step controls of a run of one case (REQ-WEB-05/AC7, ADR-0020 decision 8): before every step the run reads
 * `control/step.json`; a pace waits, a pause holds until resumed or until "next step" lets exactly one step through.
 * A cancel ends a hold or a pace at once. A hold longer than `maxHoldMs` stops the case (an error, never PASSED). The
 * runner does not count a hold against the attempt's time; how long each case was held is reported through `onHold`.
 *
 * @param runDir - The run's folder.
 * @param options - The journal, the run's cancel signal, the clock and, for tests, the sleep.
 */
export function controlStepPause(
  runDir: string,
  options: {
    readonly events: EventLog;
    readonly signal?: AbortSignal | undefined;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly pollMs?: number;
    readonly now?: () => number;
    readonly maxHoldMs?: number;
    readonly onHold?: (caseId: string, heldMs: number) => void;
    /** A hold started (the run or session now waits for a person). */
    readonly onHoldStart?: (caseId: string) => void;
  },
): StepPause {
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((done) => {
        const timer = setTimeout(done, ms);
        options.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            done();
          },
          { once: true },
        );
      }));
  const person = (control: StepControl) => ({ kind: "user", name: control.by ?? "console" }) as const;
  let lastNext: number | undefined;
  return async (step: PausedStep) => {
    let control = await readStepControl(runDir);
    // The counter as it was when the run first looked: earlier presses let nothing through.
    lastNext ??= control.next;
    if (control.paceMs > 0) {
      options.events.emit("run", person(control), "step.paced", {
        caseId: step.caseId,
        stepId: step.stepId,
        paceMs: control.paceMs,
      });
      await sleep(control.paceMs);
    }
    const started = now();
    let held = false;
    for (;;) {
      if (options.signal?.aborted === true) return "stop";
      control = await readStepControl(runDir);
      const release = !control.paused || control.next > lastNext;
      if (release) {
        if (held) {
          const heldMs = now() - started;
          options.onHold?.(step.caseId, heldMs);
          options.events.emit("run", person(control), control.paused ? "step.next" : "step.resumed", {
            caseId: step.caseId,
            stepId: step.stepId,
            heldMs,
          });
        } else if (control.paused)
          options.events.emit("run", person(control), "step.next", {
            caseId: step.caseId,
            stepId: step.stepId,
          });
        lastNext = control.next;
        return "continue";
      }
      if (now() - started >= (options.maxHoldMs ?? MAX_HOLD_MS)) {
        options.onHold?.(step.caseId, now() - started);
        options.events.emit("run", { kind: "system", name: "orchestrator" }, "step.hold_expired", {
          caseId: step.caseId,
          stepId: step.stepId,
          heldMs: now() - started,
        });
        return "stop";
      }
      if (!held) {
        held = true;
        options.onHoldStart?.(step.caseId);
        options.events.emit("run", person(control), "step.paused", {
          caseId: step.caseId,
          stepId: step.stepId,
        });
      }
      await sleep(options.pollMs ?? 300);
    }
  };
}
