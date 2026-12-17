import type { Notification } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeSmtp, type FakeSmtp } from "../../../../tests/support/fake-smtp.js";
import { createEmailNotifier, emailBody } from "./email.js";

const message = (over: Partial<Notification> = {}): Notification => ({
  schema: 1,
  id: "20261217T090000-abc123",
  event: "plan-approval",
  at: "2026-12-17T09:00:00.000Z",
  project: "demo",
  ticket: "DEMO-1",
  runId: "20261217-0900-aaaa",
  title: "DEMO-1: plan v2 waits for approval",
  lines: ["3 cases, 1 needs a manual step"],
  link: "https://qa.example.test/p/demo/t/DEMO-1",
  ...over,
});

const servers: FakeSmtp[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});
const smtpServer = async (options: Parameters<typeof startFakeSmtp>[0] = {}) => {
  const server = await startFakeSmtp(options);
  servers.push(server);
  return server;
};

describe("e-mail notifier (REQ-PUB-12)", () => {
  it("REQ-PUB-12/AC1+AC2: sends the core's title as the subject and its lines and link as plain text to the recipients", async () => {
    const smtp = await smtpServer();
    const notifier = createEmailNotifier({
      host: "127.0.0.1",
      port: smtp.port,
      security: "none",
      username: "qa-bot",
      password: "fictional-smtp-pass-7731",
      from: "qa-bot@example.test",
      to: ["qa-team@example.test", "lead@example.test"],
    });
    await notifier.send(message());
    expect(smtp.received.commands).toContain("MAIL FROM:<qa-bot@example.test>");
    expect(smtp.received.commands).toContain("RCPT TO:<qa-team@example.test>");
    expect(smtp.received.commands).toContain("RCPT TO:<lead@example.test>");
    expect(smtp.received.data).toContain("Subject: DEMO-1: plan v2 waits for approval");
    expect(smtp.received.data).toContain("3 cases, 1 needs a manual step");
    expect(smtp.received.data).toContain("Open in QAJitsu: https://qa.example.test/p/demo/t/DEMO-1");
    expect(smtp.received.data).toContain("Auto-Submitted: auto-generated");
    expect(smtp.received.data).toMatch(/Content-Type: text\/plain/i);
    expect(smtp.received.data).not.toMatch(/text\/html|Content-Disposition: attachment/i);
  });

  it("REQ-PUB-12/AC4: a server that refuses the message throws (the outbox retries), and the error never carries the password", async () => {
    const smtp = await smtpServer({ refuseAuth: true });
    const notifier = createEmailNotifier({
      host: "127.0.0.1",
      port: smtp.port,
      security: "none",
      username: "qa-bot",
      password: "fictional-smtp-pass-7731",
      from: "qa-bot@example.test",
      to: ["qa-team@example.test"],
    });
    const error = await notifier.send(message()).then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(error).toBeInstanceOf(Error);
    expect(String(error?.message)).not.toContain("fictional-smtp-pass-7731");
    expect(smtp.received.data).toBe("");
  });

  it("REQ-PUB-12/AC3: no line break in a title, line or link can add a header or a body part", () => {
    const body = emailBody(
      message({
        title: "DEMO-1\r\nBcc: someone@example.test",
        lines: ["ok\r\n\r\n--boundary\r\nContent-Type: text/html", "two lines"],
        link: "/p/demo\r\nX-Evil: 1",
      }),
    );
    expect(body.subject).toBe("DEMO-1 Bcc: someone@example.test");
    expect(body.text).not.toMatch(/\r\nBcc:|\r\n--boundary|\r\nX-Evil/);
    expect(body.text).toContain("ok --boundary Content-Type: text/html");
    expect(body.text).toContain("two lines");
    expect(body.text).toContain("QAJitsu console: /p/demo X-Evil: 1");
  });

  it("REQ-PUB-12/AC5: an unsafe or invalid channel is refused before anything is sent", () => {
    const base = {
      host: "smtp.example.test",
      port: 587,
      security: "starttls" as const,
      from: "qa-bot@example.test",
      to: ["qa-team@example.test"],
    };
    expect(() => createEmailNotifier(base)).not.toThrow();
    // No encryption to another machine.
    expect(() => createEmailNotifier({ ...base, security: "none" })).toThrow(/only to this machine/);
    // Addresses are single mailboxes: no list or header in them.
    expect(() => createEmailNotifier({ ...base, from: "a@example.test\r\nBcc: x@example.test" })).toThrow();
    expect(() => createEmailNotifier({ ...base, to: ["a@example.test, b@example.test"] })).toThrow();
    expect(() => createEmailNotifier({ ...base, to: [] })).toThrow();
    expect(() => createEmailNotifier({ ...base, host: "smtp.example.test\r\nX: y" })).toThrow();
    expect(() => createEmailNotifier({ ...base, port: 0 })).toThrow();
    expect(() => createEmailNotifier({ ...base, username: "qa-bot" })).toThrow(/both/);
  });

  it("REQ-PUB-12/AC3+AC4: a login refused by a server that repeats the login line never puts the password, plain or encoded, in the error", async () => {
    const smtp = await smtpServer({ refuseAuth: true, echoAuth: true });
    const notifier = createEmailNotifier({
      host: "127.0.0.1",
      port: smtp.port,
      security: "none",
      username: "qa-bot",
      password: "fictional-smtp-pass-7731",
      from: "qa-bot@example.test",
      to: ["qa-team@example.test"],
    });
    const error = await notifier.send(message()).then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    const plain = Buffer.from("\0qa-bot\0fictional-smtp-pass-7731").toString("base64");
    expect(smtp.received.commands.some((c) => c.includes(plain))).toBe(true);
    expect(error?.message).toMatch(/refused the login \(SMTP 535\)/);
    expect(error?.message).not.toContain(plain);
    expect(error?.message).not.toContain("fictional-smtp-pass-7731");
  });

  it("REQ-PUB-12/AC4: a stopped delivery closes the connection, so the server cannot take the message afterwards", async () => {
    const smtp = await smtpServer({ stallData: true });
    const notifier = createEmailNotifier({
      host: "127.0.0.1",
      port: smtp.port,
      security: "none",
      from: "qa-bot@example.test",
      to: ["qa-team@example.test"],
    });
    const controller = new AbortController();
    const sending = notifier.send(message(), controller.signal);
    // Wait until the message body is on its way, then stop.
    for (let i = 0; i < 200 && !smtp.received.commands.includes("DATA"); i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(smtp.received.commands).toContain("DATA");
    controller.abort();
    await expect(sending).rejects.toThrow(/stopped/);
    await smtp.disconnected;
    expect(smtp.received.data).toBe("");
  });

  it("REQ-PUB-12/AC4: the abort signal reaches the transport", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const notifier = createEmailNotifier(
      {
        host: "smtp.example.test",
        port: 587,
        security: "starttls",
        from: "qa-bot@example.test",
        to: ["qa-team@example.test"],
      },
      {
        transport: {
          sendMail: (mail) => {
            signals.push(mail.signal);
            return Promise.resolve();
          },
        },
      },
    );
    const controller = new AbortController();
    await notifier.send(message(), controller.signal);
    expect(signals).toEqual([controller.signal]);
    controller.abort();
    await expect(notifier.send(message(), controller.signal)).rejects.toThrow();
  });
});
