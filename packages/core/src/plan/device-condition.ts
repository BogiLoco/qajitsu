import { z } from "zod";

/** Longest time in the background or behind the lock screen, and the longest move of the clock, in seconds. */
const MAX_PAUSE_S = 600;
const MAX_CLOCK_S = 31 * 86_400;
/** Seconds of `background` and `lock` when the plan names none. */
const DEFAULT_PAUSE_S = 5;

/**
 * One condition of the phone a step of a mobile case starts with (REQ-EXEC-71/AC1). It is part of the approved plan
 * (invariant 3): QAJitsu performs it, a spec cannot start, change or skip it.
 */
export const DeviceConditionSchema = z
  .strictObject({
    do: z.enum([
      "offline",
      "online",
      "background",
      "lock",
      "restart_app",
      "reboot",
      "advance_clock",
      "update_app",
      "new_phone",
    ]),
    /** `background` and `lock`: how long (default 5); `advance_clock`: how far, at most 31 days. */
    seconds: z.number().int().min(1).max(MAX_CLOCK_S).optional(),
  })
  .superRefine((c, ctx) => {
    const problem =
      c.do === "advance_clock"
        ? c.seconds === undefined
          ? "advance_clock needs seconds"
          : undefined
        : c.do === "background" || c.do === "lock"
          ? (c.seconds ?? DEFAULT_PAUSE_S) > MAX_PAUSE_S
            ? `${c.do} takes 1 to ${String(MAX_PAUSE_S)} seconds`
            : undefined
          : c.seconds !== undefined
            ? `${c.do} takes no seconds`
            : undefined;
    if (problem !== undefined) ctx.addIssue({ code: "custom", path: ["seconds"], message: problem });
  });

/** One condition of the phone (REQ-EXEC-71). */
export type DeviceCondition = z.infer<typeof DeviceConditionSchema>;

/**
 * How long a condition lasts or how far it moves the clock.
 *
 * @param c - The condition of the plan.
 * @returns Seconds; 0 for conditions without a length.
 */
export const conditionSeconds = (c: DeviceCondition): number =>
  c.seconds ?? (c.do === "background" || c.do === "lock" ? DEFAULT_PAUSE_S : 0);

const duration = (seconds: number): string =>
  (
    [
      [Math.floor(seconds / 86_400), "d"],
      [Math.floor((seconds % 86_400) / 3600), "h"],
      [Math.floor((seconds % 3600) / 60), "min"],
      [seconds % 60, "s"],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${String(n)} ${unit}`)
    .join(" ");

/**
 * A condition in words, for the person who approves the plan (REQ-EXEC-71/AC1).
 *
 * @param c - The condition of the plan.
 * @example describeDeviceCondition({ do: "lock", seconds: 10 }) // "the screen is locked for 10 s"
 */
export function describeDeviceCondition(c: DeviceCondition): string {
  const time = duration(conditionSeconds(c));
  switch (c.do) {
    case "offline":
      return "the network goes off";
    case "online":
      return "the network comes back";
    case "background":
      return `the app goes to the background for ${time}`;
    case "lock":
      return `the screen is locked for ${time}`;
    case "restart_app":
      return "the app is closed and opened again";
    case "reboot":
      return "the phone restarts and the app is opened";
    case "advance_clock":
      return `the phone's clock moves forward by ${time}`;
    case "update_app":
      return "the app is updated from the previous version, keeping its data";
    case "new_phone":
      return "the app moves to a new phone: backup, new installation, restore";
  }
}
