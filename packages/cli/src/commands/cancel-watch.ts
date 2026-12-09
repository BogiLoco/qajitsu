import { readFile } from "node:fs/promises";
import { RUN_CANCELLED_EVENT, RunCancelSchema } from "@qajitsu/core";

/** A run's watch for a person's cancel (REQ-WEB-12/AC4, ADR-0020). */
export interface CancelWatch {
  readonly cancel: { readonly signal: AbortSignal; readonly reason: () => string };
  /**
   * The run's last check, awaited before its verdict: a cancel that landed after the last poll is still journaled and
   * aborts; after it the watch writes nothing more.
   */
  readonly settle: () => Promise<void>;
}

/** The watch of a command that never ran a case (nothing to cancel). */
export const idleCancelWatch: CancelWatch = {
  cancel: { signal: new AbortController().signal, reason: () => "cancelled" },
  settle: () => Promise.resolve(),
};

/**
 * Watches the run's `control/cancel.json` (ADR-0020). Any file there counts, even one that cannot be read (failing
 * closed toward stopping): the run aborts and `run.cancelled` goes to the journal once, with who asked, before the
 * abort reaches the cases.
 *
 * @param ws - The run (its paths).
 * @param events - The run's journal.
 * @param now - The clock.
 * @param pollMs - How often the file is looked for (1 s).
 */
export function watchCancel(
  ws: { readonly path: (...parts: string[]) => string },
  events: {
    readonly emit: (
      stage: string,
      actor: { kind: "user"; name: string },
      event: string,
      details?: unknown,
    ) => void;
  },
  now: () => Date,
  pollMs = 1_000,
): CancelWatch {
  const controller = new AbortController();
  let by = "a person";
  let stopped = false;
  let inFlight: Promise<void> = Promise.resolve();
  // A function, not a value: the flags change while the file is read.
  const over = (): boolean => controller.signal.aborted || stopped;
  const check = async (): Promise<void> => {
    if (over()) return;
    const text = await readFile(ws.path("control", "cancel.json"), "utf8").catch((error: unknown) =>
      typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
        ? undefined
        : "",
    );
    // Stopped while reading: the run's verdict is being computed; it reads the file itself.
    if (text === undefined || over()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = undefined;
    }
    const parsed = RunCancelSchema.safeParse(raw);
    if (parsed.success) by = parsed.data.by;
    events.emit("run", { kind: "user", name: by }, RUN_CANCELLED_EVENT, { by, at: now().toISOString() });
    controller.abort();
  };
  const poll = (): void => {
    inFlight = inFlight.then(check, check);
  };
  poll();
  const timer = setInterval(poll, pollMs);
  timer.unref();
  return {
    cancel: { signal: controller.signal, reason: () => `cancelled by ${by}` },
    settle: async () => {
      clearInterval(timer);
      poll();
      await inFlight;
      stopped = true;
    },
  };
}
