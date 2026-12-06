import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { arch, platform, release, type } from "node:os";
import { dirname, join, resolve } from "node:path";
import { androidSdkRoot, channelExecutables } from "@qajitsu/toolchain";
import { WEB_CHANNELS, webCombinations } from "@qajitsu/core";
import { ollamaTags } from "@qajitsu/models";
import type { LoadedProject } from "./project.js";

/** Runs a command and returns its output (stdout and stderr), or undefined when it cannot run. */
export type VersionExec = (
  cmd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string>>,
) => Promise<string | undefined>;

/** Version of one tool, and whether this project needs it (REQ-GEN-03/AC4, REQ-OBS-10/AC1). */
export interface ToolVersion {
  readonly name: string;
  /** Undefined when the tool is missing or does not report a version: it is unknown, never guessed. */
  readonly version?: string | undefined;
  /** Needed by this project's configuration (test types, services, mobile). */
  readonly needed: boolean;
  /** Why it is needed, e.g. "web tests". */
  readonly why?: string | undefined;
  /** How to install it when it is missing. */
  readonly install?: string | undefined;
  /** Why there is no version although the tool is installed, e.g. Docker with its daemon stopped. */
  readonly note?: string | undefined;
}

/**
 * The Docker client's version from `docker --version`, to tell a stopped daemon from a missing Docker.
 *
 * @param exec - The way to ask the tool.
 * @returns The client version, or undefined when Docker is not installed.
 */
export async function dockerClientVersion(exec: VersionExec): Promise<string | undefined> {
  return first(await exec("docker", ["--version"]), /Docker version ([\w.+-]+?),?(?:\s|$)/);
}

/** Playwright and its browsers: the package version, each browser's version and whether it is installed. */
export interface PlaywrightInfo {
  readonly version?: string | undefined;
  readonly browsers: readonly {
    readonly name: string;
    readonly version?: string;
    readonly installed: boolean;
  }[];
}

/** The real command runner: 15 s, output of stdout and stderr (`java -version` writes to stderr). */
export const execVersion: VersionExec = (cmd, args, env) =>
  new Promise((done) => {
    execFile(
      cmd,
      [...args],
      { timeout: 15_000, ...(env ? { env: { ...process.env, ...env } } : {}) },
      (error, stdout, stderr) => {
        done(error ? undefined : `${stdout}\n${stderr}`.trim());
      },
    );
  });

/** Playwright of the CLI and its browsers, from `playwright-core` itself. */
export function playwrightInfo(): PlaywrightInfo {
  try {
    const require = createRequire(import.meta.url);
    // The package's `exports` hide its files from require; they are read next to its entry point.
    const dir = dirname(require.resolve("playwright-core"));
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: string };
    const manifest = JSON.parse(readFileSync(join(dir, "browsers.json"), "utf8")) as {
      browsers: { name: string; browserVersion?: string }[];
    };
    const pw = require("playwright-core") as Record<string, { executablePath(): string } | undefined>;
    return {
      version: pkg.version,
      browsers: [
        ...["chromium", "firefox", "webkit"].map((name) => {
          const installed = (() => {
            try {
              return existsSync(pw[name]?.executablePath() ?? "");
            } catch {
              return false;
            }
          })();
          const version = manifest.browsers.find((b) => b.name === name)?.browserVersion;
          return { name, installed, ...(version ? { version } : {}) };
        }),
        // REQ-EXEC-66/AC2: branded browsers on the machine; their versions are asked from the browser itself.
        ...WEB_CHANNELS.map((name) => ({
          name,
          installed: channelExecutables(name).some((p) => existsSync(p)),
        })),
      ],
    };
  } catch {
    return { browsers: [] };
  }
}

const first = (text: string | undefined, pattern: RegExp): string | undefined =>
  pattern.exec(text ?? "")?.[1];

/** The revision of an Android SDK package from its `package.xml` (`<major>`, `<minor>`, `<micro>`). */
async function sdkPackageRevision(dir: string): Promise<string | undefined> {
  const xml = await readFile(join(dir, "package.xml"), "utf8").catch(() => undefined);
  const part = (tag: string) => first(xml, new RegExp(`<revision>[\\s\\S]*?<${tag}>(\\d+)</${tag}>`));
  const major = part("major");
  return major === undefined ? undefined : [major, part("minor"), part("micro")].filter(Boolean).join(".");
}

/**
 * Versions of QAJitsu and every tool it can use, each marked as needed or not by the project (REQ-GEN-03/AC4).
 * A tool that is missing or does not answer has no version; it is never guessed (REQ-OBS-10/AC4).
 *
 * @param input - QAJitsu and Node.js versions, the project (optional) and the ways to ask the tools.
 */
