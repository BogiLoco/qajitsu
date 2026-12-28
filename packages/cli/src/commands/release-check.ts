import { copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  AdapterError,
  ConfigError,
  QajitsuError,
  mobileDevices,
  resolveWorkspaceRoot,
  type ReleaseAppConfig,
} from "@qajitsu/core";
import type * as MobilePlugin from "@qajitsu/adapter-runner-mobile";
import { RELEASE_CHECK_SCOPE, renderReleaseCheckMarkdown, type ReleaseCheckModel } from "@qajitsu/report";
import { createMasker, type Masker } from "@qajitsu/steps";
import { androidSdkRoot } from "@qajitsu/toolchain";
import { checkRelease, releaseVerdict, type ReleaseFacts } from "@qajitsu/verifier";
import { createCliSecretResolver, type RuntimePorts } from "../adapters.js";
import { loadProject, type LoadedProject } from "../project.js";
import { registerConfiguredSecrets } from "../session.js";
import type { CommandIO } from "./fetch.js";
import { androidBuildTool, downloadApp, fileSha256, insideWorktree, runBuild } from "./mobile.js";
import { pluginLoader } from "./plugin.js";
import {
  adbPath,
  openLink,
  readPackageFacts,
  releaseExec,
  tryStart,
  type ReleaseExec,
} from "./release-facts.js";
import { checkoutRepo } from "./repo-checkout.js";

/** Options of `qajitsu release-check`. */
export interface ReleaseCheckOptions {
  /** Build the release from a clean checkout; it runs the repository's code on this machine. */
  readonly build?: boolean | undefined;
  /** A ready file instead of `mobile.android.release.app`. */
  readonly apk?: string | undefined;
  /** Branch, tag, commit or `@working-tree` to build (default: the repository's `default_ref`). */
  readonly ref?: string | undefined;
}

/** Parts of the release check replaced in tests. */
export interface ReleaseCheckPorts {
  readonly releaseExec?: ReleaseExec;
  readonly releaseEmulator?: () => Promise<{ readonly serial: string; stop(): Promise<void> }>;
  readonly sleep?: (ms: number) => Promise<void>;
}

type Ports = RuntimePorts & ReleaseCheckPorts;
type BuildApp = Extract<ReleaseAppConfig["app"], { source: "build" }>;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The file to check, where it comes from and whether it builds; no file when the build failed. */
interface Subject {
  readonly apk?: string;
  readonly source: string;
  readonly cleanBuild: ReleaseFacts["cleanBuild"];
}

