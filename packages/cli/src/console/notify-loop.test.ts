import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createGitExec } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createCliProject } from "../../../../tests/support/cli-project.js";
import { queueNotification } from "../commands/notify.js";
import { loadProject } from "../project.js";
import { deliverConsoleNotifications } from "./notify-loop.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const HOOK = "https://hooks.slack.com/services/T0000/B0000/fictional-hook-token";

const setup = async (url: string) => {
  const { home, project } = await createCliProject([
    `notifications: { channels: [{ name: qa-team, type: slack, url: "${url}" }] }`,
  ]);
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const loaded = await loadProject(project);
  const root = join(home, "runs");
  const now = () => new Date("2026-12-16T10:00:00Z");
  await queueNotification({ project: loaded, root, mask: (t) => t, now }, "plan-approval", {
    ticket: "DEMO-1",
    title: "DEMO-1: plan v1 waits for approval",
  });
  const posted: string[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    posted.push(
      `${input instanceof Request ? input.url : input.toString()} ${typeof init?.body === "string" ? init.body : ""}`,
    );
    return Promise.resolve(new Response("ok"));
  };
  const ports = {
    env: { SLACK_HOOK: HOOK },
    home,
    now,
    random: Math.random,
    fetch,
    gitExec: createGitExec({}),
  };
  const box = async (name: string) => readdir(join(root, "notifications", name)).catch(() => [] as string[]);
  return { ports, posted, box, root };
};

describe("console delivery of notifications (REQ-PUB-12/AC4)", () => {
  it("REQ-PUB-12/AC4+AC5: the console delivers what waits in a registered project's outbox", async () => {
    const s = await setup("secret://env/SLACK_HOOK");
    const logs: string[] = [];
    await deliverConsoleNotifications(s.ports, (_l, m) => logs.push(m));
    expect(s.posted).toHaveLength(1);
    expect(s.posted[0]).toContain(HOOK);
    expect(s.posted[0]).toContain("DEMO-1: plan v1 waits for approval");
    expect(await s.box("sent")).toHaveLength(1);
    expect(await s.box("outbox")).toHaveLength(0);
  });

  it("REQ-PUB-12/AC4: a channel URL kept outside the environment is never read by the console; the message waits", async () => {
    const s = await setup("secret://vault/qa/slack#url");
    const logs: string[] = [];
    await deliverConsoleNotifications(s.ports, (_l, m, f) => logs.push(`${m} ${JSON.stringify(f)}`));
    expect(s.posted).toHaveLength(0);
    const [file] = await s.box("outbox");
    const entry = JSON.parse(await readFile(join(s.root, "notifications", "outbox", file ?? ""), "utf8")) as {
      attempts: number;
      lastError: string;
    };
    expect(entry.attempts).toBe(1);
    expect(entry.lastError).toContain("environment only");
  });
});