export async function toolVersions(input: {
  readonly qajitsu: string;
  readonly node: string;
  readonly project?: LoadedProject | undefined;
  readonly exec?: VersionExec;
  readonly playwright?: () => PlaywrightInfo;
  /** File check for installed browser channels (replaced in tests). */
  readonly exists?: (path: string) => boolean;
  /** Ask only the tools the project needs (a run); `qj doctor` asks every tool. */
  readonly neededOnly?: boolean;
  /** The environment, for the QAJitsu image this runs in (replaced in tests). */
  readonly env?: Readonly<Record<string, string | undefined>>;
}): Promise<ToolVersion[]> {
  const run = input.exec ?? execVersion;
  const exec = (needed: boolean): VersionExec =>
    needed || input.neededOnly !== true ? run : () => Promise.resolve(undefined);
  const config = input.project?.config;
  const web = config?.test_types.includes("web") === true;
  const browsers =
    config && web ? new Set(webCombinations(config.web).map((c) => c.browser)) : new Set<string>();
  const docker = Object.values(config?.services ?? {}).some((s) => s.kind !== "process");
  const android = config?.mobile?.android !== undefined;
  const appium = config?.mobile !== undefined && config.mobile.appium.url === undefined;
  const ios = config?.mobile?.ios !== undefined && config.mobile.ios.farm === undefined;
  const dockerServer = first(
    await exec(docker)("docker", ["version", "--format", "{{.Server.Version}}"]),
    /^([\w.+-]+)/,
  );
  const dockerClient = dockerServer === undefined ? await dockerClientVersion(exec(docker)) : undefined;
  const out: ToolVersion[] = [
    { name: "qajitsu", version: input.qajitsu, needed: true },
    ...imageVersion(input.env ?? process.env),
    ...stackImagesVersion(input.env ?? process.env),
    {
      name: "os",
      version: `${
        platform() === "darwin"
          ? `macOS ${first(await exec(true)("sw_vers", ["-productVersion"]), /([\d.]+)/) ?? release()}`
          : `${type()} ${release()}`
      } (${arch()})`,
      needed: true,
    },
    { name: "node", version: input.node, needed: true },
    {
      name: "git",
      version: first(await exec(true)("git", ["--version"]), /git version ([\w.-]+)/),
      needed: true,
      why: "fetching the change",
      install: "install git from https://git-scm.com",
    },
    {
      name: "docker",
      version: dockerServer,
      note: dockerClient === undefined ? undefined : `daemon not running (Docker ${dockerClient} installed)`,
      needed: docker,
      why: "--build with compose services",
      install: "qj setup --only docker",
    },
    {
      name: "compose",
      version: first(await exec(docker)("docker", ["compose", "version", "--short"]), /v?([\d.]+)/),
      needed: docker,
      why: "--build with compose services",
      install: "qj setup --only docker",
    },
  ];
  const pw = (input.playwright ?? playwrightInfo)();
  out.push({ name: "playwright", version: pw.version, needed: web, why: "web tests" });
  for (const b of pw.browsers) {
    const channel = (WEB_CHANNELS as readonly string[]).includes(b.name);
    // A channel nobody uses and nobody installed is not worth a line.
    if (channel && !b.installed && !browsers.has(b.name)) continue;
    const path = channel
      ? channelExecutables(b.name).find((p) => (input.exists ?? existsSync)(p))
      : undefined;
    out.push({
      name: b.name,
      version: channel
        ? path === undefined
          ? undefined
          : first(await exec(browsers.has(b.name))(path, ["--version"]), /(\d+(?:\.\d+){1,3})/)
        : b.installed
          ? b.version
          : undefined,
      needed: browsers.has(b.name),
      why: "web tests",
      install: "qj setup --only browsers",
    });
  }
  out.push({
    name: "java",
    version: first(await exec(android)("java", ["-version"]), /version "([^"]+)"/),
    needed: android,
    why: "Android tests",
    install: "qj setup --only java",
  });
  const sdk = androidSdkRoot(config?.mobile?.android?.sdk_root);
  const platforms = (await readdir(join(sdk, "platforms")).catch(() => [] as string[])).sort();
  const buildTools = (await readdir(join(sdk, "build-tools")).catch(() => [] as string[])).sort();
  out.push({
    name: "android sdk",
    version:
      platforms.length > 0
        ? `${platforms.join(", ")}${buildTools.length > 0 ? `; build-tools ${buildTools.join(", ")}` : ""}`
        : undefined,
    needed: android,
    why: "Android tests",
    install: "qj setup --only android",
  });
  out.push({
    name: "emulator",
    version: await sdkPackageRevision(join(sdk, "emulator")),
    needed: config?.mobile?.android?.emulator !== undefined,
    why: "Android tests on an emulator",
    install: "qj setup --only android",
  });
  const appiumBin =
    config?.mobile?.appium.bin?.includes("/") === true
      ? resolve(input.project?.qaDir ?? ".", config.mobile.appium.bin)
      : (config?.mobile?.appium.bin ?? "appium");
  const appiumHome = config?.mobile?.appium.home;
  const appiumEnv = appiumHome
    ? { APPIUM_HOME: resolve(input.project?.qaDir ?? ".", appiumHome) }
    : undefined;
  out.push({
    name: "appium",
    version: first(await exec(appium)(appiumBin, ["--version"], appiumEnv), /^([\d.]+)/m),
    needed: appium,
    why: "mobile tests",
    install: "qj setup --only appium",
  });
  if (appium) {
    const listed = await exec(appium)(appiumBin, ["driver", "list", "--installed", "--json"], appiumEnv);
    const drivers = ((): Record<string, { version?: string }> => {
      try {
        return JSON.parse(first(listed, /(\{[\s\S]*\})/) ?? "{}") as Record<string, { version?: string }>;
      } catch {
        return {};
      }
    })();
    const wanted = [...(android ? ["uiautomator2"] : []), ...(ios ? ["xcuitest"] : [])];
    for (const d of wanted)
      out.push({
        name: `appium ${d}`,
        version: drivers[d]?.version,
        needed: true,
        why: "mobile tests",
        install: `qj setup --only ${d}`,
      });
  }
  if (platform() === "darwin" || ios)
    out.push({
      name: "xcode",
      version: first(await exec(ios)("xcodebuild", ["-version"]), /Xcode ([\d.]+)/),
      needed: ios,
      why: "iOS tests on this Mac",
      install: "qj setup --only xcode, or use mobile.ios.farm",
    });
  return out;
}

