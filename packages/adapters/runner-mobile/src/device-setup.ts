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
}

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
      Object.keys(settings.launch_extras ?? {}).length > 0)
  );
}

/**
 * Sets a case's permissions, then starts the app with its launch extras (REQ-EXEC-43/AC6+AC7). The session was
 * opened with `appium:autoLaunch: false`, so the app has not run yet. Extras are single-quoted: the plan refuses values
 * with spaces, quotes or backslashes, and `?` and `&` reach the app unchanged.
 *
 * @param client - The Appium session.
 * @param settings - The case's device settings from the approved plan.
 * @param capabilities - The session's capabilities: package, activity and the project's intent arguments.
 * @throws {Error} When the extras need an activity the project does not name, or Appium refuses a step.
 */
export async function applyDeviceSetup(
  client: Executor,
  settings: DeviceSettings,
  capabilities: Readonly<Record<string, unknown>>,
): Promise<void> {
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
  if (launchExtras.length > 0 && typeof activity === "string")
    await client.execute("mobile: startActivity", {
      component: `${appPackage}/${activity}`,
      extras: launchExtras,
      wait: true,
    });
  else await client.execute("mobile: activateApp", { appId: appPackage });
}
