import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { unzip } from "@qajitsu/core";
import type { Fact, ReleaseFacts } from "@qajitsu/verifier";

/** What a tool answered; `code` is undefined when it could not run or was stopped. */
export interface ToolAnswer {
  readonly code: number | undefined;
  readonly out: string;
  readonly err: string;
}
/** Runs an SDK tool with an argument array. */
export type ReleaseExec = (cmd: string, args: readonly string[]) => Promise<ToolAnswer>;

const ENV_KEYS = ["PATH", "HOME", "TMPDIR", "LANG", "JAVA_HOME", "ANDROID_SDK_ROOT", "ANDROID_HOME"];

/** Default {@link ReleaseExec}: allowlisted environment, at most five minutes. */
export const releaseExec: ReleaseExec = (cmd, args) =>
  new Promise((done) => {
    const env = Object.fromEntries(
      ENV_KEYS.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k] ?? ""]])),
    );
    execFile(cmd, [...args], { env, timeout: 300_000, maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => {
      done({ code: e === null ? 0 : typeof e.code === "number" ? e.code : undefined, out, err });
    });
  });

type Outcome = Fact<{ readonly ok: boolean; readonly detail: string }>;
type PackageFacts = Pick<
  ReleaseFacts,
  "signers" | "appId" | "debuggable" | "permissions" | "backup" | "addresses"
> & {
  readonly version?: string | undefined;
  /** Activity the launcher opens. */
  readonly activity?: string | undefined;
};

const firstLine = (a: ToolAnswer): string =>
  (a.err.trim() || a.out.trim()).split("\n")[0]?.slice(0, 200) ?? "";

/** Who signed the file, from `apksigner verify --print-certs`. */
function signersOf(answer: ToolAnswer): PackageFacts["signers"] {
  const text = `${answer.out}\n${answer.err}`;
  // Printed only when the tool ran and judged the signature.
  if (/^DOES NOT VERIFY$/m.test(text)) return { value: [] };
  const names = [...new Set([...answer.out.matchAll(/certificate DN: (.*)$/gm)].map((m) => m[1] ?? ""))];
  return answer.code === 0 && names.length > 0
    ? { value: names }
    : { unknown: `apksigner gave no answer: ${firstLine(answer)}` };
}

/** Whether Android backs up the app's data, from the manifest as `aapt2 dump xmltree` prints it. */
function backupOf(answer: ToolAnswer): PackageFacts["backup"] {
  const application = /^\s*E: application .*\n((?:\s*A: .*\n?)*)/m.exec(answer.out)?.[1];
  if (answer.code !== 0 || application === undefined)
    return { unknown: `the manifest could not be read: ${firstLine(answer)}` };
  const attribute = (name: string): string | undefined =>
    new RegExp(`:${name}\\([^)]*\\)=(.*)$`, "m").exec(application)?.[1]?.trim();
  const allow = attribute("allowBackup");
  if (allow === "false") return { value: "forbidden" };
  if (allow !== undefined && allow !== "true") return { unknown: `allowBackup is ${allow}` };
  const rules = [attribute("dataExtractionRules"), attribute("fullBackupContent")];
  // Android backs up everything when the manifest says nothing.
  return { value: rules.some((r) => r?.startsWith("@") === true) ? "rules" : "allowed" };
}

/** Whether `text` stands in `data` as a whole address, not as a part of a longer one (`110.0.2.2`, `x.example.com`). */
function hasAddress(data: Buffer, address: string): boolean {
  for (const [encoding, width] of [
    ["latin1", 1],
    ["utf16le", 2],
  ] as const) {
    const needle = Buffer.from(address, encoding);
    for (let at = data.indexOf(needle); at !== -1; at = data.indexOf(needle, at + 1)) {
      const end = at + needle.length;
      const before = data.toString(encoding, Math.max(0, at - 2 * width), at);
      const after = data.toString(encoding, end, end + 2 * width);
      if (!/(?:[A-Za-z0-9-]|[A-Za-z0-9]\.)$/.test(before) && !/^(?:[A-Za-z0-9-]|\.[A-Za-z0-9])/.test(after))
        return true;
    }
  }
  return false;
}