/**
 * The "Versions" section of `qj doctor` (REQ-GEN-03/AC4): ✔ found, ✘ missing and needed (with the install
 * command), · missing and not needed by this project.
 *
 * @param tools - Tool versions.
 * @param reportedAbove - The check that already reported a missing tool, if any (REQ-GEN-08/AC1).
 */
export function formatToolVersions(
  tools: readonly ToolVersion[],
  reportedAbove: (tool: string) => string | undefined = () => undefined,
): string {
  const width = Math.max(...tools.map((t) => t.name.length));
  return [
    "Versions:",
    ...tools.map((t) => {
      const name = t.name.padEnd(width);
      if (t.version !== undefined) return `  ✔ ${name}  ${t.version}`;
      if (t.note !== undefined) return `  ${t.needed ? "✘" : "·"} ${name}  ${t.note}`;
      const above = t.needed ? reportedAbove(t.name) : undefined;
      // REQ-GEN-08/AC1: a missing tool a check already reported is not repeated with its install command.
      if (above !== undefined) return `  ✘ ${name}  not found (see ${above} above)`;
      if (t.needed)
        return `  ✘ ${name}  not found (needed for ${t.why ?? "this project"})${t.install ? `; install: ${t.install}` : ""}`;
      return `  · ${name}  not found (not needed by this project)`;
    }),
  ].join("\n");
}

/**
 * The QAJitsu image this runs in (REQ-GEN-09/AC4), from `QAJITSU_IMAGE` (set by the image) and
 * `QAJITSU_IMAGE_DIGEST` (given by whoever starts the container): by digest, marked as declared, or a line saying the
 * digest was not given. Nothing inside a container can check its own digest, so the record says who stated it; a tag
 * alone is never recorded as the image, since it can point at another image tomorrow. An image built `FROM` this one
 * inherits `QAJITSU_IMAGE` and should set its own.
 *
 * @param env - The environment.
 * @returns The `qajitsu image` line, or none outside the image.
 */
export function imageVersion(env: Readonly<Record<string, string | undefined>>): ToolVersion[] {
  const ref = env["QAJITSU_IMAGE"];
  if (ref === undefined || ref === "") return [];
  const digest = env["QAJITSU_IMAGE_DIGEST"] ?? "";
  const repository = ref.replace(/[:@][^/]*$/, "");
  return [
    {
      name: "qajitsu image",
      version: /^sha256:[0-9a-f]{64}$/.test(digest)
        ? `${repository}@${digest} (declared when the container was started, not verified)`
        : `${ref} (digest not given: run with -e QAJITSU_IMAGE_DIGEST)`,
      needed: true,
    },
  ];
}

