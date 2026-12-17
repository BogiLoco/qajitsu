import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startSessionClock } from "./explore-clock.js";

const MIN = 60_000;

describe("an exploratory session's time box with holds (REQ-EXEC-15/AC5, REQ-WEB-05/AC7)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("REQ-EXEC-15/AC5: without holds the box ends at its time", () => {
    const expired = vi.fn();
    startSessionClock(10 * MIN, 30 * MIN, expired);
    vi.advanceTimersByTime(10 * MIN - 1);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it("REQ-WEB-05/AC7: while a person holds the session its box waits, and the held time is added back", () => {
    const expired = vi.fn();
    const clock = startSessionClock(10 * MIN, 30 * MIN, expired);
    vi.advanceTimersByTime(9 * MIN);
    clock.holdStarted();
    // Held past the original end: the box waits.
    vi.advanceTimersByTime(5 * MIN);
    expect(expired).not.toHaveBeenCalled();
    clock.holdEnded(5 * MIN);
    vi.advanceTimersByTime(MIN - 1);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it("REQ-WEB-05/AC7: holds add back at most the allowance over the whole session, however often a person pauses", () => {
    const start = Date.now();
    let endedAt: number | undefined;
    const expired = vi.fn(() => {
      endedAt = Date.now();
    });
    const clock = startSessionClock(10 * MIN, 30 * MIN, expired);
    // Pause and next, over and over, each just before the end.
    for (let i = 0; i < 100 && endedAt === undefined; i += 1) {
      vi.advanceTimersByTime(MIN);
      clock.holdStarted();
      vi.advanceTimersByTime(8 * MIN);
      clock.holdEnded(8 * MIN);
    }
    vi.advanceTimersByTime(60 * MIN);
    expect(expired).toHaveBeenCalledTimes(1);
    // 10 minutes of box plus at most 30 held: the session never lasts past 40 minutes.
    expect((endedAt ?? Infinity) - start).toBe(40 * MIN);
  });

  it("REQ-WEB-05/AC7: a hold longer than the allowance left ends the box during the hold", () => {
    const expired = vi.fn();
    const clock = startSessionClock(10 * MIN, 30 * MIN, expired);
    vi.advanceTimersByTime(5 * MIN);
    clock.holdStarted();
    vi.advanceTimersByTime(35 * MIN - 1);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expired).toHaveBeenCalledTimes(1);
  });
});
