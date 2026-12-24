import { createHash } from "node:crypto";
import type { TestCase } from "@qajitsu/core";

/** The device settings of a mobile case (REQ-EXEC-43/AC6+AC7), as the approved plan names them. */
export type DeviceSettings = NonNullable<TestCase["device"]>;

/** Android runtime permissions behind each permission name of the plan. */
const ANDROID_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  camera: ["android.permission.CAMERA"],
  microphone: ["android.permission.RECORD_AUDIO"],
  location: ["android.permission.ACCESS_FINE_LOCATION", "android.permission.ACCESS_COARSE_LOCATION"],
  notifications: ["android.permission.POST_NOTIFICATIONS"],
  contacts: ["android.permission.READ_CONTACTS"],
};

/** `am start` extra flags and the type letter of `mobile: startActivity` extras. */
const EXTRA_FLAGS: Readonly<Record<string, string>> = {
  "--es": "s",
  "--ez": "z",
  "--ei": "i",
  "--el": "l",
  "--ef": "f",
};

/** The part of an Appium session the setup uses. */
interface Executor {
  execute(script: string, ...args: unknown[]): Promise<unknown>;
  /** Writes a base64 file on the device (WebdriverIO `pushFile`), for the case's files (REQ-EXEC-69). */
  pushFile?(path: string, data: string): Promise<unknown>;
}

/** A file copied to the device, as evidence names it (REQ-EXEC-69/AC2): never its content. */
export interface CopiedFile {
  readonly fixture: string;
  readonly sha256: string;
  readonly bytes: number;
}

/**
 * The folder of a case's files on an Android device (REQ-EXEC-69/AC1): `files/qajitsu` in the app's internal data, in
 * Appium's `@<app id>/<path>` form (copied with `run-as`, so the app must be debuggable). Files that adb puts on shared
 * storage (`Android/data/<app id>/files`) are not readable by the app on Android 11 and later.
 */
export const deviceFilesDir = (appPackage: string): string => `@${appPackage}/files/qajitsu`;

/**
 * The project's `intent_args` as `mobile: startActivity` extras: `--es key value` and the other typed extras only, so
 * nothing is dropped silently when the app is started by the case's own launch (REQ-EXEC-43/AC7). String values go in
 * single quotes like the case's extras (`am start` runs in the device shell).
 *
 * @param args - `appium:optionalIntentArguments` as the project configured it.
 * @throws {Error} For anything but typed extras, naming the flag.
 */
export function intentArgsExtras(args: string): string[][] {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const extras: string[][] = [];
  for (let i = 0; i < tokens.length; i += 3) {
    const flag = tokens[i] ?? "";
    const type = EXTRA_FLAGS[flag];
    const key = tokens[i + 1];
    const value = tokens[i + 2];
    if (type === undefined || key === undefined || value === undefined)
      throw new Error(
        `mobile.android.intent_args cannot be combined with a case's launch extras: '${flag}' is not --es/--ez/--ei/--el/--ef <key> <value>`,
      );
    extras.push([type, key, type === "s" ? `'${value}'` : value]);
  }
  return extras;
}

/** True when the case names device settings that need the app started by QAJitsu, not by the session. */
export function needsDeviceSetup(settings: DeviceSettings | undefined): settings is DeviceSettings {
  return (
    settings !== undefined &&
    (Object.keys(settings.permissions ?? {}).length > 0 ||
      Object.keys(settings.launch_extras ?? {}).length > 0 ||
      Object.keys(settings.files ?? {}).length > 0)
  );
}

/**
 * Sets a case's permissions, copies its files of `.qa/fixtures/` to the device (REQ-EXEC-69), then starts the app with
 * its launch extras (REQ-EXEC-43/AC6+AC7). The session was
 * opened with `appium:autoLaunch: false`, so the app has not run yet. Extras are single-quoted: the plan refuses values
 * with spaces, quotes or backslashes, and `?` and `&` reach the app unchanged.
 *
 * @param client - The Appium session.
 * @param settings - The case's device settings from the approved plan.
 * @param capabilities - The session's capabilities: package, activity and the project's intent arguments.
 * @param fixture - Reads a file of the project's `.qa/fixtures/`; required when the case names files.
 * @returns The copied files with their SHA-256 and size, for the evidence.
 * @throws {Error} When the extras need an activity the project does not name, a file cannot be read or copied, or
 *   Appium refuses a step. Everything that can fail before the device changes is checked first.
 */
export async function applyDeviceSetup(
  client: Executor,
  settings: DeviceSettings,
  capabilities: Readonly<Record<string, unknown>>,
  fixture?: (path: string) => Promise<Uint8Array>,
): Promise<Record<string, CopiedFile>> {
  const pkg = capabilities["appium:appPackage"];
  const appPackage = typeof pkg === "string" ? pkg : "";
  const activity = capabilities["appium:appActivity"];
  const extras = Object.entries(settings.launch_extras ?? {});
  const projectArgs = capabilities["appium:optionalIntentArguments"];
  const launchExtras = [
    ...(typeof projectArgs === "string" ? intentArgsExtras(projectArgs) : []),
    ...extras.map(([key, value]) => ["s", key, `'${value}'`]),
  ];
  // Checked before anything changes on the device: a case never runs without its settings.
  if (launchExtras.length > 0 && typeof activity !== "string")
    throw new Error(
      "launch extras need mobile.android.activity: the app is started by its activity with them",
    );
  const files = Object.entries(settings.files ?? {});
  if (files.length > 0 && fixture === undefined)
    throw new Error(
      "device files need the project's fixtures (.qa/fixtures/), which this runner was not given",
    );
  if (files.length > 0 && client.pushFile === undefined)
    throw new Error("this Appium session cannot copy files to the device (pushFile)");
  const contents: [string, string, Uint8Array][] = [];
  for (const [name, path] of files) contents.push([name, path, await (fixture ?? missingFixture)(path)]);
  for (const action of ["granted", "denied"] as const) {
    for (const [name, state] of Object.entries(settings.permissions ?? {})) {
      if (state !== action) continue;
      await client.execute("mobile: changePermissions", {
        permissions: [...(ANDROID_PERMISSIONS[name] ?? [])],
        appPackage,
        action: action === "granted" ? "grant" : "revoke",
      });
    }
  }
  const copied: Record<string, CopiedFile> = {};
  for (const [name, path, data] of contents) {
    await client.pushFile?.(`${deviceFilesDir(appPackage)}/${name}`, Buffer.from(data).toString("base64"));
    copied[name] = {
      fixture: path,
      sha256: createHash("sha256").update(data).digest("hex"),
      bytes: data.byteLength,
    };
  }
  if (launchExtras.length > 0 && typeof activity === "string")
    await client.execute("mobile: startActivity", {
      component: `${appPackage}/${activity}`,
      extras: launchExtras,
      wait: true,
    });
  else await client.execute("mobile: activateApp", { appId: appPackage });
  return copied;
}

const missingFixture = (): Promise<Uint8Array> => Promise.reject(new Error("no fixture reader"));
