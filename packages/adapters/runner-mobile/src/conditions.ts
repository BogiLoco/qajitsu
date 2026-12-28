import { conditionSeconds, type DeviceCondition } from "@qajitsu/core";

/** The part of an Appium session the conditions use. */
interface Executor {
  execute(script: string, ...args: unknown[]): Promise<unknown>;
}

/** Runs `adb` with these arguments on one device and returns its output. */
export type Adb = (args: readonly string[]) => Promise<string>;

/** What the conditions of the phone need (REQ-EXEC-71). */
export interface ConditionOptions {
  readonly appId: string;
  /** The Appium session now; `reboot` replaces it. */
  readonly client: () => Executor;
  /** Connects to the restarted phone, without starting the app. */
  readonly reconnect: () => Promise<void>;
  /** The app under test, for `update_app` and `new_phone`; undefined for an installed app. */
  readonly app?: string | undefined;
  /** Only for an emulator QAJitsu started (AC7): conditions of the whole phone are refused without it. */
  readonly adb?: Adb | undefined;
  /** What to put back after the case, by name; kept per device, so a later case can try again (AC8). */
  readonly undo: Map<string, () => Promise<void>>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly bootTimeoutMs?: number | undefined;
}

const LOCAL_BACKUP = "com.android.localtransport/.LocalTransport";
/** An Appium session ends when nothing is asked of it for two minutes. */
const KEEP_ALIVE_MS = 30_000;

/**
 * Brings about the conditions of the phone a plan names (REQ-EXEC-71). Each one is checked on the device where it can be
 * read; one that did not take effect is an error, so the case is BLOCKED and never judged on a phone in another state.
 *
 * @param options - The session, the app and, for an emulator QAJitsu started, `adb`.
 * @returns A function that performs one condition and returns what was observed.
 */
