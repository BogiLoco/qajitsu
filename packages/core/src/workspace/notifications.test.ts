import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseProjectConfig } from "../config/project-config.js";
import type { Notification, Notifier } from "../interfaces/notifier.js";
import {
  deliverNotifications,
  enqueueNotification,
  MAX_NOTIFICATION_ATTEMPTS,
  notificationId,
} from "./notifications.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
const tmp = async () => {
  const d = await mkdtemp(join(tmpdir(), "qj-notify-"));
  dirs.push(d);
  return d;
};

const message = (
  event: Notification["event"] = "run-ended",
  at = "2026-12-16T10:00:00.000Z",
): Notification => ({
  schema: 1,
  id: notificationId(new Date(at), () => Buffer.from([1, 2, 3, 4, 5, 6])),
  event,
  at,
  project: "demo",
  ticket: "DEMO-1",
  runId: "20261216-1000-abcd",
  title: "DEMO-1: run ended",
  lines: ["3 PASSED, 1 FAILED"],
  link: "/p/demo/t/DEMO-1/r/20261216-1000-abcd",
});

const CHANNELS = [
  { name: "team", on: ["run-ended", "plan-approval"] },
  { name: "leads", on: ["plan-approval"] },
];

describe("notification outbox (REQ-PUB-12, ADR-0022)", () => {
  it("REQ-PUB-12/AC1+AC5: channels are secret references with the events they want; a plain URL is refused", () => {
    const config = parseProjectConfig(
      {
        project: "demo",
        jira: { type: "file", tickets_dir: "t", project_key: "DEMO" },
        notifications: { channels: [{ name: "team", type: "slack", url: "secret://env/SLACK_WEBHOOK" }] },
      },
      "qa.project.yaml",
    );
    expect(config.notifications.channels[0]?.on).toContain("manual-step");
    expect(() =>
      parseProjectConfig(
        {
          project: "demo",
          jira: { type: "file", tickets_dir: "t", project_key: "DEMO" },
          notifications: {
            channels: [{ name: "team", type: "slack", url: "https://hooks.slack.com/services/x" }],
          },
        },
        "qa.project.yaml",
      ),
    ).toThrow(/secret:\/\//);
  });

  it("REQ-PUB-12/AC1+AC4: a message is queued for each channel that wants its event and the caller goes on", async () => {
    const root = await tmp();
    expect(await enqueueNotification(root, message("run-ended"), CHANNELS)).toEqual(["team"]);
    expect(
      await enqueueNotification(root, message("plan-approval", "2026-12-16T10:01:00.000Z"), CHANNELS),
    ).toEqual(["team", "leads"]);
    expect(
      await enqueueNotification(root, message("manual-step", "2026-12-16T10:02:00.000Z"), CHANNELS),
    ).toEqual([]);
    expect((await readdir(join(root, "notifications", "outbox"))).length).toBe(3);
  });

  it("REQ-PUB-12/AC4: a delivered message moves to sent; a failed one is retried later with backoff, then fails for good and is logged", async () => {
    const root = await tmp();
    await enqueueNotification(root, message("run-ended"), CHANNELS);
    let now = new Date("2026-12-16T10:00:00.000Z");
    const logs: string[] = [];
    let ok = false;
    const notifier: Notifier = {
      id: "slack",
      send: () => (ok ? Promise.resolve() : Promise.reject(new Error("HTTP 500"))),
    };
    const deliver = () =>
      deliverNotifications(root, {
        notifierFor: () => Promise.resolve(notifier),
        now: () => now,
        log: (_level, msg, fields) => logs.push(`${msg} ${JSON.stringify(fields)}`),
      });
    expect(await deliver()).toEqual({ sent: 0, retried: 1, failed: 0 });
    expect(logs.at(-1)).toContain("HTTP 500");
    // Not due yet: nothing is tried.
    expect(await deliver()).toEqual({ sent: 0, retried: 0, failed: 0 });
    now = new Date(now.getTime() + 31_000);
    ok = true;
    expect(await deliver()).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(await readdir(join(root, "notifications", "sent"))).toHaveLength(1);
    expect(await readdir(join(root, "notifications", "outbox"))).toHaveLength(0);

    // A channel that keeps failing ends in failed/ after the last attempt.
    ok = false;
    await enqueueNotification(root, message("run-ended", "2026-12-16T11:00:00.000Z"), CHANNELS);
    for (let i = 0; i < MAX_NOTIFICATION_ATTEMPTS; i++) {
      now = new Date(now.getTime() + 3600_000);
      await deliver();
    }
    const failed = await readdir(join(root, "notifications", "failed"));
    expect(failed).toHaveLength(1);
    expect(await readFile(join(root, "notifications", "failed", failed[0] ?? ""), "utf8")).toContain(
      '"attempts":10',
    );
    expect(logs.at(-1)).toContain("failed for good");
  });

  it("REQ-PUB-12/AC4: a channel no longer configured, a hanging channel and a planted link never block or throw", async () => {
    const root = await tmp();
    await enqueueNotification(root, message("plan-approval"), CHANNELS);
    const outbox = join(root, "notifications", "outbox");
    await writeFile(join(root, "elsewhere.json"), "{}");
    await symlink(join(root, "elsewhere.json"), join(outbox, "20261216T100000-zzzzzz.team.json"));
    const hang: Notifier = {
      id: "slow",
      send: (_m, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(new Error("timed out"));
          });
        }),
    };
    const report = await deliverNotifications(root, {
      notifierFor: (c) => Promise.resolve(c === "team" ? hang : undefined),
      now: () => new Date("2026-12-16T10:00:00.000Z"),
      log: () => undefined,
      perMessageMs: 50,
    });
    expect(report).toEqual({ sent: 0, retried: 2, failed: 0 });
    // The link was removed, never followed.
    expect((await readdir(outbox)).some((f) => f.startsWith("20261216T100000-zzzzzz"))).toBe(false);
    expect(await readFile(join(root, "elsewhere.json"), "utf8")).toBe("{}");
  });

  it("REQ-PUB-12/AC4: a folder or a link named like an entry never blocks the others; entries not yet due do not crowd out due ones", async () => {
    const root = await tmp();
    const { mkdir } = await import("node:fs/promises");
    await enqueueNotification(root, message("run-ended", "2026-12-16T10:00:00.000Z"), CHANNELS);
    const outbox = join(root, "notifications", "outbox");
    await mkdir(join(outbox, "20261216T095900-zzzzzz.team.json"));
    const sent: string[] = [];
    const notifier: Notifier = {
      id: "t",
      send: (m) => {
        sent.push(m.id);
        return Promise.resolve();
      },
    };
    const report = await deliverNotifications(root, {
      notifierFor: () => Promise.resolve(notifier),
      now: () => new Date("2026-12-16T10:00:01.000Z"),
      log: () => undefined,
    });
    expect(report.sent).toBe(1);
    expect(sent).toHaveLength(1);
    expect(await readdir(outbox)).toEqual([]);
  });

  it("REQ-PUB-12/AC4: an outbox folder that is a link is not used", async () => {
    const root = await tmp();
    const elsewhere = await tmp();
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(root, "notifications"), { recursive: true });
    await symlink(elsewhere, join(root, "notifications", "outbox"));
    const report = await deliverNotifications(root, {
      notifierFor: () => Promise.resolve(undefined),
      now: () => new Date("2026-12-16T10:00:01.000Z"),
      log: () => undefined,
    });
    expect(report).toEqual({ sent: 0, retried: 0, failed: 0 });
  });
});