/** Builds the release from a clean checkout and keeps the file in the report folder (REQ-VER-26/AC1). */
async function buildRelease(
  app: BuildApp,
  ref: string | undefined,
  outDir: string,
  project: LoadedProject,
  ports: Ports,
  masker: Masker,
): Promise<Subject> {
  const work = join(outDir, "work");
  await mkdir(work, { recursive: true, mode: 0o700 });
  const checkout = await checkoutRepo(project, ports, masker, { alias: app.repo, ref, target: work });
  const source = `build of ${checkout.label}${ref === "@working-tree" ? " (a frozen working tree, not a commit)" : ""}`;
  try {
    const secret = createCliSecretResolver(project, ports, masker);
    // A daemon would outlive the build and keep its throwaway home open.
    const env: Record<string, string> = { GRADLE_OPTS: "-Dorg.gradle.daemon=false" };
    for (const [name, value] of Object.entries(app.env ?? {}))
      env[name] = value.startsWith("secret://") ? await secret(value) : value;
    const [cmd = "", ...args] = app.command;
    try {
      await runBuild(
        cmd === "node" ? process.execPath : cmd,
        args,
        checkout.dir,
        join(work, "home"),
        project.config.mobile?.android?.sdk_root,
        env,
      );
      const built = await insideWorktree(checkout.dir, join(checkout.dir, app.output));
      const apk = join(outDir, basename(app.output));
      await copyFile(built, apk);
      return { apk, source, cleanBuild: { value: { ok: true, detail: source } } };
    } catch (error) {
      return { source, cleanBuild: { value: { ok: false, detail: message(error) } } };
    }
  } finally {
    await checkout.done();
    await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

/** The file named by `--apk` or the configuration, or a build of it. */
async function subjectOf(
  options: ReleaseCheckOptions,
  release: ReleaseAppConfig | undefined,
  cwd: string,
  outDir: string,
  project: LoadedProject,
  ports: Ports,
  masker: Masker,
): Promise<Subject> {
  const given = async (file: string): Promise<Subject> => {
    const isFile = await stat(file).then(
      (s) => s.isFile(),
      () => false,
    );
    if (!isFile) throw new AdapterError("APP_NOT_FOUND", `App file ${file} not found.`, {});
    return {
      apk: file,
      source: "a ready file",
      cleanBuild: { unknown: "a ready file was given; nobody saw it being built" },
    };
  };
  if (options.apk !== undefined) return given(resolve(cwd, options.apk));
  const app = release?.app;
  if (app === undefined)
    throw new ConfigError(
      "RELEASE_APP_REQUIRED",
      "Nothing to check: describe the release in mobile.android.release or give a file with --apk.",
      {},
    );
  if (app.source === "file")
    return given(isAbsolute(app.path) ? app.path : join(project.projectDir, app.path));
  if (app.source === "url") {
    const file = await downloadApp(app, project.config, ports.fetch, outDir);
    return { ...(await given(file)), source: `download from ${new URL(app.url).origin}` };
  }
  if (options.build !== true)
    throw new ConfigError(
      "RELEASE_BUILD_NOT_ALLOWED",
      "The release is built from the repository only with --build (it runs the repository's code on this machine). Or give a ready file with --apk.",
      {},
    );
  return buildRelease(app, options.ref, outDir, project, ports, masker);
}

/** Starts an emulator, tries the app on it and stops the emulator (REQ-VER-26/AC3). */
async function startOnEmulator(
  project: LoadedProject,
  ports: Ports,
  exec: ReleaseExec,
  app: { readonly apk: string; readonly appId: string; readonly activity: string | undefined },
  outDir: string,
  masker: Masker,
): Promise<ReleaseFacts["start"]> {
  const { mobile } = project.config;
  const device = mobile ? mobileDevices(mobile)[0] : undefined;
  const sdkRoot = androidSdkRoot(mobile?.android?.sdk_root);
  const boot =
    ports.releaseEmulator ??
    (async () => {
      if (device?.kind !== "emulator")
        throw new ConfigError("EMULATOR_REQUIRED", "it needs mobile.android.emulator", {});
      const { startAndroidEmulator } = await pluginLoader(ports).load<typeof MobilePlugin>("runner-mobile");
      return startAndroidEmulator({
        sdkRoot,
        avd: device.profile.avd,
        systemImage: device.profile.system_image,
        ...(device.profile.device ? { deviceProfile: device.profile.device } : {}),
        headless: device.profile.headless,
        bootTimeoutMs: device.profile.boot_timeout_s * 1000,
        // Nothing of the release stays on the emulator the tests use.
        readOnly: true,
      });
    });
  let emulator;
  try {
    emulator = await boot();
  } catch (error) {
    return { unknown: `no emulator: ${message(error)}` };
  }
  try {
    const { serial } = emulator;
    const { start, crashLog } = await tryStart({
      adb: (args) => exec(adbPath(sdkRoot), ["-s", serial, ...args]),
      ...app,
      seconds: mobile?.android?.release?.start_s ?? 10,
      sleep: ports.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
      screenshot: join(outDir, "start.png"),
    });
    if (crashLog !== undefined) await writeFile(join(outDir, "crash.log"), masker.maskText(crashLog));
    return start;
  } finally {
    await emulator.stop();
  }
}

/** Everything the check reads; without a file only the links can be checked. */
async function collectFacts(
  subject: Subject,
  project: LoadedProject,
  ports: Ports,
  outDir: string,
  masker: Masker,
): Promise<{ readonly facts: ReleaseFacts; readonly version?: string | undefined }> {
  const android = project.config.mobile?.android;
  const release = android?.release;
  const links = new Map(
    await Promise.all(
      (release?.links ?? []).map(
        async (l) => [l, await openLink(l, project.config.environments.allowlist, ports.fetch)] as const,
      ),
    ),
  );
  const { apk, cleanBuild } = subject;
  if (apk === undefined) {
    const none = { unknown: "there is no file: the build failed" };
    return {
      facts: {
        cleanBuild,
        signers: none,
        appId: none,
        debuggable: none,
        permissions: none,
        backup: none,
        addresses: none,
        start: none,
        links,
      },
    };
  }
  const exec = ports.releaseExec ?? releaseExec;
  const sdkRoot = androidSdkRoot(android?.sdk_root);
  const { version, activity, ...pkg } = await readPackageFacts({
    apk,
    aapt2: await androidBuildTool(sdkRoot, "aapt2"),
    apksigner: await androidBuildTool(sdkRoot, "apksigner"),
    exec,
    appId: android?.app_id ?? "",
    addresses: [...(release?.server ? [new URL(release.server).origin] : []), ...forbidden(release)],
  });
  const appId = "value" in pkg.appId ? pkg.appId.value.actual : "";
  const start = await startOnEmulator(project, ports, exec, { apk, appId, activity }, outDir, masker);
  return { facts: { cleanBuild, ...pkg, start, links }, version };
}

const forbidden = (release: ReleaseAppConfig | undefined): readonly string[] =>
  release?.forbidden_addresses ?? ["10.0.2.2", "10.0.3.2"];

/**
 * `qajitsu release-check [--build] [--apk <file>] [--ref <ref>]`: checks the package of a mobile release without a model
 * (REQ-VER-26): builds from a clean checkout, signature, permissions, addresses, backup, start on an emulator, links.
 * The verdict is computed by the verifier; what could not be checked is never READY.
 *
 * @returns 0 READY, 1 NOT READY, 2 INCOMPLETE, 3 on errors.
 */
export async function runReleaseCheck(
  options: ReleaseCheckOptions,
  io: CommandIO,
  ports: Ports,
): Promise<number> {
  const masker = ports.masker ?? createMasker();
  try {
    const project = await loadProject(io.cwd, ports.project);
    const android = project.config.mobile?.android;
    if (!android)
      throw new ConfigError(
        "MOBILE_REQUIRED",
        "qj release-check needs mobile.android in .qa/qa.project.yaml.",
        {},
      );
    if (options.ref !== undefined && (options.apk !== undefined || android.release?.app.source !== "build"))
      throw new ConfigError("REF_WITHOUT_BUILD", "--ref chooses what to build; a ready file has no ref.", {});
    await registerConfiguredSecrets(project, createCliSecretResolver(project, ports, masker));
    const now = ports.now();
    const exports = project.project
      ? project.project.paths.exports
      : join(
          resolveWorkspaceRoot({
            configured: project.config.workspace.root,
            home: ports.home,
            cwd: project.qaDir,
          }),
          "exports",
        );
    const outDir = join(exports, "release-check", now.toISOString().replace(/[-:]/g, "").slice(0, 15));
    await mkdir(outDir, { recursive: true });

    const { release } = android;
    const subject = await subjectOf(options, release, io.cwd, outDir, project, ports, masker);
    // Hashed before anything opens it, so the report names the file that was checked.
    const sha256 = await fileSha256(subject.apk);
    const { facts, version } = await collectFacts(subject, project, ports, outDir, masker);
    if ((await fileSha256(subject.apk)) !== sha256)
      throw new AdapterError(
        "APP_CHANGED",
        "The app file changed while it was checked; run the check again.",
        {},
      );
    const checks = checkRelease(facts, {
      server: release?.server === undefined ? undefined : new URL(release.server).origin,
      forbiddenAddresses: forbidden(release),
      permissions: release?.permissions,
      backup: release?.backup,
      links: release?.links,
    });
    const model: ReleaseCheckModel = {
      date: now.toISOString().slice(0, 16).replace("T", " "),
      verdict: releaseVerdict(checks),
      ...(subject.apk !== undefined && sha256 !== undefined
        ? { file: { name: basename(subject.apk), sha256, version } }
        : {}),
      source: subject.source,
      checks,
    };
    const markdown = masker.maskText(renderReleaseCheckMarkdown(model));
    await writeFile(join(outDir, "release-check.md"), markdown);
    const json = masker.maskJson({
      schema: 1,
      kind: "qajitsu-release-check",
      ...model,
      scope: RELEASE_CHECK_SCOPE,
    });
    await writeFile(join(outDir, "release-check.json"), `${JSON.stringify(json, null, 2)}\n`);
    io.write(`${markdown}\nReport: ${join(outDir, "release-check.md")}\n`);
    return { READY: 0, "NOT READY": 1, INCOMPLETE: 2 }[model.verdict];
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(masker.maskText(`Error${code}: ${message(error)}\n`));
    return 3;
  }
}
