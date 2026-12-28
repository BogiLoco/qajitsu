import type { DeviceCondition } from "@qajitsu/core";
import { describe, expect, it } from "vitest";
import { createConditions, putBack } from "./conditions.js";

const APP = "dev.shop";
const NOW = Date.parse("2026-12-28T10:00:00Z");

/** An emulator as `adb` and Appium show it; `broken` names what does not work on it. */
const phone = (options: { broken?: string[]; managed?: boolean; app?: string | undefined } = {}) => {
  const broken = new Set(options.broken ?? []);
  const log: string[] = [];
  const state = {
    network: "103",
    boot: 1,
    clock: NOW / 1000,
    auto: "1",
    locked: false,
    front: APP,
    transport: "gms",
    reconnected: 0,
  };
  let time = NOW;
  const adb = (args: readonly string[]): Promise<string> => {
    const cmd = args.join(" ").replace(/^shell /, "");
    log.push(cmd);
    if (cmd === "dumpsys connectivity") return Promise.resolve(`Active default network: ${state.network}\n`);
    if (cmd === "svc wifi disable" && !broken.has("offline")) state.network = "none";
    if (cmd === "svc wifi enable" && !broken.has("online")) state.network = "105";
    if (cmd === "reboot" && !broken.has("reboot")) state.boot += 1;
    if (cmd.startsWith("cat /proc")) return Promise.resolve(`boot-${String(state.boot)}\n`);
    if (cmd === "getprop sys.boot_completed") return Promise.resolve("1\n");
    if (cmd === "date +%s") return Promise.resolve(`${String(state.clock)}\n`);
    if (cmd === "settings get global auto_time") return Promise.resolve(`${state.auto}\n`);
    if (cmd.startsWith("settings put global auto_time")) state.auto = cmd.at(-1) ?? "";
    if (cmd.startsWith("cmd alarm set-time") && !broken.has("clock"))
      state.clock = Number(cmd.split(" ").at(-1)) / 1000;
    if (cmd === "bmgr list transports")
      return Promise.resolve("    com.android.localtransport/.LocalTransport\n  * gms\n");
    if (cmd === "bmgr enabled") return Promise.resolve("Backup Manager currently disabled\n");
    if (cmd.startsWith("bmgr transport ")) state.transport = cmd.split(" ").at(-1) ?? "";
    if (cmd.startsWith("bmgr backupnow"))
      return Promise.resolve(
        broken.has("backup")
          ? "no answer"
          : `Package ${APP} with result: ${broken.has("allowed") ? "Backup is not allowed" : broken.has("quota") ? "Size quota exceeded" : "Success"}\n`,
      );
    if (cmd.startsWith("bmgr restore"))
      return Promise.resolve(broken.has("restore") ? "restoreFinished: -1" : "restoreFinished: 0\ndone");
    return Promise.resolve("");
  };
  const execute = (script: string, args?: unknown): Promise<unknown> => {
    const command = script.replace("mobile: ", "");
    if (command === "getCurrentPackage") return Promise.resolve(state.front);
    if (command === "isLocked") return Promise.resolve(state.locked);
    log.push(`${command} ${JSON.stringify(args)}`);
    if (command === "backgroundApp") state.front = "launcher";
    if (command === "activateApp" && !broken.has("open")) state.front = APP;
    if (command === "lock" && !broken.has("lock")) state.locked = true;
    if (command === "unlock") state.locked = false;
    return Promise.resolve(null);
  };
  const undo = new Map<string, () => Promise<void>>();
  const perform = createConditions({
    appId: APP,
    client: () => ({ execute }),
    reconnect: () => {
      state.reconnected += 1;
      return Promise.resolve();
    },
    app: "app" in options ? options.app : "/builds/shop.apk",
    adb: options.managed === false ? undefined : adb,
    undo,
    now: () => time,
    sleep: (ms) => {
      time += ms;
      return Promise.resolve();
    },
  });
  return { perform, undo, state, log, elapsed: () => (time - NOW) / 1000 };
};

