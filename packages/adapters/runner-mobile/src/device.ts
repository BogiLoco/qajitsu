import type { AttemptInput, BrowserFactory, BrowserSession } from "@qajitsu/adapter-runner-api";
import {
  createMasker,
  pngDimensions,
  type EvidenceItem,
  type UiDriver,
  type UiProperty,
  planGesture,
} from "@qajitsu/steps";
import { applyDeviceSetup, needsDeviceSetup, type CopiedFile } from "./device-setup.js";
import { createConditions, putBack, type Adb } from "./conditions.js";
import { pageSourceControls } from "./controls.js";
import { pageSourceElements } from "./page-source.js";

/** The part of a WebdriverIO element the driver uses. */
export interface AppiumElement {
  click(): Promise<unknown>;
  setValue(value: string): Promise<unknown>;
  isDisplayed(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  getAttribute(name: string): Promise<string | null>;
  getText(): Promise<string>;
  waitForDisplayed(options: { timeout?: number; reverse?: boolean }): Promise<unknown>;
  /** Position and size on the screen, for marking a failed element (REQ-EVD-08). */
  isExisting?(): Promise<boolean>;
  getLocation?(): Promise<{ x: number; y: number }>;
  getSize?(): Promise<{ width: number; height: number }>;
}

/** The part of a WebdriverIO session the driver uses (an Appium session in production). */
export interface AppiumClient {
  $(selector: string): Promise<AppiumElement>;
  back(): Promise<unknown>;
  execute(script: string, ...args: unknown[]): Promise<unknown>;
  keys(value: string | string[]): Promise<unknown>;
  getPageSource(): Promise<string>;
  /** Writes a base64 file on the device, for a case's files (REQ-EXEC-69/AC1). */
  pushFile?(path: string, data: string): Promise<unknown>;
  takeScreenshot(): Promise<string>;
  /** Screen size in the units of element rectangles (points on iOS), to scale them to screenshot pixels. */
  getWindowSize?(): Promise<{ width: number; height: number }>;
  /** W3C pointer actions, for touch gestures (REQ-EXEC-41). */
  performActions?(actions: readonly Record<string, unknown>[]): Promise<unknown>;
  releaseActions?(): Promise<unknown>;
  startRecordingScreen(options?: { timeLimit: string }): Promise<unknown>;
  stopRecordingScreen(): Promise<string>;
  getLogs(type: string): Promise<unknown[]>;
  deleteSession(): Promise<unknown>;
}

/** Settings of the mobile runner (REQ-EXEC-06, REQ-EVD-03). */
export interface MobileRunnerOptions {
  readonly platform: "android" | "ios";
  /** Opens a session on the Appium server (or a device farm hub) with these capabilities. */
  readonly connect: (capabilities: Record<string, unknown>) => Promise<AppiumClient>;
  /** W3C capabilities: app, device, automation name; secrets never go here (invariant 8). */
  readonly capabilities: Readonly<Record<string, unknown>>;
  /** Screen recording per case (REQ-EVD-03/AC2). */
  readonly recording?: "retain-on-failure" | "always" | "off";
  /** Longest recording in seconds (default: Appium's 3 minutes; Android records at most 30), for long sessions. */
  readonly recordingLimitS?: number | undefined;
  /** URL scheme of the app's deep links; `ui.goto("/cart")` opens `<scheme>://cart`. */
  readonly deepLinkScheme?: string | undefined;
  /** Android package or iOS bundle id, for deep links. */
  readonly appId?: string | undefined;
  readonly actionTimeoutMs?: number;
  /** Wait between checks that the app is back in front, in ms (default 250). */
  readonly pollMs?: number;
  /** Reads a file of the project's `.qa/fixtures/`, for a case's files on the device (REQ-EXEC-69/AC1). */
  readonly fixture?: ((path: string) => Promise<Uint8Array>) | undefined;
  /**
   * `adb` on this device, only for an emulator QAJitsu started (REQ-EXEC-71/AC7): conditions that change the whole phone
   * are refused without it.
   */
  readonly adb?: Adb | undefined;
  /** The app version a case with `update_app` starts on (REQ-EXEC-71/AC5). */
  readonly previousApp?: string | undefined;
  readonly bootTimeoutMs?: number | undefined;
  /** Clock and waiting of the conditions of the phone (replaced in tests). */
  readonly now?: (() => number) | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  /** Extra values to mask in device logs, page source and errors (device farm credentials). */
  readonly secrets?: readonly string[];
}

/** A Java regular expression matching exactly this text. */
const javaRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Maps a spec selector to an Appium locator (REQ-EXEC-21/AC2+AC3): `testid:` is the accessibility id, and on Android
 * also the resource id (`<package>:id/<id>` or `<id>`), so apps with only resource ids work; `label:` is the
 * accessibility id or label, `text:` the visible text, `id:` the resource id (iOS: the identifier) and `xpath:` an XPath
 * of the page source, the last resort. `role:` and `css:` do not exist in native apps.
 *
 * @throws {Error} For selector kinds a native app cannot resolve.
 */
export function appiumLocator(selector: string, platform: "android" | "ios"): string {
  const colon = selector.indexOf(":");
  const kind = selector.slice(0, colon);
  const value = selector.slice(colon + 1);
  const quoted = JSON.stringify(value);
  switch (kind) {
    case "testid":
      // Android: content-desc, or the resource id with or without its package (XPath 1.0 of UiAutomator2).
      return platform === "android" && !value.includes('"')
        ? `//*[@content-desc="${value}" or @resource-id="${value}" or substring(@resource-id, string-length(@resource-id) - ${String(value.length + 4)} + 1) = ":id/${value}"]`
        : `~${value}`;
    case "label":
      return `~${value}`;
    case "id":
      return platform === "android"
        ? `android=new UiSelector().resourceIdMatches(${JSON.stringify(value.includes(":id/") ? javaRegex(value) : `.*:id/${javaRegex(value)}`)})`
        : `~${value}`;
    case "xpath":
      return value;
    case "text":
      if (platform === "ios") return `-ios predicate string:label == ${quoted} OR value == ${quoted}`;
      // REQ-EXEC-68/AC1: Flutter leaves `text` empty and joins a card's texts in content-desc with line breaks, so
      // the text is the whole content-desc or one of its lines. XPath 1.0 has no escapes: a quote keeps UiSelector.
      return value.includes('"') || value.includes("\n")
        ? `android=new UiSelector().text(${quoted})`
        : `//*[@text="${value}" or contains(concat("\n", @content-desc, "\n"), "\n${value}\n")]`;
    default:
      throw new Error(
        `Selector '${selector.slice(0, 60)}' is not supported in native apps: use testid:, label:, text:, id: or xpath:`,
      );
  }
}

/** Apps that may be in front of the app under test: the system's own permission dialogs (REQ-EXEC-70/AC5). */
const SYSTEM_DIALOG = /\.(permissioncontroller|packageinstaller)$/;

/** The package or bundle id in front; undefined when the device does not say. */
const appInFront = async (c: AppiumClient, platform: "android" | "ios"): Promise<string | undefined> => {
  const answer = await c
    .execute(platform === "android" ? "mobile: getCurrentPackage" : "mobile: activeAppInfo")
    .catch(() => undefined);
  const id = platform === "android" ? answer : (answer as { bundleId?: unknown } | undefined)?.bundleId;
  return typeof id === "string" && id !== "" ? id : undefined;
};

/** Visible texts of an Appium page source (Android `text`/`content-desc`, iOS `label`/`value`). */
export function sourceTexts(source: string): string {
  const texts = [...source.matchAll(/\s(?:text|content-desc|label|value)="([^"]*)"/g)]
    .map((m) =>
      (m[1] ?? "")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">"),
    )
    .filter((t) => t.trim() !== "");
  return [...new Set(texts)].join("\n");
}

