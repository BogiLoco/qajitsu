import { AdapterError, ConfigError, type Notification, type Notifier } from "@qajitsu/core";
import { createTransport } from "nodemailer";

/**
 * One e-mail channel (REQ-PUB-12/AC1+AC5): the SMTP server, how the connection is protected, the login (its password
 * resolved from the channel's `secret://` reference at delivery only), the sender and the recipients.
 */
export interface EmailNotifierConfig {
  /** The SMTP server's host name or address. */
  readonly host: string;
  readonly port: number;
  /**
   * `starttls`: plain connection upgraded to TLS before anything is sent (required, never optional); `tls`: TLS from the
   * first byte (port 465); `none`: no encryption, only to this machine (a local relay or a test server).
   */
  readonly security: "starttls" | "tls" | "none";
  readonly username?: string | undefined;
  readonly password?: string | undefined;
  readonly from: string;
  readonly to: readonly string[];
}

/** What sends one message; the plugin's own SMTP transport by default, a stand-in in tests. */
export interface EmailTransport {
  sendMail(mail: {
    from: string;
    to: string[];
    subject: string;
    text: string;
    headers: Record<string, string>;
    /** Ends the SMTP conversation and closes its connection when aborted. */
    signal?: AbortSignal;
  }): Promise<unknown>;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
/** An address as the configuration may give it: one mailbox, no display name, no line breaks. */
const ADDRESS = /^[^\s@<>,;"]{1,64}@[A-Za-z0-9.-]{1,253}$/;

/** One line of a header or of the body: no line break can start a new header or fake a body part. */
const oneLine = (text: string): string =>
  text
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    // eslint-disable-next-line no-control-regex -- control characters are what this removes
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .trim();

/**
 * The e-mail a channel sends for a message (REQ-PUB-12/AC2): the core's title as the subject, its lines and the link
 * to the item as plain text. No HTML, no attachment, nothing but what the core wrote.
 */
export function emailBody(message: Notification): { subject: string; text: string } {
  const link = /^https?:\/\//.test(message.link)
    ? `Open in QAJitsu: ${oneLine(message.link)}`
    : `QAJitsu console: ${oneLine(message.link)}`;
  return {
    subject: oneLine(message.title).slice(0, 300) || "QAJitsu",
    text: `${[...message.lines.map(oneLine), "", link].join("\r\n")}\r\n`,
  };
}

/**
 * A notifier that sends core-written messages by e-mail over SMTP (REQ-PUB-12/AC1+AC5, ADR-0022). It talks to the
 * configured server only, never without encryption to another machine, checks the server's certificate, sends plain
 * text with no attachment, and throws when the server does not take the message (the outbox retries).
 *
 * @param config - The server, protection, login, sender and recipients.
 * @param deps - A transport to use instead of SMTP (tests).
 * @throws {Error} when the configuration is unsafe or invalid: unencrypted to another machine, bad addresses.
 * @example
 * const notifier = createEmailNotifier({ host: "smtp.example.com", port: 587, security: "starttls",
 *   username: "qa-bot", password, from: "qa-bot@example.com", to: ["qa-team@example.com"] });
 * await notifier.send(message);
 */
export function createEmailNotifier(
  config: EmailNotifierConfig,
  deps: { readonly transport?: EmailTransport } = {},
): Notifier {
  const host = config.host.trim().toLowerCase();
  const invalid = (message: string): ConfigError => new ConfigError("EMAIL_CHANNEL_INVALID", message);
  if (!/^[a-z0-9.:[\]-]{1,253}$/.test(host)) throw invalid("The SMTP host is not a host name.");
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    throw invalid("The SMTP port is not a port.");
  if (config.security === "none" && !LOOPBACK.has(host))
    throw invalid("Mail is sent without encryption only to this machine; use starttls or tls.");
  if (!ADDRESS.test(config.from)) throw invalid("The sender is not one e-mail address.");
  if (config.to.length === 0 || config.to.length > 50 || !config.to.every((a) => ADDRESS.test(a)))
    throw invalid("The recipients are 1 to 50 e-mail addresses.");
  if ((config.username === undefined) !== (config.password === undefined))
    throw invalid("An SMTP login needs both a user name and a password.");
  const transport: EmailTransport =
    deps.transport ??
    createTransport({
      host,
      port: config.port,
      secure: config.security === "tls",
      requireTLS: config.security === "starttls",
      ignoreTLS: config.security === "none",
      ...(config.username !== undefined && config.password !== undefined
        ? { auth: { user: config.username, pass: config.password } }
        : {}),
      tls: { rejectUnauthorized: true, minVersion: "TLSv1.2", servername: host.replace(/^\[|\]$/g, "") },
      // Each stage fits in the outbox's few seconds per message; a slow server is retried later.
      connectionTimeout: 4000,
      greetingTimeout: 4000,
      socketTimeout: 5000,
      // Nothing about the server or the conversation is written anywhere (it could carry the login).
      logger: false,
      debug: false,
    });
  return {
    id: "email",
    async send(message, signal) {
      signal?.throwIfAborted();
      const { subject, text } = emailBody(message);
      try {
        await transport.sendMail({
          from: config.from,
          to: [...config.to],
          subject,
          text,
          headers: { "Auto-Submitted": "auto-generated", "X-QAJitsu-Event": message.event },
          // The abort closes the connection, so a stopped delivery cannot still be accepted and then sent again.
          ...(signal === undefined ? {} : { signal }),
        });
      } catch (error) {
        throw deliveryError(error, signal);
      }
    },
  };
}

/**
 * What a failed delivery says: the stage and the server's reply code, never the server's text after a login (a server
 * can echo the login line, which carries the password).
 */
function deliveryError(error: unknown, signal: AbortSignal | undefined): AdapterError {
  if (signal?.aborted === true) return new AdapterError("EMAIL_STOPPED", "The delivery was stopped.");
  const fields = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const code = typeof fields["code"] === "string" ? fields["code"] : "ESEND";
  const reply = typeof fields["responseCode"] === "number" ? ` (SMTP ${String(fields["responseCode"])})` : "";
  if (code === "EAUTH")
    return new AdapterError("EMAIL_LOGIN_REFUSED", `The SMTP server refused the login${reply}.`);
  const text = error instanceof Error ? error.message : String(error);
  return new AdapterError(
    "EMAIL_NOT_SENT",
    `The e-mail was not sent: ${code}${reply}: ${text.slice(0, 200)}`,
  );
}