describe("conditions of the phone on Android (REQ-EXEC-71)", () => {
  it("REQ-EXEC-71/AC3: offline and online are checked on the device, and the network is put back after the case", async () => {
    const p = phone();
    expect(await p.perform({ do: "offline" })).toEqual({ network: "none" });
    expect([...p.undo.keys()]).toEqual(["network"]);
    await putBack(p.undo);
    expect([p.state.network, p.undo.size]).toEqual(["105", 0]);
    await p.perform({ do: "offline" });
    expect(await p.perform({ do: "online" })).toEqual({ network: "connected" });
    expect(p.undo.size).toBe(0);
    await expect(phone({ broken: ["offline"] }).perform({ do: "offline" })).rejects.toThrow(
      "the network did not go off within 30 s",
    );
  });

  it("REQ-EXEC-71/AC1+AC3: background, lock and a restarted app bring the app back to the front", async () => {
    const p = phone();
    expect(await p.perform({ do: "background", seconds: 65 })).toEqual({ seconds: 65, in_front: APP });
    expect(p.elapsed()).toBe(65);
    expect(p.log).toEqual(['backgroundApp {"seconds":-1}', 'activateApp {"appId":"dev.shop"}']);
    expect(await p.perform({ do: "lock", seconds: 3 })).toEqual({ seconds: 3 });
    expect(await p.perform({ do: "restart_app" })).toEqual({ in_front: APP });
    expect(p.log.slice(-2)).toEqual([
      'terminateApp {"appId":"dev.shop"}',
      'activateApp {"appId":"dev.shop"}',
    ]);
    await expect(phone({ broken: ["lock"] }).perform({ do: "lock" })).rejects.toThrow("could not be locked");
    await expect(phone({ broken: ["open"] }).perform({ do: "background" })).rejects.toThrow(
      "dev.shop did not come to the front",
    );
  });

  it("REQ-EXEC-71/AC4: a restart is proven by the phone's boot id before the app is opened again", async () => {
    const p = phone();
    expect(await p.perform({ do: "reboot" })).toEqual({
      boot_before: "boot-1",
      boot_after: "boot-2",
      in_front: APP,
    });
    expect(p.state.reconnected).toBe(1);
    const stuck = phone({ broken: ["reboot"] });
    await expect(stuck.perform({ do: "reboot" })).rejects.toThrow("the phone did not restart within 300 s");
    expect(stuck.state.reconnected).toBe(0);
  });

  it("REQ-EXEC-71/AC3+AC8: the clock moves by what the plan says, keeps moving forward, and is put back", async () => {
    const p = phone();
    expect(await p.perform({ do: "advance_clock", seconds: 86_400 })).toEqual({
      clock_before: "2026-12-28T10:00:00.000Z",
      clock_after: "2026-12-29T10:00:00.000Z",
    });
    expect(p.state.auto).toBe("0");
    await p.perform({ do: "advance_clock", seconds: 3600 });
    expect(p.state.clock).toBe(NOW / 1000 + 90_000);
    await putBack(p.undo);
    expect([p.state.clock, p.state.auto]).toEqual([NOW / 1000, "1"]);
    await expect(phone({ broken: ["clock"] }).perform({ do: "advance_clock", seconds: 60 })).rejects.toThrow(
      "the clock moved by 0 s instead of 60 s",
    );
  });

  it("REQ-EXEC-71/AC5+AC6: an update keeps the app; a new phone restores the backup, or says the app allows none", async () => {
    const p = phone();
    await p.perform({ do: "update_app" });
    expect(p.log[0]).toBe('installApp {"appPath":"/builds/shop.apk","replace":true}');
    expect(await p.perform({ do: "new_phone" })).toEqual({ backup: "restored", in_front: APP });
    const order = [
      "bmgr backupnow",
      "removeApp",
      'installApp {"appPath":"/builds/shop.apk"}',
      "bmgr restore",
    ];
    const at = order.map((o) => p.log.findIndex((l) => l.startsWith(o)));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at).not.toContain(-1);
    await putBack(p.undo);
    expect(p.state.transport).toBe("gms");
    expect(p.log).toContain("bmgr enable false");

    for (const [broken, reason] of [
      ["allowed", "Backup is not allowed"],
      ["quota", "Size quota exceeded"],
    ] as const) {
      const none = phone({ broken: [broken] });
      expect(await none.perform({ do: "new_phone" })).toMatchObject({
        backup: `not made by Android: ${reason}`,
      });
      expect(none.log.some((l) => l.startsWith("bmgr restore"))).toBe(false);
    }
    await expect(phone({ broken: ["backup"] }).perform({ do: "new_phone" })).rejects.toThrow(
      "the backup did not finish: no answer",
    );
    await expect(phone({ broken: ["restore"] }).perform({ do: "new_phone" })).rejects.toThrow(
      "the backup was not restored",
    );
    await expect(phone({ app: undefined }).perform({ do: "update_app" })).rejects.toThrow(
      "needs the app's file",
    );
  });

  it("REQ-EXEC-71/AC7: a person's connected phone is never cut off, restarted, moved in time or wiped", async () => {
    for (const c of [
      { do: "offline" },
      { do: "online" },
      { do: "reboot" },
      { do: "advance_clock", seconds: 60 },
      { do: "new_phone" },
    ] satisfies DeviceCondition[]) {
      const p = phone({ managed: false });
      await expect(p.perform(c), c.do).rejects.toThrow("needs an emulator QAJitsu starts");
      expect([p.log, p.undo.size], c.do).toEqual([[], 0]);
    }
  });

  it("REQ-EXEC-71/AC8: what cannot be put back is kept and named", async () => {
    const p = phone({ broken: ["online"] });
    await p.perform({ do: "offline" });
    await expect(putBack(p.undo)).rejects.toThrow(
      "the phone could not be put back after an earlier case (network: the network did not come back within 60 s)",
    );
    expect(p.undo.size).toBe(1);
  });
});
