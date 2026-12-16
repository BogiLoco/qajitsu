import { execFile } from "node:child_process";
import { access, readFile, readdir, stat } from "node:fs/promises";
import { devNull, platform } from "node:os";
import { join, resolve } from "node:path";
import { androidSdkRoot } from "@qajitsu/toolchain";
import { createMasker } from "@qajitsu/steps";
import { parse } from "yaml";
import { buildAdapters, createCliSecretResolver, type RuntimePorts } from "./adapters.js";
import { secretFileCheck, type DoctorCheck } from "./doctor.js";
import { createCliLogger } from "./logger.js";
import type { LoadedProject } from "./project.js";
import { dockerClientVersion } from "./versions.js";
import { workflowChecks, workflowFor } from "./commands/workflow.js";

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

const run = (cmd: string, args: readonly string[]): Promise<string | undefined> =>
  new Promise((done) => {
    execFile(cmd, [...args], { timeout: 15_000 }, (e, out) => {
      done(e ? undefined : out.trim());
    });
  });

/** Every `secret://` reference in a parsed YAML value. */
const secretRefs = (value: unknown, out = new Set<string>()): Set<string> => {
  if (typeof value === "string" && value.startsWith("secret://")) out.add(value);
  else if (Array.isArray(value)) for (const v of value) secretRefs(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) secretRefs(v, out);
  return out;
};

/**
 * Project checks of `qajitsu doctor` (REQ-GEN-03/AC2): secrets resolvable (names only), Docker for
 * `--build`, Android SDK, emulator image and Appium for mobile, iOS availability, and with `online`
 * access to Jira and every code host.
 *
 * @param project - Loaded project.
 * @param ports - Runtime ports (environment, fetch, git).
 * @param options - `online` makes real requests to Jira and the code hosts.
 */
