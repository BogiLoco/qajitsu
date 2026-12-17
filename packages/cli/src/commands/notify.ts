import type * as NotifyEmailPlugin from "@qajitsu/adapter-notify-email";
import type * as NotifyWebhookPlugin from "@qajitsu/adapter-notify-webhook";
import {
  AdapterError,
  deliverNotifications,
  enqueueNotification,
  maskCredentials,
  notificationId,
  type DeliveryReport,
  type NotificationEvent,
  type Notifier,
} from "@qajitsu/core";
import type { PluginLoader } from "../plugins/load.js";
import type { LoadedProject } from "../project.js";
import type { RunSession } from "../session.js";
import { pluginFetch, sessionPlugins } from "./plugin.js";

/** What a notification points at and says: written by code from computed results (REQ-PUB-12/AC2+AC3). */
export interface NotificationItem {
  readonly ticket?: string;
  readonly runId?: string;
  readonly title: string;
  readonly lines?: readonly string[];
}

/** The console path of an item: the run page, the ticket page or the project. */
export function notificationPath(slug: string, item: Pick<NotificationItem, "ticket" | "runId">): string {
  const seg = encodeURIComponent;
  const base = `/p/${seg(slug)}`;
  if (item.ticket === undefined) return base;
  const ticket = `${base}/t/${seg(item.ticket)}`;
  return item.runId === undefined ? ticket : `${ticket}/r/${seg(item.runId)}`;
}

/**
 * Queues a notification for the project's channels (REQ-PUB-12/AC1+AC2+AC4): the text is masked with the run's masker
 * and the credential patterns before it is stored, and the caller goes on at once. It never throws: a notification
 * that cannot be queued is logged and the command's result stays as it is.
 *
 * @param target - The project, its runs root, the masker, the clock and the log.
 * @param event - What happened.
 * @param item - The ticket, run, title and lines.
 * @returns the channels it was queued for
 */
export async function queueNotification(
  target: {
    readonly project: LoadedProject;
    readonly root: string;
    readonly mask: (text: string) => string;
    readonly now: () => Date;
    readonly warn?: (message: string, fields: Record<string, unknown>) => void;
  },
  event: NotificationEvent,
  item: NotificationItem,
): Promise<string[]> {
  const { config } = target.project;
  if (config.notifications.channels.length === 0) return [];
  const clean = (text: string, max: number): string =>
    maskCredentials(target.mask(text))
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ") // eslint-disable-line no-control-regex
      .slice(0, max);
  try {
    const slug = target.project.project?.slug ?? config.project;
    const path = notificationPath(slug, item);
    const base = (config.notifications.console_url ?? config.console_url)?.replace(/\/+$/, "");
    const at = target.now();
    return await enqueueNotification(
      target.root,
      {
        schema: 1,
        id: notificationId(at),
        event,
        at: at.toISOString(),
        project: clean(config.project, 100),
        ...(item.ticket === undefined ? {} : { ticket: clean(item.ticket, 40) }),
        ...(item.runId === undefined ? {} : { runId: clean(item.runId, 80) }),
        title: clean(item.title, 300) || event,
        lines: (item.lines ?? []).slice(0, 20).map((l) => clean(l, 300)),
        link: base === undefined ? path : `${base}${path}`,
      },
      config.notifications.channels,
    );
  } catch (error) {
    target.warn?.("notification not queued", {
      event,
      error: maskCredentials(target.mask(error instanceof Error ? error.message : String(error))).slice(
        0,
        300,
      ),
    });
    return [];
  }
}

/** A promise that rejects after `ms`, so delivery never waits without end. */
async function withTimeout<T>(work: Promise<T>, ms: number, reason: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new AdapterError("NOTIFICATION_TIMEOUT", reason));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Delivers the project's due notifications (REQ-PUB-12/AC4+AC5, ADR-0022) through the notify-webhook plugin, whose
 * fetch reaches only the channel's own URL, or for an e-mail channel through the notify-email plugin and the channel's
 * SMTP server. A channel URL or SMTP password is resolved from its `secret://` reference here and nowhere else; a
 * failure is logged and retried later, never thrown.
 *
 * @param project - The project.
 * @param root - Its runs root.
 * @param deps - The secret resolver, the plugin loader, the process's fetch, the clock, the log and the time budget.
 */
