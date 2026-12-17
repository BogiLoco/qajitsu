import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProjectConfig } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeSmtp } from "../../../../tests/support/fake-smtp.js";
import { apiService, createBuildProject, PASSWORD } from "../../../../tests/support/cli-build.js";
import type { LoadedProject } from "../project.js";
import { createPluginLoader } from "../plugins/load.js";
import { readCatalogue } from "../plugins/catalogue.js";
import { deliverProjectNotifications, notificationPath, queueNotification, runEndedLines } from "./notify.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

/** A fictional Slack incoming webhook: its path is the credential. */
const HOOK = "https://hooks.slack.com/services/T0000/B0000/fictional-hook-token";

const NOTIFY = [
  "notifications:",
  "  console_url: http://127.0.0.1:4173/",
  "  channels:",
  "    - { name: qa-team, type: slack, url: secret://env/SLACK_HOOK }",
].join("\n");

/** Fetch that answers the webhook host itself and passes everything else on. */
const hookFetch = (status = 200) => {
  const posted: { url: string; body: string }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.startsWith("https://hooks.slack.com/")) {
      posted.push({ url, body: typeof init?.body === "string" ? init.body : "" });
      return new Response("ok", { status });
    }
    return globalThis.fetch(input, init);
  };
  return { fetch, posted };
};

const projectWith = (yaml: Record<string, unknown>, slug?: string): LoadedProject => ({
  config: parseProjectConfig(
    {
      project: "demo",
      jira: { type: "file", tickets_dir: "t", project_key: "DEMO" },
      ...yaml,
    },
    "qa.project.yaml",
  ),
  qaDir: "/x/.qa",
  projectDir: "/x",
  ...(slug === undefined ? {} : { project: { slug } as unknown as NonNullable<LoadedProject["project"]> }),
});

