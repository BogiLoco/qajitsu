import { untrusted, type AgentTool } from "@qajitsu/agents";
import { assertSelector, type UiControl } from "@qajitsu/steps";
import { z } from "zod";
import { createExploreActions, type ExploreRecorder, type ExploreToolContext } from "./explore-recorder.js";

const MAX_TEXT = 3000;
const MAX_CONTROLS = 80;

const quoted = (text: string): string => `"${text.replace(/\s+/g, " ")}"`;

/**
 * One control as the explorer sees it (REQ-EXEC-70/AC2): its selector, class, label, hint and state; a control without
 * any label says so, since a screen reader cannot name it either.
 */
export function controlLine(c: UiControl): string {
  const facts = [
    c.role,
    ...(c.label !== undefined
      ? [quoted(c.label)]
      : c.hint === undefined && c.scrollable !== true
        ? ["no label"]
        : []),
    ...(c.hint !== undefined ? [`hint ${quoted(c.hint)}`] : []),
    ...(c.password === true ? ["password"] : []),
    ...(c.scrollable === true ? ["scrollable"] : []),
    ...(c.checked === true ? ["checked"] : []),
    ...(c.disabled === true ? ["disabled"] : []),
  ];
  return `${c.selector} (${facts.join(", ")})`;
}

const decoded = (xml: string): string =>
  xml
    .replace(/&quot;/g, '"')
    .replace(/&(?:apos|#39);/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** The mobile explorer's tools, and whether a typed password was readable on the screen. */
export interface MobileExploreRecorder extends ExploreRecorder {
  /** True once a typed password could be read on the screen: the recording must not be kept (REQ-EXEC-70/AC4). */
  readonly secretShown: () => boolean;
}

/**
 * Builds the explorer's tools for a mobile app (REQ-EXEC-70): the trusted parent performs each action through Appium,
 * keeps the app in front, waits for the screen to settle and records it. Passwords are typed here from an account
 * alias, never by the model (invariant 8).
 *
 * @param ctx - Device driver, evidence store, masking, journal, budget, account aliases and clock.
 * @param device - What the browser tools do not need: credentials, painting over fields, waiting, deep links.
 */
export function createMobileExploreTools(
  ctx: ExploreToolContext,
  device: {
    /** An account's secret in this environment. */
    readonly credential: (alias: string, field: "username" | "password") => string | undefined;
    readonly registerSecret: (value: string) => void;
    /** Paints opaque boxes over a screenshot. */
    readonly paintMasks: (
      png: Uint8Array,
      boxes: readonly { x: number; y: number; width: number; height: number }[],
    ) => Promise<Uint8Array>;
    /** Waits until the screen had time to change after an action. */
    readonly settle: () => Promise<void>;
    /** Waits before an action (`--slow-mo`). */
    readonly slow?: () => Promise<void>;
    /** Base of the app's deep links; undefined when the app has none configured. */
    readonly deepLinkBase?: string | undefined;
  },
): MobileExploreRecorder {
  const { driver } = ctx;
  const secretFields = new Set<string>();
  const passwords = new Set<string>();
  let secretShown = false;
  const inApp = async (): Promise<string | undefined> => {
    const other = await driver.keepInApp?.();
    return other === undefined
      ? undefined
      : `the app was no longer in front (${other} was); QAJitsu brought it back`;
  };
  /** Whether a typed password can be read on the screen now; a screen that cannot be read counts as showing it. */
  const passwordReadable = async (): Promise<boolean> => {
    if (passwords.size === 0) return false;
    const screen = await driver.dom().then(decoded, () => undefined);
    return screen === undefined || [...passwords].some((p) => screen.includes(p));
  };
  const screenshot = async (): Promise<Uint8Array | undefined> => {
    if (await passwordReadable()) {
      secretShown = true;
      return undefined;
    }
    const png = await driver.screenshot(false);
    const boxes = [];
    for (const field of secretFields) {
      const box = await driver.bounds?.(field);
      if (box !== undefined) boxes.push(box);
      // On the screen, or unknown, but without a place to paint over: no screenshot is kept.
      else if ((await driver.property(field, "visible").catch(() => true)) !== false) return undefined;
    }
    return boxes.length > 0 ? device.paintMasks(png, boxes) : png;
  };
  const { act, refuse, recorder } = createExploreActions(ctx, {
    where: () => "Look at the screen with explore_look.",
    before: async () => {
      await device.slow?.();
      return inApp();
    },
    after: async () => {
      await device.settle();
      return inApp();
    },
    screenshot,
  });
  const selectorOf = (raw: unknown): string => assertSelector(String(raw));

  const tools: AgentTool[] = [
    {
      name: "explore_look",
      description: "See the current screen: its visible text and its controls with selectors.",
      inputSchema: z.object({}),
      async execute() {
        const note = await inApp();
        if (note !== undefined) await device.settle();
        const text = ctx.mask(await driver.pageText()).slice(0, MAX_TEXT);
        const controls = (await driver.controls?.()) ?? [];
        const listed = controls.slice(0, MAX_CONTROLS).map((c) => `- ${ctx.mask(controlLine(c))}`);
        if (controls.length > MAX_CONTROLS)
          listed.push(`(${String(controls.length - MAX_CONTROLS)} more controls not listed)`);
        return `${note === undefined ? "" : `Note: ${note}.\n`}${untrusted("screen", `Visible text:\n${text}\n\nControls:\n${listed.join("\n")}`)}`;
      },
    },
    {
      name: "explore_tap",
      description: "Tap a control by the selector explore_look lists.",
      inputSchema: z.object({ selector: z.string() }),
      execute(input) {
        const s = selectorOf(input["selector"]);
        return act("tap", s, () => driver.click(s));
      },
    },
    {
      name: "explore_long_press",
      description: "Press and hold a control for a second.",
      inputSchema: z.object({ selector: z.string() }),
      execute(input) {
        const s = selectorOf(input["selector"]);
        return act("long_press", s, async () => {
          if (!driver.gesture) throw new Error("this device takes no gestures");
          await driver.gesture({ kind: "longPress", selector: s, seconds: 1 });
        });
      },
    },
    {
      name: "explore_fill",
      description: "Type a value into a field (never a password: use explore_fill_account).",
      inputSchema: z.object({ selector: z.string(), value: z.string().max(400) }),
      execute(input) {
        const s = selectorOf(input["selector"]);
        const value = String(input["value"]);
        return act("fill", s, () => driver.fill(s, value), value);
      },
    },
    {
      name: "explore_fill_account",
      description:
        "Type an account's username or password into a field of the login screen; you never see the value.",
      inputSchema: z.object({
        selector: z.string(),
        alias: z.string(),
        field: z.enum(["username", "password"]),
      }),
      execute(input) {
        const s = selectorOf(input["selector"]);
        const alias = String(input["alias"]);
        const field = input["field"] === "username" ? "username" : "password";
        const value = ctx.accounts.includes(alias) ? device.credential(alias, field) : undefined;
        if (value === undefined || value === "")
          return Promise.resolve(
            refuse(
              "explore_fill_account",
              `no ${field} for this alias; available accounts: ${ctx.accounts.join(", ") || "(none)"}`,
            ),
          );
        // Known before it is typed, so nothing after this can show it.
        device.registerSecret(value);
        return act(
          "fill_account",
          s,
          () => {
            secretFields.add(s);
            if (field === "password") passwords.add(value);
            return driver.fill(s, value);
          },
          `${field} of ${alias}`,
        );
      },
    },
    {
      name: "explore_press",
      description: "Press a key in a field, e.g. Enter.",
      inputSchema: z.object({ selector: z.string(), key: z.string().max(40) }),
      execute(input) {
        const s = selectorOf(input["selector"]);
        const key = String(input["key"]);
        return act("press", s, () => driver.press(s, key), key);
      },
    },
    {
      name: "explore_swipe",
      description:
        "Move a finger across the screen, or across one element (a list, a carousel). Direction is where the finger goes: up shows what is further down.",
      inputSchema: z.object({
        direction: z.enum(["up", "down", "left", "right"]),
        selector: z.string().optional(),
      }),
      execute(input) {
        const direction = z.enum(["up", "down", "left", "right"]).parse(input["direction"]);
        const s = input["selector"] === undefined ? undefined : selectorOf(input["selector"]);
        return act("swipe", `${direction}${s === undefined ? "" : ` on ${s}`}`, async () => {
          if (!driver.gesture) throw new Error("this device takes no gestures");
          await driver.gesture({ kind: "swipe", direction, selector: s, distance: 0.6, speed: "normal" });
        });
      },
    },
    {
      name: "explore_back",
      description: "Press the phone's back button.",
      inputSchema: z.object({}),
      execute() {
        return act("back", "back button", () => driver.back());
      },
    },
  ];
  const { deepLinkBase } = device;
  if (deepLinkBase !== undefined)
    tools.push({
      name: "explore_goto",
      description: "Open a path of the app by its deep link, e.g. /cart.",
      inputSchema: z.object({ path: z.string() }),
      execute(input) {
        const path = String(input["path"]);
        if (!/^\/(?![/\\])[^\s]*$/.test(path))
          return Promise.resolve(refuse("explore_goto", "explore_goto takes a path of the app, e.g. /cart"));
        return act("goto", path, () => driver.goto(new URL(path, deepLinkBase).href));
      },
    });
  return { ...recorder(tools), secretShown: () => secretShown };
}