/** A text as an attribute of the page source holds it. */
const xmlText = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const base64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64"));

/**
 * Creates the device session factory for mobile cases (REQ-EXEC-06): the trusted parent drives the app
 * through Appium exactly as it drives a browser for web cases (ADR-0004); the sandboxed spec only sends
 * `ui.*` operations. Evidence: a screenshot after every step comes from the steps runtime; this adds a
 * screen recording, device logs and, on failure, the page source (REQ-EVD-03).
 *
 * @param options - Platform, Appium connection, capabilities and evidence settings.
 */
export function createAppiumDeviceFactory(options: MobileRunnerOptions): BrowserFactory {
  const recording = options.recording ?? "retain-on-failure";
  const timeout = options.actionTimeoutMs ?? 10_000;
  /** What cases on this device changed and is not put back yet (REQ-EXEC-71/AC8). */
  const undo = new Map<string, () => Promise<void>>();
  const appFile = options.capabilities["appium:app"];
  return (input: AttemptInput): BrowserSession => {
    // The page source is XML: a secret with & or < is masked as it is written there too.
    const masker = createMasker({
      secrets: [...input.secrets, ...(options.secrets ?? [])].flatMap((s) => [s, xmlText(s)]),
    });
    let client: AppiumClient | undefined;
    let current = "app:launch";
    // REQ-EXEC-43/AC6+AC7: the case's device settings come from the approved plan (invariant 3).
    const planCase = input.plan.cases.find((c) => c.id === input.caseId);
    const settings = planCase?.device;
    const conditions = new Set(planCase?.steps.flatMap((s) => (s.device ? [s.device.do] : [])));
    const setup = needsDeviceSetup(settings) ? settings : undefined;
    let setupDone = false;
    let copied: Record<string, CopiedFile> = {};
    /** Recording and log of the time before each restart of the phone (REQ-EXEC-71/AC4). */
    /** A condition a cancelled case left running: the phone is not given to the next case before it ended. */
    let inFlight: Promise<unknown> | undefined;
    const parts: { readonly video: string; readonly log: string }[] = [];
    const record = (c: AppiumClient): Promise<unknown> =>
      recording === "off"
        ? Promise.resolve()
        : c
            .startRecordingScreen(
              ...(options.recordingLimitS === undefined
                ? []
                : [{ timeLimit: String(Math.min(1800, Math.ceil(options.recordingLimitS))) }]),
            )
            .catch(() => undefined);
    // REQ-EVD-03/AC3: device logs, masked.
    const logType = options.platform === "android" ? "logcat" : "syslog";
    const deviceLog = async (c: AppiumClient): Promise<string> => {
      const logs = await c.getLogs(logType).catch(() => [] as unknown[]);
      const lines = logs.map((l) =>
        typeof l === "object" && l !== null && "message" in l ? String(l.message) : String(l),
      );
      return masker.maskText(`${lines.join("\n")}\n`);
    };
    const connect = (capabilities: Record<string, unknown>): Promise<AppiumClient> =>
      options.connect(capabilities).catch((error: unknown) => {
        throw new Error(masker.maskText(error instanceof Error ? error.message : String(error)));
      });
    /** The case's own capabilities: how the app is installed and left depends on its conditions. */
    const caseCapabilities = (): Record<string, unknown> => {
      if (conditions.size > 0 && options.platform !== "android")
        throw new Error("conditions of the phone are Android only for now (REQ-EXEC-71)");
      if (conditions.has("update_app") && options.previousApp === undefined)
        throw new Error("update_app needs mobile.android.previous_app: the version the update starts from");
      return {
        ...options.capabilities,
        ...(setup ? { "appium:autoLaunch": false } : {}),
        ...(conditions.has("update_app") ? { "appium:app": options.previousApp } : {}),
        // REQ-ENV-06/AC4: Appium keeps an installed app of the same or a newer version, so a new build that kept its
        // version number was never tested. The given file is always the one that runs.
        ...(typeof appFile === "string" ? { "appium:enforceAppInstall": true } : {}),
        // Ending the session force-stops the app, which deletes its alarms: a restart must not find them gone.
        ...(conditions.has("reboot") ? { "appium:dontStopAppOnReset": true } : {}),
      };
    };
    const start = async (): Promise<UiDriver> => {
      if (!client) {
        if (setup && options.platform !== "android")
          throw new Error(
            "device settings (permissions, launch extras, files) are Android only for now (REQ-EXEC-43, REQ-EXEC-69)",
          );
        await putBack(undo);
        client = await connect(caseCapabilities());
        await record(client);
        if (setup) {
          copied = await applyDeviceSetup(client, setup, options.capabilities, options.fixture).catch(
            (error: unknown) => {
              throw new Error(masker.maskText(error instanceof Error ? error.message : String(error)));
            },
          );
          setupDone = true;
        }
      }
      let c = client;
      const performCondition = createConditions({
        appId: options.appId ?? "",
        client: () => c,
        adb: options.adb,
        app: typeof appFile === "string" ? appFile : undefined,
        undo,
        bootTimeoutMs: options.bootTimeoutMs,
        ...(options.now ? { now: options.now } : {}),
        ...(options.sleep ? { sleep: options.sleep } : {}),
        reconnect: async () => {
          // The old session's server died with the phone; ended before the new one takes its port.
          await c.deleteSession().catch(() => undefined);
          const rest = Object.fromEntries(
            Object.entries(options.capabilities).filter(([k]) => k !== "appium:app"),
          );
          c = await connect({ ...rest, "appium:noReset": true, "appium:autoLaunch": false });
          client = c;
          await record(c);
        },
      });
      const find = async (selector: string): Promise<AppiumElement> => {
        const el = await c.$(appiumLocator(selector, options.platform));
        await el.waitForDisplayed({ timeout });
        return el;
      };
      // REQ-EVD-08: screenshot width and screen width, so element rectangles land on the screenshot's pixels.
      let shotWidth: number | undefined;
      let windowWidth: number | undefined;
      return {
        goto: async (url) => {
          if (!options.deepLinkScheme)
            throw new Error("ui.goto needs mobile.deep_link_scheme for native apps");
          const target = new URL(url);
          const link = `${options.deepLinkScheme}://${`${target.pathname}${target.search}`.replace(/^\//, "")}`;
          await c.execute("mobile: deepLink", { url: link, package: options.appId, bundleId: options.appId });
          current = link;
        },
        click: async (s) => {
          await (await find(s)).click();
        },
        fill: async (s, v) => {
          await (await find(s)).setValue(v);
        },
        check: async (s, checked) => {
          const el = await find(s);
          if (((await el.getAttribute("checked")) === "true") !== checked) await el.click();
        },
        select: () => Promise.reject(new Error("ui.select is not available in native apps")),
        press: async (s, key) => {
          await find(s);
          await c.keys(key);
        },
        waitFor: async (s, state) => {
          const el = await c.$(appiumLocator(s, options.platform));
          await el.waitForDisplayed({ timeout, reverse: state === "hidden" });
        },
        back: async () => {
          await c.back();
        },
        pageText: async () => sourceTexts(await c.getPageSource()),
        url: () => current,
        property: async (s, property: UiProperty) => {
          const el = await c.$(appiumLocator(s, options.platform));
          switch (property) {
            // A native screen is the viewport: on screen means visible.
            case "visible":
            case "in_viewport":
              return el.isDisplayed().catch(() => false);
            case "enabled":
              return el.isEnabled();
            case "checked":
              return (await el.getAttribute("checked")) === "true";
            case "text":
            case "value": {
              // A missing element rejects here, so it never reads as an empty text (REQ-EXEC-22/AC11).
              const text = (await el.getText()).trim();
              // REQ-EXEC-68/AC3: Flutter shows its texts only in content-desc.
              if (text !== "" || options.platform !== "android") return text;
              return ((await el.getAttribute("content-desc")) ?? "").trim();
            }
          }
        },
        useAccount: () =>
          Promise.reject(
            new Error("ui.as is not available in native apps: log in through the app's own screens"),
          ),
        screenshot: async () => {
          const png = base64(await c.takeScreenshot());
          shotWidth = pngDimensions(png)?.width ?? shotWidth;
          return png;
        },
        dom: () => c.getPageSource(),
        elements: async () => pageSourceElements(await c.getPageSource(), options.platform),
        controls: async () => pageSourceControls(await c.getPageSource(), options.platform),
        keepInApp: async () => {
          const appId = options.appId;
          if (appId === undefined) return undefined;
          const inFront = await appInFront(c, options.platform);
          if (inFront === appId || (inFront !== undefined && SYSTEM_DIALOG.test(inFront))) return undefined;
          await c.execute(
            "mobile: activateApp",
            options.platform === "android" ? { appId } : { bundleId: appId },
          );
          // A device that does not say which app is in front: the app is brought up, nothing to report.
          if (inFront === undefined) return undefined;
          // The app needs a moment to come up; nothing is done on another app's screen.
          for (let i = 0; i < 20; i += 1) {
            const now = await appInFront(c, options.platform);
            if (now === appId || (now !== undefined && SYSTEM_DIALOG.test(now))) return inFront;
            await new Promise((r) => setTimeout(r, options.pollMs ?? 250));
          }
          throw new Error(`${inFront} is in front and ${appId} could not be brought back`);
        },
        condition: async (condition) => {
          if (condition.do === "reboot")
            parts.push({
              video: recording === "off" ? "" : await c.stopRecordingScreen().catch(() => ""),
              log: await deviceLog(c),
            });
          const running = performCondition(condition);
          inFlight = running;
          return running;
        },
        // REQ-EXEC-41: gestures as W3C touch actions, relative to their target, so they fit every screen size.
        gesture: async (g) => {
          if (!c.performActions) throw new Error(`ui.${g.kind}() needs an Appium session with W3C actions`);
          const screenSize = await c.getWindowSize?.().catch(() => undefined);
          let area: { x: number; y: number; width: number; height: number };
          if ("selector" in g && g.selector !== undefined) {
            const el = await find(g.selector);
            if (!el.getLocation || !el.getSize)
              throw new Error(`${g.selector} has no position for the gesture`);
            const [at, size] = await Promise.all([el.getLocation(), el.getSize()]);
            area = { x: at.x, y: at.y, width: size.width, height: size.height };
          } else {
            if (!screenSize) throw new Error(`ui.${g.kind}() needs the screen size from Appium`);
            area = { x: 0, y: 0, width: screenSize.width, height: screenSize.height };
          }
          const plan = planGesture(g, area);
          const actions = plan.fingers.map((f, i) => {
            const first = f.points[0] ?? { x: 0, y: 0 };
            const last = f.points.at(-1) ?? first;
            const tap = [
              { type: "pointerMove", duration: 0, x: first.x, y: first.y },
              { type: "pointerDown", button: 0 },
              { type: "pause", duration: f.holdMs },
              ...(f.moveMs > 0 ? [{ type: "pointerMove", duration: f.moveMs, x: last.x, y: last.y }] : []),
              { type: "pointerUp", button: 0 },
            ];
            return {
              type: "pointer",
              id: `finger${String(i + 1)}`,
              parameters: { pointerType: "touch" },
              actions: Array.from({ length: plan.repeat }, (_, r) =>
                r === 0 ? tap : [{ type: "pause", duration: 100 }, ...tap],
              ).flat(),
            };
          });
          await c.performActions(actions);
          await c.releaseActions?.().catch(() => undefined);
          // The screenshot may have more pixels than the screen has points (iOS): the path is scaled like boxes.
          windowWidth ??= screenSize?.width;
          const scale = shotWidth !== undefined && windowWidth ? shotWidth / windowWidth : 1;
          return {
            fingers: plan.fingers.map((f) =>
              f.points.map((p) => ({ x: Math.round(p.x * scale), y: Math.round(p.y * scale) })),
            ),
          };
        },
        // REQ-EXEC-41/AC1: scroll until the element is on screen, at most `limit` swipes; not found is no error.
        scrollUntil: async (s, limit) => {
          const visible = async () =>
            (await c.$(appiumLocator(s, options.platform))).isDisplayed().catch(() => false);
          let scrolls = 0;
          while (!(await visible()) && scrolls < limit) {
            const size = await c.getWindowSize?.().catch(() => undefined);
            if (!size || !c.performActions)
              throw new Error("scrolling needs the screen size and W3C actions");
            const plan = planGesture(
              { kind: "swipe", direction: "up", distance: 0.6, speed: "normal" },
              { x: 0, y: 0, width: size.width, height: size.height },
            );
            const f = plan.fingers[0];
            const a = f?.points[0] ?? { x: 0, y: 0 };
            const z = f?.points.at(-1) ?? a;
            await c.performActions([
              {
                type: "pointer",
                id: "finger1",
                parameters: { pointerType: "touch" },
                actions: [
                  { type: "pointerMove", duration: 0, x: a.x, y: a.y },
                  { type: "pointerDown", button: 0 },
                  { type: "pointerMove", duration: f?.moveMs ?? 500, x: z.x, y: z.y },
                  { type: "pointerUp", button: 0 },
                ],
              },
            ]);
            await c.releaseActions?.().catch(() => undefined);
            scrolls += 1;
          }
          return { scrolls, found: await visible(), y: 0 };
        },
        // REQ-EVD-08: the element's rectangle in screen pixels, as on the screenshot.
        bounds: async (s) => {
          const el = await c.$(appiumLocator(s, options.platform));
          if (!el.getLocation || !el.getSize || !(await el.isExisting?.().catch(() => false)))
            return undefined;
          const [at, size] = await Promise.all([el.getLocation(), el.getSize()]).catch(() => [
            undefined,
            undefined,
          ]);
          if (!at || !size) return undefined;
          // iOS reports points, the screenshot has pixels (2× or 3×); Android reports pixels (scale 1).
          windowWidth ??= (await c.getWindowSize?.().catch(() => undefined))?.width;
          const scale = shotWidth !== undefined && windowWidth ? shotWidth / windowWidth : 1;
          return { x: at.x * scale, y: at.y * scale, width: size.width * scale, height: size.height * scale };
        },
      };
    };
    return {
      driver: start,
      close: async (failed) => {
        await inFlight?.catch(() => undefined);
        if (!client) return [];
        const c = client;
        client = undefined;
        const items: EvidenceItem[] = [];
        if (setup && setupDone)
          items.push({
            stepId: "case",
            kind: "log",
            name: "device-setup.json",
            // REQ-EXEC-69/AC2: copied files by hash and size, never their content.
            content: masker.maskText(
              JSON.stringify(Object.keys(copied).length > 0 ? { ...setup, files: copied } : setup),
            ),
          });
        try {
          if (recording !== "off") {
            const video = await c.stopRecordingScreen().catch(() => "");
            if (video !== "" && (recording === "always" || failed))
              items.push({ stepId: "case", kind: "video", name: "screen.mp4", content: base64(video) });
          }
          parts.forEach((part, i) => {
            const n = String(i + 1);
            if (part.video !== "" && (recording === "always" || failed))
              items.push({
                stepId: "case",
                kind: "video",
                name: `screen-before-restart-${n}.mp4`,
                content: base64(part.video),
              });
            items.push({
              stepId: "case",
              kind: "log",
              name: `${logType}-before-restart-${n}.log`,
              content: part.log,
            });
          });
          items.push({ stepId: "case", kind: "log", name: `${logType}.log`, content: await deviceLog(c) });
          // REQ-EVD-03/AC3: the page source of the failing screen.
          if (failed)
            items.push({
              stepId: "case",
              kind: "dom",
              name: "page-source.xml",
              content: masker.maskText(await c.getPageSource().catch(() => "")),
            });
        } finally {
          await c.deleteSession().catch(() => undefined);
          // REQ-EXEC-71/AC8: what cannot be put back now blocks the next case on this device.
          await putBack(undo).catch(() => undefined);
        }
        return items;
      },
    };
  };
}