export async function deliverProjectNotifications(
  project: LoadedProject,
  root: string,
  deps: {
    readonly resolveSecret: (reference: string) => Promise<string>;
    readonly plugins: PluginLoader;
    readonly fetch: typeof globalThis.fetch;
    readonly now: () => Date;
    readonly log: (level: "info" | "warn", message: string, fields: Record<string, unknown>) => void;
    readonly budgetMs?: number;
  },
): Promise<DeliveryReport> {
  const channels = project.config.notifications.channels;
  // One resolution per channel and pass, under a time limit: a slow secret manager never holds the command.
  const made = new Map<string, Promise<Notifier | undefined>>();
  const notifierFor = (name: string): Promise<Notifier | undefined> => {
    let found = made.get(name);
    if (found === undefined) {
      found = withTimeout(makeNotifier(name), 5000, "the channel's URL or plugin did not load in time");
      made.set(name, found);
    }
    return found;
  };
  const makeNotifier = async (name: string): Promise<Notifier | undefined> => {
    const channel = channels.find((c) => c.name === name);
    if (channel === undefined) return undefined;
    let notifier: Notifier;
    let scrub: (text: string) => string;
    if (channel.type === "email") {
      // The SMTP password is the channel's credential, resolved here and only for the plugin.
      const password =
        channel.password === undefined ? undefined : await deps.resolveSecret(channel.password);
      // The password plain and as an SMTP login encodes it, should a server's reply repeat the login line.
      const secretForms =
        password === undefined || password === ""
          ? []
          : [
              password,
              Buffer.from(password).toString("base64"),
              Buffer.from(`\0${channel.username ?? ""}\0${password}`).toString("base64"),
            ];
      scrub = (text) => secretForms.reduce((t, f) => t.split(f).join("[password]"), text);
      const plugin = await deps.plugins.load<typeof NotifyEmailPlugin>("notify-email");
      notifier = plugin.createEmailNotifier({
        host: channel.host,
        port: channel.port,
        security: channel.security,
        ...(channel.username === undefined || password === undefined
          ? {}
          : { username: channel.username, password }),
        from: channel.from,
        to: channel.to,
      });
    } else {
      const url = await deps.resolveSecret(channel.url);
      const forms = [url, ...(URL.canParse(url) ? [new URL(url).href] : [])];
      scrub = (text) => forms.reduce((t, f) => t.split(f).join("[channel URL]"), text);
      const plugin = await deps.plugins.load<typeof NotifyWebhookPlugin>("notify-webhook");
      notifier = plugin.createWebhookNotifier(
        { type: channel.type, url },
        { fetch: pluginFetch(deps.plugins, deps.fetch, "notify-webhook", [url]) },
      );
    }
    // The URL or password is the channel's credential: no error that reaches the log or the outbox names it
    // (invariant 8).
    return {
      id: notifier.id,
      async send(message, signal) {
        try {
          await notifier.send(message, signal);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          throw new AdapterError("NOTIFICATION_NOT_DELIVERED", scrub(text).slice(0, 500), {
            channel: name,
          });
        }
      },
    };
  };
  try {
    return await deliverNotifications(root, {
      notifierFor,
      now: deps.now,
      log: deps.log,
      perMessageMs: 5000,
      budgetMs: deps.budgetMs ?? 8000,
    });
  } catch (error) {
    deps.log("warn", "notifications not delivered", {
      error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
    });
    return { sent: 0, retried: 0, failed: 0 };
  }
}

/**
 * Queues a notification about a run session's ticket and run (REQ-PUB-12/AC1): masked with the session's masker,
 * logged on failure, never thrown.
 *
 * @param session - The run session.
 * @param event - What happened.
 * @param item - The title and lines; the ticket and run default to the session's.
 */
export async function notifySession(
  session: {
    readonly project: LoadedProject;
    readonly ws: { readonly root: string; readonly ticket: string; readonly runId: string };
    readonly masker: { maskText(text: string): string };
    readonly logger: { warn(fields: Record<string, unknown>, message: string): void };
    readonly now?: () => Date;
  },
  event: NotificationEvent,
  item: Omit<NotificationItem, "ticket" | "runId"> & { readonly ticket?: string; readonly runId?: string },
): Promise<string[]> {
  return queueNotification(
    {
      project: session.project,
      root: session.ws.root,
      mask: (text) => session.masker.maskText(text),
      now: session.now ?? (() => new Date()),
      warn: (message, fields) => {
        session.logger.warn(fields, message);
      },
    },
    event,
    { ticket: session.ws.ticket, runId: session.ws.runId, ...item },
  );
}

const STATUS_ORDER = ["PASSED", "FAILED", "FLAKY", "BLOCKED", "NEEDS_REVIEW", "NOT_RUN"] as const;

/**
 * The lines of a run-ended message (REQ-PUB-12/AC3): counts computed from the statuses of the verdict, never from an
 * agent's text, and whether the publish gates passed.
 *
 * @param statuses - The computed status of each case.
 * @param gatesOk - Whether every publish gate passed.
 */
export function runEndedLines(statuses: readonly string[], gatesOk: boolean): string[] {
  const counts = new Map<string, number>();
  for (const s of statuses) counts.set(s, (counts.get(s) ?? 0) + 1);
  const known: readonly string[] = STATUS_ORDER;
  const order = [...STATUS_ORDER, ...[...counts.keys()].filter((s) => !known.includes(s)).sort()];
  const parts = order.filter((s) => (counts.get(s) ?? 0) > 0).map((s) => `${String(counts.get(s))} ${s}`);
  return [
    `${String(statuses.length)} case(s): ${parts.length > 0 ? parts.join(", ") : "none"}`,
    gatesOk ? "Publish gates passed." : "Publish gates failed: the results must not be published.",
  ];
}

/**
 * Queues a notification about a run session and delivers what is due at once, within a few seconds (REQ-PUB-12/AC1+AC4).
 * A channel that fails is retried later from the outbox, by the next command or the console; nothing here throws.
 *
 * @param session - The run session.
 * @param ports - The process's fetch and clock.
 * @param event - What happened.
 * @param item - The title and lines.
 */
export async function notifyNow(
  session: RunSession,
  ports: { readonly fetch: typeof globalThis.fetch; readonly now: () => Date },
  event: NotificationEvent,
  item: NotificationItem,
): Promise<void> {
  if (session.project.config.notifications.channels.length === 0) return;
  await notifySession({ ...session, now: ports.now }, event, item);
  await deliverProjectNotifications(session.project, session.ws.root, {
    resolveSecret: session.resolveSecret,
    plugins: sessionPlugins(session),
    fetch: ports.fetch,
    now: ports.now,
    log: (level, message, fields) => {
      session.logger[level](fields, message);
    },
  });
}
