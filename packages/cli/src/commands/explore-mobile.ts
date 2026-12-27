import type { BrowserFactory } from "@qajitsu/adapter-runner-api";
import { ConfigError, type ExploreSession } from "@qajitsu/core";
import type { RuntimePorts } from "../adapters.js";
import type { ModelPorts, RunSession } from "../session.js";
import { codeHostsOf } from "./code-hosts.js";
import { prepareMobile } from "./mobile.js";
import type { RunPorts } from "./run.js";
import { MAX_HOLD_MS } from "./step-control.js";

/** The device and app of a mobile session, ready to explore (REQ-EXEC-70/AC1). */
export interface ExploreDevice {
  readonly factory: BrowserFactory;
  readonly mobile: NonNullable<ExploreSession["mobile"]>;
  /** Base of the app's deep links, when the project configures a scheme. */
  readonly deepLinkBase?: string;
  readonly stop: () => Promise<void>;
}

/**
 * Checks the options that only make sense together (REQ-EXEC-70/AC6), before anything starts.
 *
 * @throws {ConfigError} `OPTION_INVALID`.
 */
export function checkMobileOptions(options: {
  readonly mobile?: boolean | undefined;
  readonly build?: boolean | undefined;
  readonly cli?: string | undefined;
}): void {
  if (options.mobile === true && options.cli !== undefined)
    throw new ConfigError("OPTION_INVALID", "--mobile and --cli are two different sessions; choose one.", {});
  if (options.build === true && options.mobile !== true)
    throw new ConfigError(
      "OPTION_INVALID",
      "--build builds the mobile app from the analysed branch; use it with --mobile.",
      {},
    );
}

/**
 * Prepares the project's first device and its app for an exploratory session: the same emulator, connected device or
 * farm as mobile cases, with a recording for the whole session and a connection that outlives a thinking model and a
 * person's pause.
 *
 * @param session - The run's session.
 * @param baseUrl - The environment the app talks to.
 * @param ports - Fetch, environment and clock; the device can be replaced in tests.
 * @param options - Whether the branch's app may be built, a visible emulator, the time box.
 * @returns The device, or the reason there is none.
 */
export async function openExploreDevice(
  session: RunSession,
  baseUrl: string,
  ports: RuntimePorts & ModelPorts & RunPorts,
  options: { readonly allowBuild: boolean; readonly headed: boolean; readonly minutes: number },
): Promise<ExploreDevice | { readonly reason: string }> {
  const config = session.project.config.mobile;
  const app = config?.android?.app_id ?? config?.ios?.bundle_id;
  if (!config || app === undefined)
    return { reason: "a mobile session needs the mobile section in .qa/qa.project.yaml" };
  const longestS = options.minutes * 60 + MAX_HOLD_MS / 1000;
  const device = await (ports.mobileDevice?.() ??
    prepareMobile(session, baseUrl, await codeHostsOf(session, ports), ports.env["APPIUM_HOME"], {
      allowBuild: options.allowBuild,
      headed: options.headed,
      fetch: ports.fetch,
      longSession: { recordingLimitS: longestS, idleTimeoutS: longestS },
    }));
  if (!device.ok) return { reason: device.reason };
  const factory = device.factories[0];
  if (!factory) {
    await device.stop();
    return { reason: "no device started" };
  }
  // What prepareMobile recorded about the app (REQ-EXEC-23/AC2).
  const tested = (session.ws.record.data["app"] ?? {}) as { version?: unknown; sha256?: unknown };
  const scheme = config.android ? config.android.deep_link_scheme : config.ios?.deep_link_scheme;
  return {
    factory,
    mobile: {
      platform: config.android ? "android" : "ios",
      device: device.names?.[0] ?? "device",
      app,
      ...(typeof tested.version === "string" ? { version: tested.version } : {}),
      ...(typeof tested.sha256 === "string" ? { sha256: tested.sha256 } : {}),
    },
    ...(scheme === undefined ? {} : { deepLinkBase: baseUrl }),
    stop: () => device.stop(),
  };
}
