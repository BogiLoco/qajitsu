import type { Notification } from "@qajitsu/core";
import { describe, expect, it } from "vitest";
import { createWebhookNotifier, webhookBody } from "./webhook.js";

const message = (link = "/p/demo/t/DEMO-1/r/20261216-1000-abcd"): Notification => ({
  schema: 1,
  id: "20261216T100000-abcdef",
  event: "run-ended",
  at: "2026-12-16T10:00:00.000Z",
  project: "demo",
  ticket: "DEMO-1",
  runId: "20261216-1000-abcd",
  title: "DEMO-1: run 20261216-1000-abcd ended <!channel>",
  lines: ["3 PASSED, 1 FAILED", "<https://evil.example|click>"],
  link,
});

describe("webhook notifier (REQ-PUB-12/AC1+AC2+AC5)", () => {
  it("REQ-PUB-12/AC2: Slack gets the core's title and lines as text, markup escaped, and the link to the item", () => {
    const body = webhookBody("slack", message("http://127.0.0.1:4173/p/demo/t/DEMO-1")) as { text: string };
    expect(body.text).toContain("*DEMO-1: run 20261216-1000-abcd ended &lt;!channel&gt;*");
    expect(body.text).toContain("&lt;https://evil.example|click&gt;");
    expect(body.text).toContain("<http://127.0.0.1:4173/p/demo/t/DEMO-1|Open in QAJitsu>");
    const path = webhookBody("slack", message()) as { text: string };
    expect(path.text).toContain("QAJitsu console: /p/demo/t/DEMO-1/r/20261216-1000-abcd");
  });

  it("REQ-PUB-12/AC2: Teams gets a card with an Open action; a webhook gets the message as JSON", () => {
    const card = webhookBody("teams", message("https://qa.example.test/p/demo")) as Record<string, unknown>;
    expect(card["title"]).toBe("DEMO-1: run 20261216-1000-abcd ended &lt;\\!channel&gt;");
    expect(JSON.stringify(card["potentialAction"])).toContain("https://qa.example.test/p/demo");
    expect(webhookBody("webhook", message())).toEqual(message());
  });

  it("REQ-PUB-12/AC3: Teams renders Markdown, so no line or title can become a link or emphasis", () => {
    const card = webhookBody("teams", {
      ...message(),
      title: "[Reset your SSO](https://evil.example) *now*",
      lines: ["[x](https://evil.example)", "`code` _em_"],
    }) as { title: string; text: string };
    for (const text of [card.title, card.text]) {
      expect(text).not.toMatch(/(^|[^\\])\[[^\]]*[^\\]\]\(/);
      expect(text).not.toMatch(/(^|[^\\])[*_`]/);
    }
    expect(card.title).toBe("\\[Reset your SSO\\]\\(https://evil.example\\) \\*now\\*");
  });

  it("REQ-PUB-12/AC4+AC5: posts to the configured URL without following redirects; anything but 2xx throws for a retry", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let status = 200;
    const fetch: typeof globalThis.fetch = (input, init) => {
      calls.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} });
      return Promise.resolve(new Response("echo of the body", { status }));
    };
    const notifier = createWebhookNotifier(
      { type: "slack", url: "https://hooks.slack.example/services/T/B/x" },
      { fetch },
    );
    await notifier.send(message());
    expect(calls[0]?.url).toBe("https://hooks.slack.example/services/T/B/x");
    expect(calls[0]?.init.redirect).toBe("manual");
    expect(calls[0]?.init.method).toBe("POST");
    status = 302;
    await expect(notifier.send(message())).rejects.toThrow("HTTP 302");
    status = 500;
    await expect(notifier.send(message())).rejects.toThrow(/^the channel answered HTTP 500$/);
  });

  it("REQ-PUB-12/AC5: a channel URL is https, or http to this machine only", () => {
    const fetch = () => Promise.resolve(new Response(null));
    expect(() =>
      createWebhookNotifier({ type: "webhook", url: "http://hooks.example.test/x" }, { fetch }),
    ).toThrow(/https/);
    expect(() => createWebhookNotifier({ type: "webhook", url: "not a url" }, { fetch })).toThrow(
      /not a URL/,
    );
    expect(createWebhookNotifier({ type: "webhook", url: "http://127.0.0.1:9/x" }, { fetch }).id).toBe(
      "webhook",
    );
  });
});