/** Which addresses are in the files of the package, and in which file. */
async function addressesIn(apk: string, addresses: readonly string[]): Promise<PackageFacts["addresses"]> {
  try {
    const entries = unzip(await readFile(apk), { maxEntryBytes: 500_000_000, maxTotalBytes: 2_000_000_000 });
    const found = new Map<string, string>();
    for (const { name, data } of entries) {
      const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      for (const address of addresses)
        if (!found.has(address) && hasAddress(bytes, address)) found.set(address, name);
    }
    return { value: [...found].map(([address, where]) => ({ address, where })) };
  } catch (error) {
    return {
      unknown: `the package could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Reads what the package itself says (REQ-VER-26/AC2). Every answer that cannot be read is unknown.
 *
 * @param options - The file, the SDK tools (undefined when not installed), the expected app id and the addresses to find.
 */
export async function readPackageFacts(options: {
  readonly apk: string;
  readonly aapt2: string | undefined;
  readonly apksigner: string | undefined;
  readonly exec: ReleaseExec;
  readonly appId: string;
  readonly addresses: readonly string[];
}): Promise<PackageFacts> {
  const { apk, exec } = options;
  const missing: ToolAnswer = { code: undefined, out: "", err: "the Android build tools are not installed" };
  const run = (tool: string | undefined, args: readonly string[]): Promise<ToolAnswer> =>
    tool === undefined ? Promise.resolve(missing) : exec(tool, args);
  const [certs, badging, manifest, addresses] = await Promise.all([
    run(options.apksigner, ["verify", "--print-certs", apk]),
    run(options.aapt2, ["dump", "badging", apk]),
    run(options.aapt2, ["dump", "xmltree", "--file", "AndroidManifest.xml", apk]),
    addressesIn(apk, options.addresses),
  ]);
  const base = { signers: signersOf(certs), backup: backupOf(manifest), addresses };
  const pkg = /^package: name='([^']*)'(?: versionCode='([^']*)')?(?: versionName='([^']*)')?/m.exec(
    badging.out,
  );
  if (badging.code !== 0 || !pkg) {
    const unknown = { unknown: `aapt2 gave no answer: ${firstLine(badging)}` };
    return { ...base, appId: unknown, debuggable: unknown, permissions: unknown };
  }
  const [, id = "", code = "?", name = "?"] = pkg;
  const permissions = [...badging.out.matchAll(/^uses-permission(?:-sdk-\d+)?: name='([^']*)'/gm)]
    .map((m) => m[1] ?? "")
    // Declared by AndroidX for the app itself; it gives no access to anything.
    .filter((p) => p !== `${id}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`);
  return {
    ...base,
    appId: { value: { actual: id, expected: options.appId } },
    debuggable: { value: /^application-debuggable/m.test(badging.out) },
    permissions: { value: [...new Set(permissions)].sort() },
    version: `${name} (${code})`,
    activity: /^launchable-activity: name='([^']+)'/m.exec(badging.out)?.[1],
  };
}

/** The start of the app, with what is kept as proof. */
export interface StartFacts {
  readonly start: Outcome;
  readonly crashLog?: string | undefined;
}

const NAME = /^[A-Za-z][\w.$]*$/;

/**
 * Installs the app on an emulator, opens it and looks whether it is still in front without a crash
 * (REQ-VER-26/AC3). An answer the emulator does not give is unknown.
 *
 * @param options - `adb` bound to the emulator, the file, its id and launcher activity, and where the screenshot goes.
 */
export async function tryStart(options: {
  readonly adb: (args: readonly string[]) => Promise<ToolAnswer>;
  readonly apk: string;
  readonly appId: string;
  readonly activity: string | undefined;
  readonly seconds: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly screenshot: string;
}): Promise<StartFacts> {
  const { adb, appId, activity } = options;
  // Both come from the file and go into a device shell.
  if (activity === undefined || !NAME.test(activity) || !NAME.test(appId))
    return { start: { unknown: "the package names no activity to open" } };
  // An older version left on the emulator may be handling the boot; replaced at that moment, it crashes and the release
  // would be blamed. Android versions without the command answer with an error and go on.
  await adb(["shell", "am", "wait-for-broadcast-idle"]);
  await adb(["uninstall", appId]);
  const install = await adb(["install", options.apk]);
  if (install.code !== 0 || !/^Success/m.test(install.out)) {
    const reason = /INSTALL_\w+/.exec(`${install.out}\n${install.err}`)?.[0];
    return {
      start:
        reason?.startsWith("INSTALL_PARSE_FAILED") === true || reason === "INSTALL_FAILED_INVALID_APK"
          ? { value: { ok: false, detail: `Android refuses to install it: ${reason}` } }
          : { unknown: `could not be installed on the emulator: ${reason ?? firstLine(install)}` },
    };
  }
  await adb(["logcat", "-b", "crash", "-c"]);
  const opened = await adb([
    "shell",
    "am",
    "start",
    "-W",
    "-n",
    `${appId}/${activity.replaceAll("$", "\\$")}`,
  ]);
  await options.sleep(options.seconds * 1000);
  const pid = await adb(["shell", `pidof ${appId} || echo none`]);
  const top = await adb(["shell", "dumpsys", "activity", "activities"]);
  const crashes = await adb(["logcat", "-b", "crash", "-d"]);
  const onDevice = "/data/local/tmp/qajitsu-release-check.png";
  await adb(["shell", "screencap", "-p", onDevice]);
  await adb(["pull", onDevice, options.screenshot]);
  await adb(["shell", "rm", "-f", onDevice]);

  const after = `${String(options.seconds)} s after the start`;
  const crashLog = crashes.code === 0 ? crashes.out : undefined;
  const done = (start: Outcome): StartFacts => ({ start, crashLog });
  const problem = (detail: string): StartFacts => done({ value: { ok: false, detail } });
  const id = appId.replaceAll(".", "\\.");
  if (crashLog !== undefined && new RegExp(`Process: ${id}\\b|>>> ${id}\\b`).test(crashLog)) {
    const why = /^.*?((?:[\w$]+\.)+[\w$]*(?:Exception|Error)\b.*|signal \d+.*)$/m.exec(crashLog)?.[1];
    return problem(`the app crashed${why === undefined ? "" : `: ${why.slice(0, 200)}`}`);
  }
  if (pid.code !== 0 || !/^(none|[\d ]+)$/.test(pid.out.trim()))
    return done({ unknown: `the emulator did not say whether the app runs: ${firstLine(pid)}` });
  if (pid.out.trim() === "none") return problem(`the app is not running ${after}`);
  const front = /topResumedActivity=.*? ([\w.]+)\//.exec(top.out)?.[1];
  if (crashLog === undefined || top.code !== 0 || front === undefined)
    return done({
      unknown: `the emulator did not give its ${crashLog === undefined ? "crash log" : "front app"}`,
    });
  // A permission question of the app opens in Android's own activity on top of it.
  if (front !== appId && !front.endsWith(".permissioncontroller"))
    return problem(
      `${front} is in front ${after}${opened.out.includes("Error") ? `: ${firstLine(opened)}` : ""}`,
    );
  return done({
    value: {
      ok: true,
      detail: `${front === appId ? "in front" : "asks for a permission"}, no crash ${after}`,
    },
  });
}

/**
 * Opens a link and follows its redirects to allowlisted hosts (REQ-VER-26/AC4, invariant 10).
 *
 * @param link - HTTPS address.
 * @param allowlist - `environments.allowlist` of the project.
 */
export async function openLink(
  link: string,
  allowlist: readonly string[],
  fetchFn: typeof globalThis.fetch,
): Promise<Outcome> {
  const allowed = new Set(allowlist.map((a) => new URL(a).origin));
  let url = new URL(link);
  for (let hop = 0; hop <= 5; hop++) {
    if (url.protocol !== "https:")
      return { value: { ok: false, detail: `leads to ${url.origin} without HTTPS` } };
    if (!allowed.has(url.origin)) return { unknown: `${url.origin} is not in environments.allowlist` };
    try {
      const response = await fetchFn(url, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location !== null) {
        await response.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      const empty = (await response.text()).trim() === "";
      return {
        value: {
          ok: response.ok && !empty,
          detail: `HTTP ${String(response.status)}${response.ok && empty ? ", an empty page" : ""}`,
        },
      };
    } catch (error) {
      return { unknown: `no answer: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { value: { ok: false, detail: "more than 5 redirects" } };
}

/** Path of adb in an SDK. */
export const adbPath = (sdkRoot: string): string => join(sdkRoot, "platform-tools", "adb");
