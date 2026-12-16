import type { Notification, Notifier } from "@qajitsu/core";

/** One channel: its type and its URL, resolved from the channel's `secret://` reference at delivery only. */
export interface WebhookNotifierConfig {
  readonly type: "slack" | "teams" | "webhook";
  readonly url: string;
}

/** Text for chat markup: `&`, `<` and `>` never start markup or a link. */
const plain = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Text for Teams, which renders Markdown: no character can start a link, emphasis or code either. */
const teamsPlain = (text: string): string => plain(text).replace(/[[\]()*_`~#!|\\]/g, (c) => `\\${c}`);

const absolute = (link: string): boolean => /^https?:\/\//.test(link);

/** The body a channel takes for a message (REQ-PUB-12/AC2): the core's title and lines, and the link to the item. */
export function webhookBody(type: WebhookNotifierConfig["type"], message: Notification): unknown {
  if (type === "webhook") return message;
  if (type === "slack") {
    const link = absolute(message.link)
      ? `<${message.link}|Open in QAJitsu>`
      : `QAJitsu console: ${plain(message.link)}`;
    return { text: [`*${plain(message.title)}*`, ...message.lines.map(plain), link].join("\n") };
  }
  return {
    "@type": "MessageCard",
    "@context": "https://schema.org/extensions",
    summary: teamsPlain(message.title),
    title: teamsPlain(message.title),
    text: [
      ...message.lines.map(teamsPlain),
      absolute(message.link) ? "" : `QAJitsu console: ${teamsPlain(message.link)}`,
    ]
      .filter((l) => l !== "")
      .join("<br>"),
    ...(absolute(message.link)
      ? {
          potentialAction: [
            { "@type": "OpenUri", name: "Open in QAJitsu", targets: [{ os: "default", uri: message.link }] },
          ],
        }
      : {}),
  };
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * A notifier for Slack incoming webhooks, Microsoft Teams webhooks or any webhook taking the message as JSON
 * (REQ-PUB-12/AC1+AC5, ADR-0022). It posts to the configured URL only (https, or http to this machine), follows no
 * redirect and sends no file; a channel that does not answer 2xx throws, and the outbox retries.
 *
 * @param config - The channel's type and URL.
 * @param deps - The fetch the plugin may use (held to the configured host by the guard).
 * @example
 * const notifier = createWebhookNotifier({ type: "slack", url }, { fetch });
 * await notifier.send(message);
 */
export function createWebhookNotifier(
  config: WebhookNotifierConfig,
  deps: { readonly fetch: typeof globalThis.fetch },
): Notifier {
  let url: URL;
  try {
    url = new URL(config.url);
  } catch {
    throw new Error("The channel's URL is not a URL.");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname)))
    throw new Error("A channel's URL is https (http only to this machine).");
  return {
    id: config.type,
    async send(message, signal) {
      const res = await deps.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(webhookBody(config.type, message)),
        redirect: "manual",
        ...(signal ? { signal } : {}),
      });
      // The answer's body is never read into a log: a webhook can echo what it was sent.
      await res.body?.cancel().catch(() => undefined);
      if (res.status < 200 || res.status >= 300)
        throw new Error(`the channel answered HTTP ${String(res.status)}`);
    },
  };
}