/**
 * The stack's other images (REQ-GEN-10/AC4), from `QAJITSU_STACK_IMAGES` that `qajitsu stack init` writes into the
 * stack: by digest, marked as declared like the QAJitsu image, or marked as not pinned.
 *
 * @param env - The environment.
 * @returns The `stack images` line, or none outside a stack.
 */
export function stackImagesVersion(env: Readonly<Record<string, string | undefined>>): ToolVersion[] {
  const images = env["QAJITSU_STACK_IMAGES"];
  if (images === undefined || images === "") return [];
  const pinned = images.split(",").every((i) => /^[\w./:-]+@sha256:[0-9a-f]{64}$/.test(i));
  return [
    {
      name: "stack images",
      version: pinned
        ? `${images} (declared when the stack was written, not verified)`
        : "set, but not every image is pinned by digest (not recorded)",
      needed: true,
    },
  ];
}

/** `{ name: version }` of the tools, `unknown` for one that did not report a version (REQ-OBS-10/AC4). */
export function versionRecord(tools: readonly ToolVersion[]): Record<string, string> {
  return Object.fromEntries(tools.map((t) => [t.name, t.version ?? "unknown"]));
}

/** Version of the installed QAJitsu CLI, from its package.json (src/ and dist/ are both one level below it). */
export function qajitsuVersion(): string {
  try {
    return (
      (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string })
        .version ?? "unknown"
    );
  } catch {
    return "unknown";
  }
}

/**
 * The versions a run records (REQ-OBS-10/AC1): QAJitsu, the operating system, Node.js and git; every tool the
 * project needs (Playwright and its browsers for web tests, Docker and Compose for compose services, Java, the
 * Android SDK, emulator, Appium and its driver for mobile tests); and the model of each agent role. A version that
 * cannot be read is `unknown` (AC4).
 */
export async function runVersions(
  project: LoadedProject,
  options: {
    readonly exec?: VersionExec | undefined;
    readonly playwright?: (() => PlaywrightInfo) | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    /** Asks each Ollama provider for the digests of its models (REQ-GEN-10/AC4); without it none are recorded. */
    readonly fetch?: typeof globalThis.fetch | undefined;
  },
): Promise<Record<string, string>> {
  const tools = await toolVersions({
    ...(options.env ? { env: options.env } : {}),
    qajitsu: qajitsuVersion(),
    node: process.version,
    project,
    neededOnly: true,
    ...(options.exec ? { exec: options.exec } : {}),
    ...(options.playwright ? { playwright: options.playwright } : {}),
  });
  const always = new Set(["qajitsu", "os", "node", "git"]);
  return {
    ...versionRecord(tools.filter((t) => always.has(t.name) || t.needed)),
    ...Object.fromEntries(
      Object.entries(project.config.models.roles).map(([role, model]) => [`model ${role}`, model]),
    ),
    ...(options.fetch ? await modelDigests(project, options.fetch) : {}),
  };
}

/**
 * `model <role> digest` for every role whose model an Ollama provider serves (REQ-GEN-10/AC4): the digest Ollama
 * lists for it, or `unknown` when Ollama does not answer or does not hold it.
 */
async function modelDigests(
  project: LoadedProject,
  fetch: typeof globalThis.fetch,
): Promise<Record<string, string>> {
  const { providers, roles } = project.config.models;
  const listed = new Map<string, Promise<readonly { name: string; digest: string }[] | undefined>>();
  const out: Record<string, string> = {};
  for (const [role, ref] of Object.entries(roles)) {
    const slash = ref.indexOf("/");
    const provider = providers[ref.slice(0, slash)];
    if (provider?.type !== "ollama") continue;
    const base = provider.base_url ?? "http://localhost:11434";
    if (!listed.has(base))
      listed.set(
        base,
        // The provider's own host, asked once and briefly: an Ollama that does not answer in 3 s is recorded as unknown.
        ollamaTags(base, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(3000) })).catch(
          () => undefined,
        ),
      );
    const name = ref.slice(slash + 1);
    const tagged = /:[\w.-]+$/.test(name) ? name : `${name}:latest`;
    out[`model ${role} digest`] =
      (await listed.get(base))?.find((m) => m.name === tagged)?.digest ?? "unknown";
  }
  return out;
}
