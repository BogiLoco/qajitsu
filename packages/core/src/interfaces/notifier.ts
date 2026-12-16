import { z } from "zod";

/** What a notification is about (REQ-PUB-12/AC1): something waits for a person, or a run ended. */
export const NOTIFICATION_EVENTS = [
  "plan-approval",
  "manual-step",
  "publish-preview",
  "author-question",
  "run-ended",
] as const;

/** One kind of notification. */
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/**
 * A message for a person (REQ-PUB-12/AC2+AC3, ADR-0022): written by core code from computed results, masked before it is
 * stored; never an agent's text, evidence content or page text.
 */
export const NotificationSchema = z.strictObject({
  schema: z.literal(1),
  id: z.string().regex(/^[0-9]{8}T[0-9]{6}-[a-z0-9]{6}$/),
  event: z.enum(NOTIFICATION_EVENTS),
  at: z.iso.datetime(),
  project: z.string().min(1).max(100),
  ticket: z.string().min(1).max(40).optional(),
  runId: z.string().min(1).max(80).optional(),
  /** One line, e.g. "DEMO-1: plan v2 waits for approval". */
  title: z.string().min(1).max(300),
  /** A few short lines computed from the results, e.g. "3 PASSED, 1 FAILED". */
  lines: z.array(z.string().max(300)).max(20),
  /** The item in the console: a full address when `notifications.console_url` is set, else its path. */
  link: z.string().max(2000),
});

/** One notification. */
export type Notification = z.infer<typeof NotificationSchema>;

/**
 * A channel's plugin (REQ-PUB-12/AC5, ADR-0022): formats a core-written message for its channel and sends it. It decides
 * nothing; a failure is retried from the outbox and never reaches a run.
 */
export interface Notifier {
  readonly id: string;
  /**
   * Sends one message.
   *
   * @throws when the channel did not take it; the outbox retries it later.
   */
  send(message: Notification, signal?: AbortSignal): Promise<void>;
}