export function createConditions(
  options: ConditionOptions,
): (c: DeviceCondition) => Promise<Record<string, unknown>> {
  const { appId, undo } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const mobile = (command: string, args: Record<string, unknown> = {}) =>
    options.client().execute(`mobile: ${command}`, args);
  const open = async (): Promise<Record<string, unknown>> => {
    await mobile("activateApp", { appId });
    for (let i = 0; i < 20; i += 1) {
      if ((await mobile("getCurrentPackage")) === appId) return { in_front: appId };
      await sleep(500);
    }
    throw new Error(`${appId} did not come to the front`);
  };
  const pause = async (seconds: number): Promise<void> => {
    for (let left = seconds * 1000; left > 0; left -= KEEP_ALIVE_MS) {
      await sleep(Math.min(left, KEEP_ALIVE_MS));
      await mobile("getCurrentPackage");
    }
  };
  /** Waits until a reading of the device is as wanted, up to a time; returns the last reading. */
  const until = async (
    read: () => Promise<string>,
    ok: (value: string) => boolean,
    limitMs: number,
    what: string,
  ): Promise<string> => {
    const deadline = now() + limitMs;
    for (;;) {
      const value = (await read().catch(() => "")).trim();
      if (ok(value)) return value;
      if (now() >= deadline) throw new Error(`${what} within ${String(limitMs / 1000)} s`);
      await sleep(1000);
    }
  };

  const phone = (what: string): Adb => {
    if (options.adb) return options.adb;
    throw new Error(
      `'${what}' changes the whole phone: it needs an emulator QAJitsu starts (mobile.android.emulator), not a connected device`,
    );
  };
  const appFile = (what: string): string => {
    if (options.app !== undefined) return options.app;
    throw new Error(`'${what}' installs the app: it needs the app's file, not app: { source: installed }`);
  };
  const network = (adb: Adb) => async (): Promise<string> =>
    /Active default network: (\S+)/.exec(await adb(["shell", "dumpsys", "connectivity"]))?.[1] ?? "";
  const online = async (adb: Adb): Promise<string> => {
    await adb(["shell", "svc", "wifi", "enable"]);
    await adb(["shell", "svc", "data", "enable"]);
    return until(network(adb), (n) => n !== "" && n !== "none", 60_000, "the network did not come back");
  };

  const reboot = async (): Promise<Record<string, unknown>> => {
    const adb = phone("reboot");
    const bootId = () => adb(["shell", "cat", "/proc/sys/kernel/random/boot_id"]);
    const before = (await bootId()).trim();
    const limit = options.bootTimeoutMs ?? 300_000;
    await adb(["reboot"]);
    const after = await until(bootId, (id) => id !== "" && id !== before, limit, "the phone did not restart");
    await until(
      () => adb(["shell", "getprop", "sys.boot_completed"]),
      (v) => v === "1",
      limit,
      "the phone did not finish booting",
    );
    await options.reconnect();
    return { boot_before: before, boot_after: after, ...(await open()) };
  };

  const advanceClock = async (seconds: number): Promise<Record<string, unknown>> => {
    const adb = phone("advance_clock");
    const clock = async (): Promise<number> => Number((await adb(["shell", "date", "+%s"])).trim());
    if (!undo.has("clock")) {
      const auto = (await adb(["shell", "settings", "get", "global", "auto_time"])).trim();
      undo.set("clock", async () => {
        await adb(["shell", "cmd", "alarm", "set-time", String(now())]);
        await adb(["shell", "settings", "put", "global", "auto_time", auto === "0" ? "0" : "1"]);
        const off = Math.abs((await clock()) * 1000 - now());
        if (!(off < 60_000)) throw new Error("the clock was not put back");
      });
    }
    // Otherwise the phone corrects the time from the network.
    await adb(["shell", "settings", "put", "global", "auto_time", "0"]);
    const before = await clock();
    await adb(["shell", "cmd", "alarm", "set-time", String((before + seconds) * 1000)]);
    const after = await clock();
    if (!(Math.abs(after - before - seconds) <= 10))
      throw new Error(`the clock moved by ${String(after - before)} s instead of ${String(seconds)} s`);
    const iso = (s: number): string => new Date(s * 1000).toISOString();
    return { clock_before: iso(before), clock_after: iso(after) };
  };

  const newPhone = async (): Promise<Record<string, unknown>> => {
    const adb = phone("new_phone");
    const app = appFile("new_phone");
    if (!undo.has("backup")) {
      const transport = /^\s*\*\s*(\S+)/m.exec(await adb(["shell", "bmgr", "list", "transports"]))?.[1];
      const enabled = (await adb(["shell", "bmgr", "enabled"])).includes("currently enabled");
      undo.set("backup", async () => {
        // A backup left behind would be restored into the next case's fresh installation.
        await adb(["shell", "bmgr", "wipe", LOCAL_BACKUP, appId]);
        if (transport !== undefined) await adb(["shell", "bmgr", "transport", transport]);
        await adb(["shell", "bmgr", "enable", String(enabled)]);
        await adb(["shell", "settings", "delete", "secure", "backup_local_transport_parameters"]);
      });
    }
    // Android backs an app up in the background; it skips one that was force-stopped.
    await mobile("backgroundApp", { seconds: -1 });
    await sleep(2000);
    await adb(["shell", "bmgr", "enable", "true"]);
    await adb(["shell", "bmgr", "transport", LOCAL_BACKUP]);
    // Google's transport encrypts, and apps may allow only encrypted backups: this one says it does too.
    await adb([
      "shell",
      "settings",
      "put",
      "secure",
      "backup_local_transport_parameters",
      "is_encrypted=true",
    ]);
    const out = await adb(["shell", "bmgr", "backupnow", appId]);
    const result = out
      .split("\n")
      .find((l) => l.startsWith(`Package ${appId} with result: `))
      ?.split("result: ")[1]
      ?.trim();
    const allowed = result === "Success";
    // Both are facts about the app, not about the test: Android would leave its data behind too.
    if (!allowed && result !== "Backup is not allowed" && result !== "Size quota exceeded")
      throw new Error(`the backup did not finish: ${result ?? (out.trim().slice(-200) || "no answer")}`);
    await mobile("removeApp", { appId });
    await mobile("installApp", { appPath: app });
    if (allowed) {
      const restored = await adb(["shell", "bmgr", "restore", "1", appId]);
      if (!restored.includes("restoreFinished: 0"))
        throw new Error(`the backup was not restored: ${restored.trim().slice(-200)}`);
    }
    return { backup: allowed ? "restored" : `not made by Android: ${result}`, ...(await open()) };
  };

  return async (c) => {
    const seconds = conditionSeconds(c);
    switch (c.do) {
      case "offline": {
        const adb = phone(c.do);
        undo.set("network", async () => {
          await online(adb);
        });
        await adb(["shell", "svc", "wifi", "disable"]);
        await adb(["shell", "svc", "data", "disable"]);
        await until(network(adb), (n) => n === "none", 30_000, "the network did not go off");
        return { network: "none" };
      }
      case "online": {
        await online(phone(c.do));
        undo.delete("network");
        return { network: "connected" };
      }
      case "background":
        await mobile("backgroundApp", { seconds: -1 });
        await pause(seconds);
        return { seconds, ...(await open()) };
      case "lock": {
        await mobile("lock");
        const locked = await mobile("isLocked");
        await pause(seconds);
        await mobile("unlock");
        if (locked !== true || (await mobile("isLocked")) !== false)
          throw new Error("the screen could not be locked and unlocked (a PIN or pattern on the device?)");
        return { seconds };
      }
      case "restart_app":
        await mobile("terminateApp", { appId });
        return open();
      case "reboot":
        return reboot();
      case "advance_clock":
        return advanceClock(seconds);
      case "update_app":
        await mobile("installApp", { appPath: appFile(c.do), replace: true });
        return open();
      case "new_phone":
        return newPhone();
    }
  };
}

/**
 * Puts the phone back after a case (REQ-EXEC-71/AC8). What could not be put back stays in `undo` and is tried again
 * before the next case on this device.
 *
 * @throws {Error} With everything that could not be put back.
 */
export async function putBack(undo: Map<string, () => Promise<void>>): Promise<void> {
  const problems: string[] = [];
  for (const [name, restore] of [...undo]) {
    try {
      await restore();
      undo.delete(name);
    } catch (error) {
      problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (problems.length > 0)
    throw new Error(`the phone could not be put back after an earlier case (${problems.join("; ")})`);
}
