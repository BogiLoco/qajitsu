/**
 * The time box of an exploratory session (REQ-EXEC-15/AC5) with a person's holds (REQ-WEB-05/AC7): the box is the
 * time the session acts in, so while a person holds it the box waits, but only up to `maxHeldMs` over the whole
 * session. Past that a hold counts against the box like any other time, so no pause and step pattern can keep a
 * session (its browser, environment and accounts) beyond its box plus `maxHeldMs`.
 */
export interface SessionClock {
  /** A hold started: the box waits, at most for what is left of the session's hold allowance. */
  readonly holdStarted: () => void;
  /** A hold ended after `heldMs`: that time, up to the allowance left, is added back to the box. */
  readonly holdEnded: (heldMs: number) => void;
  /** Stops the timer (the session ended). */
  readonly stop: () => void;
}

/**
 * Starts the clock of a session.
 *
 * @param timeBoxMs - The session's time box.
 * @param maxHeldMs - The most hold time added back over the whole session.
 * @param onExpire - Called once when the box (with the held time added back) is used up.
 * @param now - The clock; timers use real time, tests use fake timers.
 */
export function startSessionClock(
  timeBoxMs: number,
  maxHeldMs: number,
  onExpire: () => void,
  now: () => number = Date.now,
): SessionClock {
  let deadline = now() + timeBoxMs;
  let allowance = maxHeldMs;
  let timer: NodeJS.Timeout | undefined;
  let done = false;
  const arm = (at: number): void => {
    if (timer !== undefined) clearTimeout(timer);
    // Once used up the box stays used up: a hold that ends later starts nothing again.
    if (done) return;
    timer = setTimeout(
      () => {
        done = true;
        onExpire();
      },
      Math.max(0, at - now()),
    );
  };
  arm(deadline);
  return {
    holdStarted: () => {
      arm(deadline + allowance);
    },
    holdEnded: (heldMs) => {
      const added = Math.min(Math.max(0, heldMs), allowance);
      allowance -= added;
      deadline += added;
      arm(deadline);
    },
    stop: () => {
      done = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