export async function projectChecks(
  project: LoadedProject,
  ports: RuntimePorts,
  options: { readonly online: boolean },
): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const masker = ports.masker ?? createMasker();
  const resolveSecret = createCliSecretResolver(project, ports, masker);
  const refs = secretRefs(project.config);
  for (const f of (await readdir(join(project.qaDir, "envs")).catch(() => [])).filter((x) =>
    /\.ya?ml$/.test(x),
  ))
    secretRefs(parse(await readFile(join(project.qaDir, "envs", f), "utf8")) as unknown, refs);
  const missing: string[] = [];
  for (const ref of refs)
    if (
      !(await resolveSecret(ref).then(
        () => true,
        () => false,
      ))
    )
      missing.push(ref);
  checks.push({
    name: "secrets",
    ok: missing.length === 0,
    detail:
      missing.length === 0
        ? `${String(refs.size)} reference(s) resolve`
        : `cannot resolve ${missing.join(", ")}`,
  });

  // REQ-LLM-16/AC2: a provider allowed plain http to another machine is said, every time.
  for (const [name, provider] of Object.entries(project.config.models.providers))
    if (provider.insecure_http === true && provider.base_url?.startsWith("http://") === true)
      checks.push({
        name: `model provider ${name}`,
        ok: true,
        warning: true,
        detail: `plain http to ${provider.base_url} (insecure_http: true): its key, tickets and code travel unencrypted`,
      });

  // REQ-GEN-08/AC3: the file the env secret provider reads must not be readable by others.
  const envFile = join(project.projectDir, ".env.local");
  const envStat = await stat(envFile).catch(() => undefined);
  const exposed = envStat
    ? secretFileCheck({ path: envFile, mode: envStat.mode, platform: platform() })
    : undefined;
  if (exposed) checks.push(exposed);

  const services = Object.values(project.config.services);
  if (services.some((s) => s.kind !== "process")) {
    // Through the same port as every other tool's version (replaced in tests), so doctor and init see one machine.
    const version = await (ports.versionExec ?? run)("docker", [
      "version",
      "--format",
      "{{.Server.Version}}",
    ]);
    const client = version ? undefined : await dockerClientVersion(ports.versionExec ?? run);
    checks.push({
      name: "docker",
      ok: version !== undefined,
      detail: version
        ? `Docker ${version}`
        : client
          ? `Docker ${client} is installed but its daemon is not running (needed by --build); start Docker`
          : "docker is not available (needed by --build); qj setup installs it",
    });
  }

  const mobile = project.config.mobile;
  // Without a mobile section nothing can start a device: every mobile case would end BLOCKED.
  if (project.config.test_types.includes("mobile") && !mobile)
    checks.push({
      name: "mobile",
      ok: false,
      detail:
        "test_types lists mobile but .qa/qa.project.yaml has no mobile section; mobile cases would be BLOCKED (add mobile.android or mobile.ios, or remove mobile from test_types)",
    });
  if (mobile?.android) {
    const sdk = androidSdkRoot(mobile.android.sdk_root);
    const tools = [join(sdk, "platform-tools", "adb"), join(sdk, "emulator", "emulator")];
    const image = mobile.android.emulator?.system_image.split(";").slice(1);
    const missingTools = [
      ...(await Promise.all(tools.map(async (t) => ((await exists(t)) ? undefined : t)))).filter(
        (t): t is string => t !== undefined,
      ),
      ...(image && !(await exists(join(sdk, "system-images", ...image)))
        ? [mobile.android.emulator?.system_image ?? ""]
        : []),
    ];
    checks.push({
      name: "android",
      ok: missingTools.length === 0,
      detail:
        missingTools.length === 0
          ? `SDK ${sdk}`
          : `missing ${missingTools.join(", ")}; install: qj setup --only android`,
    });
  }
  if (mobile && !mobile.appium.url) {
    const bin =
      mobile.appium.bin?.includes("/") === true
        ? resolve(project.qaDir, mobile.appium.bin)
        : (mobile.appium.bin ?? "appium");
    const version = await run(bin, ["--version"]);
    checks.push({
      name: "appium",
      ok: version !== undefined,
      detail: version
        ? `Appium ${version}`
        : `${bin} not found; install: qj setup --only ${[
            "appium",
            ...(mobile.android ? ["uiautomator2"] : []),
            ...(mobile.ios && !mobile.ios.farm ? ["xcuitest"] : []),
          ].join(",")}`,
    });
  }
  if (mobile?.ios && !mobile.ios.farm)
    checks.push({
      name: "ios",
      ok: platform() === "darwin" && (await run("xcrun", ["simctl", "help"])) !== undefined,
      detail: "local iOS needs macOS with Xcode; or configure mobile.ios.farm",
    });

  if (options.online) {
    const logger = createCliLogger({ file: devNull, mask: (v) => masker.maskJson(v) });
    const { ticketSource, codeHosts } = await buildAdapters(
      project,
      {
        fetch: ports.fetch,
        logger,
        now: ports.now,
        resolveSecret,
        registerSecret: (v) => {
          masker.register(v);
        },
      },
      ports,
    );
    const jira = (await ticketSource.check?.()) ?? { ok: true, detail: "no check available" };
    checks.push({ name: "jira", ...jira });
    for (const [alias, host] of Object.entries(codeHosts)) {
      const r = (await host.check?.()) ?? { ok: true, detail: "no check available" };
      checks.push({ name: `code host ${alias}`, ...r });
    }
  }
  // REQ-FLOW-02/AC2: mapped statuses exist and the account may move tickets (file tickets need no network).
  if (project.config.workflow && (options.online || project.config.jira.type === "file")) {
    const workflow = workflowFor(project, {
      fetch: ports.fetch,
      now: ports.now,
      logger: createCliLogger({ file: devNull, mask: (v) => masker.maskJson(v) }),
      resolveSecret,
      registerSecret: (v) => {
        masker.register(v);
      },
    });
    if (workflow) checks.push(...(await workflowChecks(project, workflow)));
  }
  return checks.map((c) => ({ ...c, detail: masker.maskText(c.detail) }));
}