const tempRoot = async () => {
  const root = await mkdtemp(join(tmpdir(), "qj-notify-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
};

const outbox = async (root: string, box = "outbox") =>
  Promise.all(
    (await readdir(join(root, "notifications", box)).catch(() => [] as string[])).map(
      async (f) =>
        JSON.parse(await readFile(join(root, "notifications", box, f), "utf8")) as Record<string, unknown>,
    ),
  );

describe("notifications from the CLI (REQ-PUB-12)", () => {
  it("REQ-PUB-12/AC2: the link points at the item in the console, with the console address when it is configured", () => {
    expect(notificationPath("shop", { ticket: "DEMO-1", runId: "20261216-a" })).toBe(
      "/p/shop/t/DEMO-1/r/20261216-a",
    );
    expect(notificationPath("my shop", { ticket: "DEMO-1" })).toBe("/p/my%20shop/t/DEMO-1");
    expect(notificationPath("shop", {})).toBe("/p/shop");
  });

  it("REQ-PUB-12/AC2: run-ended counts come from the computed statuses and say whether the gates passed", () => {
    expect(runEndedLines(["PASSED", "FAILED", "PASSED", "BLOCKED"], true)).toEqual([
      "4 case(s): 2 PASSED, 1 FAILED, 1 BLOCKED",
      "Publish gates passed.",
    ]);
    expect(runEndedLines([], false)).toEqual([
      "0 case(s): none",
      "Publish gates failed: the results must not be published.",
    ]);
  });

  it("REQ-PUB-12/AC3: every value is masked, credentials included, and control characters are dropped", async () => {
    const root = await tempRoot();
    const project = projectWith(
      {
        notifications: {
          console_url: "https://qa.example.test",
          channels: [{ name: "qa", type: "webhook", url: "secret://env/HOOK" }],
        },
      },
      "shop",
    );
    const queued = await queueNotification(
      {
        project,
        root,
        mask: (t) => t.split("s3cr3t-value").join("****"),
        now: () => new Date("2026-12-16T10:00:00Z"),
      },
      "manual-step",
      {
        ticket: "DEMO-1",
        runId: "20261216-a",
        title: "DEMO-1: step with s3cr3t-value‮ waits",
        lines: ["login password=hunter22 failed", "token: s3cr3t-value"],
      },
    );
    expect(queued).toEqual(["qa"]);
    const [entry] = await outbox(root);
    const text = JSON.stringify(entry);
    expect(text).not.toContain("s3cr3t-value");
    expect(text).not.toContain("hunter22");
    expect(text).not.toContain("‮");
    expect((entry?.["message"] as { link: string }).link).toBe(
      "https://qa.example.test/p/shop/t/DEMO-1/r/20261216-a",
    );
  });

  it("REQ-PUB-12/AC1: a project without channels queues nothing; a channel only gets the events it asked for", async () => {
    const root = await tempRoot();
    const target = { root, mask: (t: string) => t, now: () => new Date("2026-12-16T10:00:00Z") };
    expect(
      await queueNotification({ ...target, project: projectWith({}) }, "run-ended", { title: "x" }),
    ).toEqual([]);
    const project = projectWith({
      notifications: {
        channels: [{ name: "qa", type: "slack", url: "secret://env/HOOK", on: ["plan-approval"] }],
      },
    });
    expect(await queueNotification({ ...target, project }, "run-ended", { title: "x" })).toEqual([]);
    expect(await queueNotification({ ...target, project }, "plan-approval", { title: "x" })).toEqual(["qa"]);
  });

  it("REQ-PUB-12/AC4+AC5: delivery goes through the notify-webhook plugin; a failure is retried and never names the channel URL", async () => {
    const root = await tempRoot();
    const project = projectWith({
      notifications: { channels: [{ name: "qa", type: "slack", url: "secret://env/SLACK_HOOK" }] },
    });
    const now = () => new Date("2026-12-16T10:00:00Z");
    await queueNotification({ project, root, mask: (t) => t, now }, "run-ended", {
      ticket: "DEMO-1",
      title: "DEMO-1: run ended",
    });
    const plugins = createPluginLoader({ root: "", catalogue: readCatalogue() });
    const logs: string[] = [];
    const failing: typeof globalThis.fetch = () => Promise.reject(new Error(`connect ECONNREFUSED ${HOOK}`));
    const first = await deliverProjectNotifications(project, root, {
      resolveSecret: () => Promise.resolve(HOOK),
      plugins,
      fetch: failing,
      now,
      log: (_l, m, f) => logs.push(`${m} ${JSON.stringify(f)}`),
    });
    expect(first).toEqual({ sent: 0, retried: 1, failed: 0 });
    const [waiting] = await outbox(root);
    expect(JSON.stringify(waiting)).not.toContain("fictional-hook-token");
    expect(logs.join("\n")).not.toContain("fictional-hook-token");
    expect(waiting?.["lastError"]).toContain("[channel URL]");

    const ok = hookFetch();
    const later = () => new Date("2026-12-16T10:05:00Z");
    const second = await deliverProjectNotifications(project, root, {
      resolveSecret: () => Promise.resolve(HOOK),
      plugins,
      fetch: ok.fetch,
      now: later,
      log: () => undefined,
    });
    expect(second).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(ok.posted).toHaveLength(1);
    expect(ok.posted[0]?.body).toContain("*DEMO-1: run ended*");
  });

  it("REQ-PUB-12/AC1+AC4: an e-mail channel delivers through the notify-email plugin; a refused login is retried and never names the password", async () => {
    const SMTP_PASSWORD = "fictional-smtp-pass-5521";
    const mailProject = (port: number) =>
      projectWith({
        notifications: {
          console_url: "https://qa.example.test",
          channels: [
            {
              name: "mail",
              type: "email",
              host: "127.0.0.1",
              port,
              security: "none",
              username: "qa-bot",
              password: "secret://env/SMTP_PASSWORD",
              from: "qa-bot@example.test",
              to: ["qa-team@example.test"],
            },
          ],
        },
      });
    const plugins = createPluginLoader({ root: "", catalogue: readCatalogue() });
    const resolved: string[] = [];
    const resolveSecret = (ref: string) => {
      resolved.push(ref);
      return Promise.resolve(SMTP_PASSWORD);
    };
    const noFetch: typeof globalThis.fetch = () => Promise.reject(new Error("no HTTP for e-mail"));

    const refusing = await startFakeSmtp({ refuseAuth: true });
    cleanups.push(() => refusing.close());
    const root = await tempRoot();
    const now = () => new Date("2026-12-17T10:00:00Z");
    const project = mailProject(refusing.port);
    await queueNotification({ project, root, mask: (t) => t, now }, "run-ended", {
      ticket: "DEMO-1",
      title: "DEMO-1: run ended",
      lines: ["2 case(s): 2 PASSED"],
    });
    const logs: string[] = [];
    const first = await deliverProjectNotifications(project, root, {
      resolveSecret,
      plugins,
      fetch: noFetch,
      now,
      log: (_l, m, f) => logs.push(`${m} ${JSON.stringify(f)}`),
    });
    expect(first).toEqual({ sent: 0, retried: 1, failed: 0 });
    expect(resolved).toEqual(["secret://env/SMTP_PASSWORD"]);
    const [waiting] = await outbox(root);
    expect(JSON.stringify(waiting)).not.toContain(SMTP_PASSWORD);
    expect(logs.join("\n")).not.toContain(SMTP_PASSWORD);

    const smtp = await startFakeSmtp();
    cleanups.push(() => smtp.close());
    const second = await deliverProjectNotifications(mailProject(smtp.port), root, {
      resolveSecret,
      plugins,
      fetch: noFetch,
      now: () => new Date("2026-12-17T10:05:00Z"),
      log: () => undefined,
    });
    expect(second).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(smtp.received.commands).toContain("RCPT TO:<qa-team@example.test>");
    expect(smtp.received.data).toContain("Subject: DEMO-1: run ended");
    expect(smtp.received.data).toContain("2 case(s): 2 PASSED");
    expect(smtp.received.data).toContain("Open in QAJitsu: https://qa.example.test/p/demo/t/DEMO-1");
  });

  it("REQ-PUB-12/AC1+AC2+AC3+AC4: a plan that waits and a run that ends reach the channel with computed counts; a dead channel changes nothing", async () => {
    const hook = hookFetch();
    const p = await createBuildProject(`${apiService()}\n${NOTIFY}`, {
      ports: { env: { DEMO_USER_PASSWORD: PASSWORD, SLACK_HOOK: HOOK }, fetch: hook.fetch },
    });
    cleanups.push(p.cleanup);
    await p.prepare();
    const texts = () => hook.posted.map((x) => (JSON.parse(x.body) as { text: string }).text);
    expect(texts().some((t) => t.includes("DEMO-1: plan v1 waits for approval"))).toBe(true);
    expect(texts().join("\n")).toContain("<http://127.0.0.1:4173/p/");

    const r = await p.run(["run", "DEMO-1", "--build"]);
    expect(r.exitCode).toBe(0);
    const ended = texts().find((t) => t.includes("ended"));
    expect(ended).toContain("2 case(s): 2 PASSED");
    expect(ended).toContain("Publish gates passed.");
    expect(hook.posted.every((x) => x.url === HOOK)).toBe(true);
    expect(texts().join("\n")).not.toContain(PASSWORD);

    // The same run again with the channel down: same exit code, the message waits in the outbox.
    const down = hookFetch(500);
    const q = await createBuildProject(`${apiService()}\n${NOTIFY}`, {
      ports: { env: { DEMO_USER_PASSWORD: PASSWORD, SLACK_HOOK: HOOK }, fetch: down.fetch },
    });
    cleanups.push(q.cleanup);
    await q.prepare();
    const again = await q.run(["run", "DEMO-1", "--build"]);
    expect(again.exitCode).toBe(0);
    const waiting = await outbox(join(q.home, "runs"));
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((w) => String(w["lastError"]).includes("HTTP 500"))).toBe(true);
  }, 240_000);
});
