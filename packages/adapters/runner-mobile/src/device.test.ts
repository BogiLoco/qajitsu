import { createHash } from "node:crypto";
import type { AttemptInput } from "@qajitsu/adapter-runner-api";
import { describe, expect, it } from "vitest";
import { deviceFactoryContract } from "../../../../tests/contract/device-factory.contract.js";
import {
  appiumLocator,
  createAppiumDeviceFactory,
  sourceTexts,
  type AppiumClient,
  type AppiumElement,
} from "./device.js";

const SOURCE = `<hierarchy><android.widget.TextView text="Cart: 1 item" content-desc="cart-count"/><android.widget.Button text="Checkout" content-desc="checkout" enabled="true"/><x text="" /><y text="A &amp; B"/></hierarchy>`;

const fakeClient = () => {
  const calls: string[] = [];
  // `testid:x` on Android is an XPath over content-desc and resource id; the calls name the id.
  const element = (locator: string): AppiumElement => {
    const sel = /@content-desc="([^"]*)"/.test(locator)
      ? `~${/@content-desc="([^"]*)"/.exec(locator)?.[1] ?? ""}`
      : locator;
    return {
      click: () => Promise.resolve(calls.push(`click ${sel}`)),
      setValue: (v) => Promise.resolve(calls.push(`set ${sel}=${v}`)),
      isDisplayed: () => Promise.resolve(sel !== "~gone"),
      isEnabled: () => Promise.resolve(true),
      getAttribute: (n) => Promise.resolve(n === "checked" ? "false" : null),
      getText: () => Promise.resolve(" Cart: 1 item "),
      waitForDisplayed: (o) => {
        calls.push(`wait ${sel}${o.reverse ? " hidden" : ""}`);
        return Promise.resolve(true);
      },
    };
  };
  const client: AppiumClient = {
    $: (sel) => Promise.resolve(element(sel)),
    back: () => Promise.resolve(calls.push("back")),
    execute: (script, args) => Promise.resolve(calls.push(`${script} ${JSON.stringify(args)}`)),
    keys: (k) => Promise.resolve(calls.push(`keys ${String(k)}`)),
    getPageSource: () => Promise.resolve(SOURCE),
    takeScreenshot: () => Promise.resolve(Buffer.from("png").toString("base64")),
    startRecordingScreen: () => Promise.resolve(calls.push("record")),
    stopRecordingScreen: () => Promise.resolve(Buffer.from("mp4").toString("base64")),
    getLogs: (t) => Promise.resolve([{ message: `${t} line token-123` }, "plain"]),
    deleteSession: () => Promise.resolve(calls.push("delete")),
  };
  return { client, calls };
};
const input = { secrets: ["token-123"], plan: { cases: [] } } as unknown as AttemptInput;

deviceFactoryContract("appium (source)", () => Promise.resolve(createAppiumDeviceFactory));

describe("Appium device driver (REQ-EXEC-06, REQ-EVD-03)", () => {
  it("REQ-EXEC-06/AC1: maps selectors to accessibility ids and UiSelector/predicates; rejects web-only kinds", () => {
    expect(appiumLocator("testid:checkout", "android")).toBe(
      '//*[@content-desc="checkout" or @resource-id="checkout" or substring(@resource-id, string-length(@resource-id) - 12 + 1) = ":id/checkout"]',
    );
    expect(appiumLocator("testid:checkout", "ios")).toBe("~checkout");
    expect(appiumLocator('testid:a"b', "android")).toBe('~a"b');
    // REQ-EXEC-21/AC3: resource ids and XPath as the last resort.
    expect(appiumLocator("id:add_item", "android")).toBe(
      'android=new UiSelector().resourceIdMatches(".*:id/add_item")',
    );
    expect(appiumLocator("id:dev.shop:id/pay.now", "android")).toBe(
      'android=new UiSelector().resourceIdMatches("dev\\\\.shop:id/pay\\\\.now")',
    );
    expect(appiumLocator("id:pay", "ios")).toBe("~pay");
    expect(appiumLocator("xpath://android.widget.Button[2]", "android")).toBe("//android.widget.Button[2]");
    expect(appiumLocator("label:Pay", "ios")).toBe("~Pay");
    expect(appiumLocator('text:Say "hi"', "android")).toBe('android=new UiSelector().text("Say \\"hi\\"")');
    // REQ-EXEC-68/AC1: Flutter puts texts into content-desc, several joined with line breaks.
    expect(appiumLocator("text:Orlik", "android")).toBe(
      '//*[@text="Orlik" or contains(concat("\n", @content-desc, "\n"), "\nOrlik\n")]',
    );
    expect(appiumLocator("text:Pay", "ios")).toBe('-ios predicate string:label == "Pay" OR value == "Pay"');
    expect(() => appiumLocator("css:#x", "android")).toThrow(/not supported in native apps/);
    expect(() => appiumLocator("role:button", "ios")).toThrow(/testid:, label:, text:, id: or xpath:/);
    expect(sourceTexts(SOURCE)).toBe("Cart: 1 item\ncart-count\nCheckout\ncheckout\nA & B");
  });

  it("REQ-EXEC-70/AC5: another app in front is left for the app under test; permission dialogs stay, and an app that does not come back is an error", async () => {
    const open = async (fronts: (string | undefined)[], platform: "android" | "ios" = "android") => {
      const { client } = fakeClient();
      const activated: unknown[] = [];
      const factory = createAppiumDeviceFactory({
        platform,
        connect: () =>
          Promise.resolve({
            ...client,
            execute: (script: string, args?: unknown) => {
              if (script === "mobile: activateApp") return Promise.resolve(activated.push(args));
              const id = fronts.length > 1 ? fronts.shift() : fronts[0];
              return id === undefined
                ? Promise.reject(new Error("unknown command"))
                : Promise.resolve(platform === "android" ? id : { bundleId: id });
            },
          }),
        capabilities: {},
        appId: "dev.shop",
        pollMs: 0,
      });
      return { driver: await factory(input).driver(), activated };
    };
    const inApp = await open(["dev.shop"]);
    expect(await inApp.driver.keepInApp?.()).toBeUndefined();
    const dialog = await open(["com.google.android.permissioncontroller"]);
    expect(await dialog.driver.keepInApp?.()).toBeUndefined();
    expect([...inApp.activated, ...dialog.activated]).toEqual([]);
    const left = await open(["com.android.launcher3", "com.android.launcher3", "dev.shop"]);
    expect(await left.driver.keepInApp?.()).toBe("com.android.launcher3");
    expect(left.activated).toEqual([{ appId: "dev.shop" }]);
    const ios = await open(["com.apple.springboard", "dev.shop"], "ios");
    expect(await ios.driver.keepInApp?.()).toBe("com.apple.springboard");
    expect(ios.activated).toEqual([{ bundleId: "dev.shop" }]);
    // A device that cannot say what is in front: the app is brought up, to be sure.
    const unknown = await open([undefined]);
    expect(await unknown.driver.keepInApp?.()).toBeUndefined();
    expect(unknown.activated).toHaveLength(1);
    const stuck = await open(["com.other"]);
    await expect(stuck.driver.keepInApp?.()).rejects.toThrow(
      "com.other is in front and dev.shop could not be brought back",
    );
  });

  it("REQ-EXEC-70/AC2+AC3: the driver lists the screen's controls and records longer than Appium's 3 minutes when asked", async () => {
    const { client } = fakeClient();
    const limits: unknown[] = [];
    const driver = async (recordingLimitS?: number) =>
      createAppiumDeviceFactory({
        platform: "android",
        connect: () =>
          Promise.resolve({ ...client, startRecordingScreen: (o) => Promise.resolve(limits.push(o)) }),
        capabilities: {},
        recordingLimitS,
      })(input).driver();
    expect(await (await driver()).controls?.()).toEqual([
      { selector: "testid:checkout", role: "Button", label: "Checkout / checkout" },
    ]);
    await driver(600);
    await driver(7200);
    expect(limits).toEqual([undefined, { timeLimit: "600" }, { timeLimit: "1800" }]);
  });

  it("REQ-EXEC-70/AC4 + REQ-EXEC-67/AC4: a password with XML characters is masked in the page source", async () => {
    const { client } = fakeClient();
    const session = createAppiumDeviceFactory({
      platform: "android",
      connect: () =>
        Promise.resolve({
          ...client,
          getPageSource: () => Promise.resolve('<hierarchy><x text="p&amp;ss&lt;word"/></hierarchy>'),
        }),
      capabilities: {},
      recording: "off",
    })({ ...input, secrets: ["p&ss<word"] });
    await session.driver();
    const source = (await session.close(true)).find((i) => i.name === "page-source.xml");
    expect(source?.content).toContain("<hierarchy>");
    expect(source?.content).not.toContain("ss&lt;word");
  });

  it("REQ-EXEC-22/AC11 + REQ-EXEC-22/AC12: a name no element has is not visible, and its text is an error, never an empty text", async () => {
    const { client } = fakeClient();
    const missing = {
      isDisplayed: () => Promise.resolve(false),
      getText: () => Promise.reject(new Error("element wasn't found")),
      isEnabled: () => Promise.reject(new Error("element wasn't found")),
      getAttribute: () => Promise.reject(new Error("element wasn't found")),
    };
    const factory = createAppiumDeviceFactory({
      platform: "android",
      connect: () =>
        Promise.resolve({ ...client, $: () => Promise.resolve(missing) } as unknown as AppiumClient),
      capabilities: {},
      recording: "off",
    });
    const session = factory(input);
    const d = await session.driver();
    expect(await d.property("testid:chekout-title", "visible")).toBe(false);
    expect(await d.property("testid:chekout-title", "in_viewport")).toBe(false);
    await expect(d.property("testid:chekout-title", "text")).rejects.toThrow(/wasn't found/);
    await expect(d.property("testid:chekout-title", "value")).rejects.toThrow(/wasn't found/);
    // REQ-EXEC-22/AC12: so "disabled" or "not checked" cannot pass for a made-up name either.
    await expect(d.property("testid:chekout-title", "enabled")).rejects.toThrow(/wasn't found/);
    await expect(d.property("testid:chekout-title", "checked")).rejects.toThrow(/wasn't found/);
  });

  it("REQ-EXEC-68/AC3: an Android element with an empty text reads its content-desc; iOS and a found text stay as they are", async () => {
    const { client } = fakeClient();
    const flutter = (text: string, desc: string | null) =>
      ({
        isDisplayed: () => Promise.resolve(true),
        getText: () => Promise.resolve(text),
        getAttribute: (n: string) => Promise.resolve(n === "content-desc" ? desc : null),
      }) as unknown as AppiumElement;
    const driver = async (platform: "android" | "ios", el: AppiumElement) =>
      createAppiumDeviceFactory({
        platform,
        connect: () => Promise.resolve({ ...client, $: () => Promise.resolve(el) }),
        capabilities: {},
        recording: "off",
      })(input).driver();
    const merged = await driver("android", flutter("", "2\nZa darmo\nStadion miejski"));
    expect(await merged.property("text:Stadion miejski", "text")).toBe("2\nZa darmo\nStadion miejski");
    expect(await merged.property("text:Stadion miejski", "value")).toBe("2\nZa darmo\nStadion miejski");
    // A real text wins over the description; no description is still an empty text of a found element.
    expect(
      await (await driver("android", flutter(" Pay ", "pay-button"))).property("testid:pay", "text"),
    ).toBe("Pay");
    expect(await (await driver("android", flutter("", null))).property("testid:pay", "text")).toBe("");
    expect(await (await driver("ios", flutter("", "desc"))).property("testid:pay", "text")).toBe("");
  });

  it("REQ-EXEC-06 + REQ-EVD-03/AC2+AC3: drives the app; recording, masked device logs and page source on failure", async () => {
    const { client, calls } = fakeClient();
    let caps: Record<string, unknown> = {};
    const factory = createAppiumDeviceFactory({
      platform: "android",
      connect: (c) => {
        caps = c;
        return Promise.resolve(client);
      },
      capabilities: { platformName: "Android", "appium:automationName": "UiAutomator2" },
      deepLinkScheme: "demoshop",
      appId: "dev.qajitsu.demoshop",
    });
    const session = factory(input);
    const d = await session.driver();
    await d.goto("http://127.0.0.1:3000/checkout?x=1");
    expect(d.url()).toBe("demoshop://checkout?x=1");
    await d.click("testid:checkout");
    await d.fill("testid:qty", "2");
    await d.check("testid:terms", true);
    await d.press("testid:qty", "Enter");
    await d.waitFor("testid:gone", "hidden");
    await d.back();
    expect(await d.pageText()).toContain("Cart: 1 item");
    expect(await d.property("testid:cart-count", "text")).toBe("Cart: 1 item");
    expect(await d.property("testid:gone", "visible")).toBe(false);
    expect(await d.property("testid:checkout", "enabled")).toBe(true);
    expect(await d.property("testid:terms", "checked")).toBe(false);
    expect(await d.property("testid:x", "value")).toBe("Cart: 1 item");
    expect(new TextDecoder().decode(await d.screenshot(false))).toBe("png");
    expect(await d.dom()).toBe(SOURCE);
    // REQ-EXEC-22/AC1: the elements of the screen for a snapshot.
    expect(await d.elements?.()).toEqual([
      { role: "TextView", testid: "cart-count", text: "Cart: 1 item" },
      { role: "Button", testid: "checkout", text: "Checkout" },
      { role: "y", text: "A & B" },
    ]);
    await expect(d.select("testid:x", "a")).rejects.toThrow(/not available/);
    await expect(d.useAccount("user:standard")).rejects.toThrow(/log in through the app/);
    expect(caps).toEqual({ platformName: "Android", "appium:automationName": "UiAutomator2" });
    expect(calls).toContain(
      'mobile: deepLink {"url":"demoshop://checkout?x=1","package":"dev.qajitsu.demoshop","bundleId":"dev.qajitsu.demoshop"}',
    );
    expect(calls).toContain("click ~terms");
    expect(calls).toContain("wait ~gone hidden");
    expect(calls).toContain("back");
    const items = await session.close(true);
    expect(items.map((i) => [i.name, i.kind])).toEqual([
      ["screen.mp4", "video"],
      ["logcat.log", "log"],
      ["page-source.xml", "dom"],
    ]);
    expect(String(items[1]?.content)).toBe("logcat line ***\nplain\n");
    expect(calls.at(-1)).toBe("delete");
    expect(await session.close(false)).toEqual([]);
  });

  it("REQ-EVD-03/AC2: the recording is dropped for a passing case and kept with recording: always; no session, no evidence", async () => {
    const pass = fakeClient();
    const s1 = createAppiumDeviceFactory({
      platform: "ios",
      connect: () => Promise.resolve(pass.client),
      capabilities: {},
    })(input);
    await s1.driver();
    expect((await s1.close(false)).map((i) => i.name)).toEqual(["syslog.log"]);
    const always = fakeClient();
    const s2 = createAppiumDeviceFactory({
      platform: "ios",
      connect: () => Promise.resolve(always.client),
      capabilities: {},
      recording: "always",
    })(input);
    const d = await s2.driver();
    await expect(d.goto("http://127.0.0.1/x")).rejects.toThrow(/deep_link_scheme/);
    expect((await s2.close(false)).map((i) => i.name)).toEqual(["screen.mp4", "syslog.log"]);
    const off = fakeClient();
    const s3 = createAppiumDeviceFactory({
      platform: "android",
      connect: () => Promise.resolve(off.client),
      capabilities: {},
      recording: "off",
    })(input);
    await s3.driver();
    await s3.driver();
    expect(off.calls).not.toContain("record");
    expect(
      await createAppiumDeviceFactory({
        platform: "android",
        connect: () => Promise.resolve(off.client),
        capabilities: {},
      })(input).close(true),
    ).toEqual([]);
  });

  it("stage-8 review: device farm credentials are masked in connection errors", async () => {
    const session = createAppiumDeviceFactory({
      platform: "ios",
      connect: () => Promise.reject(new Error("401 for user farm-user key farm-key-123")),
      capabilities: {},
      secrets: ["farm-key-123", "farm-user"],
    })(input);
    await expect(session.driver()).rejects.toThrow("401 for user *** key ***");
  });

  it("REQ-EVD-08/AC1: element rectangles are scaled to the screenshot's pixels (iOS points); Android stays 1:1", async () => {
    // A screenshot 1170 px wide of a screen 390 points wide: iOS at 3×.
    const shot = Buffer.from([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 4, 146, 0, 0, 9, 216,
    ]);
    const device = async (window?: { width: number; height: number }, exists = true) => {
      const { client } = fakeClient();
      const geometry: AppiumClient = {
        ...client,
        takeScreenshot: () => Promise.resolve(shot.toString("base64")),
        ...(window ? { getWindowSize: () => Promise.resolve(window) } : {}),
        $: async (sel) => ({
          ...(await client.$(sel)),
          isExisting: () => Promise.resolve(exists),
          getLocation: () => Promise.resolve({ x: 10, y: 20 }),
          getSize: () => Promise.resolve({ width: 100, height: 40 }),
        }),
      };
      const factory = createAppiumDeviceFactory({
        platform: window ? "ios" : "android",
        connect: () => Promise.resolve(geometry),
        capabilities: {},
        recording: "off",
      });
      const driver = await factory(input).driver();
      await driver.screenshot(false);
      return driver.bounds?.("testid:pay");
    };
    expect(await device({ width: 390, height: 844 })).toEqual({ x: 30, y: 60, width: 300, height: 120 });
    expect(await device()).toEqual({ x: 10, y: 20, width: 100, height: 40 });
    expect(await device(undefined, false)).toBeUndefined();
  });

  it("REQ-EXEC-41/AC1+AC2+AC3: gestures are W3C touch actions relative to their target; scroll until visible stops at its limit", async () => {
    const { client } = fakeClient();
    const performed: Record<string, unknown>[][] = [];
    let displayedAfter = 2;
    const touch: AppiumClient = {
      ...client,
      getWindowSize: () => Promise.resolve({ width: 400, height: 800 }),
      performActions: (actions) => {
        performed.push([...actions]);
        displayedAfter -= 1;
        return Promise.resolve();
      },
      releaseActions: () => Promise.resolve(),
      $: async (sel) => ({
        ...(await client.$(sel)),
        isDisplayed: () => Promise.resolve(sel.includes("far") ? displayedAfter <= 0 : true),
        getLocation: () => Promise.resolve({ x: 0, y: 100 }),
        getSize: () => Promise.resolve({ width: 400, height: 200 }),
      }),
    };
    const factory = createAppiumDeviceFactory({
      platform: "android",
      connect: () => Promise.resolve(touch),
      capabilities: {},
      recording: "off",
    });
    const driver = await factory(input).driver();
    const swiped = await driver.gesture?.({
      kind: "swipe",
      selector: "testid:carousel",
      direction: "left",
      distance: 0.5,
      speed: "fast",
    });
    expect(performed[0]).toEqual([
      {
        type: "pointer",
        id: "finger1",
        parameters: { pointerType: "touch" },
        actions: [
          { type: "pointerMove", duration: 0, x: 300, y: 200 },
          { type: "pointerDown", button: 0 },
          { type: "pause", duration: 0 },
          { type: "pointerMove", duration: 200, x: 100, y: 200 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ]);
    expect(swiped?.fingers).toEqual([
      [
        { x: 300, y: 200 },
        { x: 100, y: 200 },
      ],
    ]);
    // A double tap repeats the tap; a pinch uses two fingers; the screen is the target when no selector is given.
    await driver.gesture?.({ kind: "doubleTap", selector: "testid:photo" });
    expect((performed[1]?.[0] as { actions: unknown[] }).actions).toHaveLength(9);
    await driver.gesture?.({ kind: "pinch", direction: "out", scale: 0.5 });
    expect(performed[2]).toHaveLength(2);
    // Scrolling until an element is on screen swipes up the screen until it shows, at most the limit.
    displayedAfter = 2;
    expect(await driver.scrollUntil?.("testid:far", 5)).toEqual({ scrolls: 2, found: true, y: 0 });
    displayedAfter = 10;
    expect(await driver.scrollUntil?.("testid:far", 3)).toEqual({ scrolls: 3, found: false, y: 0 });
    // Without W3C actions the gesture is refused with the reason.
    const plain = createAppiumDeviceFactory({
      platform: "android",
      connect: () => Promise.resolve(client),
      capabilities: {},
      recording: "off",
    });
    await expect(
      (await plain(input).driver()).gesture?.({ kind: "tap", selector: "testid:x" }),
    ).rejects.toThrow("needs an Appium session with W3C actions");
  });
});

describe("device settings of a mobile case (REQ-EXEC-43)", () => {
  const withDevice = (device: unknown, caseId = "TC-01") =>
    ({
      secrets: [],
      caseId,
      plan: {
        cases: [
          { id: "TC-01", steps: [], device },
          { id: "TC-02", steps: [] },
        ],
      },
    }) as unknown as AttemptInput;
  const run = (
    device: unknown,
    capabilities: Record<string, unknown> = {
      "appium:appPackage": "pl.kickolo.kickolo",
      "appium:appActivity": ".MainActivity",
    },
    platform: "android" | "ios" = "android",
    caseId = "TC-01",
  ) => {
    const { client, calls } = fakeClient();
    let caps: Record<string, unknown> = {};
    const session = createAppiumDeviceFactory({
      platform,
      connect: (c) => {
        caps = c;
        return Promise.resolve(client);
      },
      capabilities,
      recording: "off",
    })(withDevice(device, caseId));
    return { session, calls, caps: () => caps };
  };

  it("REQ-EXEC-43/AC6+AC7: permissions are set before the app starts, then it starts with the case's extras", async () => {
    const r = run({
      permissions: { camera: "granted", location: "denied" },
      launch_extras: { route: "/debug/progress?level=2&stars=1" },
    });
    await r.session.driver();
    // The session must not start the app itself: permissions first.
    expect(r.caps()["appium:autoLaunch"]).toBe(false);
    expect(r.calls).toEqual([
      'mobile: changePermissions {"permissions":["android.permission.CAMERA"],"appPackage":"pl.kickolo.kickolo","action":"grant"}',
      'mobile: changePermissions {"permissions":["android.permission.ACCESS_FINE_LOCATION","android.permission.ACCESS_COARSE_LOCATION"],"appPackage":"pl.kickolo.kickolo","action":"revoke"}',
      // `am start` gets the values in single quotes, so `?` and `&` reach the app unchanged.
      `mobile: startActivity {"component":"pl.kickolo.kickolo/.MainActivity","extras":[["s","route","'/debug/progress?level=2&stars=1'"]],"wait":true}`,
    ]);
    // What was set is evidence of the case.
    const items = (await r.session.close(false)).filter((i) => i.name !== "logcat.log");
    expect(items.map((i) => [i.name, i.kind])).toEqual([["device-setup.json", "log"]]);
    expect(JSON.parse(String(items[0]?.content))).toEqual({
      permissions: { camera: "granted", location: "denied" },
      launch_extras: { route: "/debug/progress?level=2&stars=1" },
    });
  });

  it("REQ-EXEC-43/AC7: the project's intent_args go with the case's extras", async () => {
    const r = run(
      { launch_extras: { route: "/x" } },
      {
        "appium:appPackage": "dev.shop",
        "appium:appActivity": ".Main",
        "appium:optionalIntentArguments": "--es api_url http://10.0.2.2:3000 --ez demo true --ei n 3",
      },
    );
    await r.session.driver();
    expect(r.calls).toEqual([
      `mobile: startActivity {"component":"dev.shop/.Main","extras":[["s","api_url","'http://10.0.2.2:3000'"],["z","demo","true"],["i","n","3"],["s","route","'/x'"]],"wait":true}`,
    ]);
    // Flags the parser does not know are refused rather than dropped.
    const odd = run(
      { launch_extras: { route: "/x" } },
      {
        "appium:appPackage": "a.b",
        "appium:appActivity": ".M",
        "appium:optionalIntentArguments": "--activity-clear-top",
      },
    );
    await expect(odd.session.driver()).rejects.toThrow(/intent_args.*--activity-clear-top/);
  });

  it("REQ-EXEC-43/AC7: without an activity, or on iOS, a case with launch settings does not run without them", async () => {
    const noActivity = run({ launch_extras: { route: "/x" } }, { "appium:appPackage": "a.b" });
    await expect(noActivity.session.driver()).rejects.toThrow(/launch extras need mobile.android.activity/);
    expect(noActivity.calls).not.toContainEqual(expect.stringContaining("startActivity"));
    const ios = run({ permissions: { camera: "granted" } }, {}, "ios");
    await expect(ios.session.driver()).rejects.toThrow(/device settings .* Android only/);
    // Permissions alone start the app by its id.
    const perms = run({ permissions: { microphone: "denied" } }, { "appium:appPackage": "a.b" });
    await perms.session.driver();
    expect(perms.calls.at(-1)).toBe('mobile: activateApp {"appId":"a.b"}');
  });

  const withFiles = (
    device: unknown,
    fixture: ((path: string) => Promise<Uint8Array>) | undefined,
    platform: "android" | "ios" = "android",
    push = true,
  ) => {
    const { client, calls } = fakeClient();
    const withPush: AppiumClient = push
      ? {
          ...client,
          pushFile: (path, data) =>
            Promise.resolve(calls.push(`push ${path} ${Buffer.from(data, "base64").toString()}`)),
        }
      : client;
    const session = createAppiumDeviceFactory({
      platform,
      connect: () => Promise.resolve(withPush),
      capabilities: { "appium:appPackage": "pl.kickolo.kickolo", "appium:appActivity": ".MainActivity" },
      recording: "off",
      ...(fixture ? { fixture } : {}),
    })(withDevice(device));
    return { session, calls };
  };

  it("REQ-EXEC-69/AC1+AC2: fixtures are copied to the app's files folder after the permissions, before the start", async () => {
    const read: string[] = [];
    const r = withFiles(
      {
        permissions: { camera: "granted" },
        files: { "gora.json": "pose/syn_gora_01.json" },
        launch_extras: { pose_replay: "gora.json" },
      },
      (path) => {
        read.push(path);
        return Promise.resolve(new TextEncoder().encode('{"frames":[]}'));
      },
    );
    await r.session.driver();
    expect(read).toEqual(["pose/syn_gora_01.json"]);
    expect(r.calls).toEqual([
      'mobile: changePermissions {"permissions":["android.permission.CAMERA"],"appPackage":"pl.kickolo.kickolo","action":"grant"}',
      'push @pl.kickolo.kickolo/files/qajitsu/gora.json {"frames":[]}',
      `mobile: startActivity {"component":"pl.kickolo.kickolo/.MainActivity","extras":[["s","pose_replay","'gora.json'"]],"wait":true}`,
    ]);
    // The evidence names each file with its hash and size, not its content.
    const items = (await r.session.close(false)).filter((i) => i.name === "device-setup.json");
    expect(JSON.parse(String(items[0]?.content))).toEqual({
      permissions: { camera: "granted" },
      launch_extras: { pose_replay: "gora.json" },
      files: {
        "gora.json": {
          fixture: "pose/syn_gora_01.json",
          sha256: createHash("sha256").update('{"frames":[]}').digest("hex"),
          bytes: 13,
        },
      },
    });
  });

  it("REQ-EXEC-69/AC3: a case never runs without its files", async () => {
    const files = { files: { "gora.json": "pose/missing.json" } };
    const missing = withFiles(files, () =>
      Promise.reject(new Error("No fixture pose/missing.json in .qa/fixtures/.")),
    );
    await expect(missing.session.driver()).rejects.toThrow("No fixture pose/missing.json in .qa/fixtures/.");
    expect(missing.calls).not.toContainEqual(expect.stringMatching(/startActivity|activateApp/));
    const noReader = withFiles(files, undefined);
    await expect(noReader.session.driver()).rejects.toThrow(/device files need the project's fixtures/);
    const noPush = withFiles(files, () => Promise.resolve(new Uint8Array([1])), "android", false);
    await expect(noPush.session.driver()).rejects.toThrow(/cannot copy files/);
    const ios = withFiles(files, () => Promise.resolve(new Uint8Array([1])), "ios");
    await expect(ios.session.driver()).rejects.toThrow(/Android only/);
  });

  it("REQ-EXEC-43/AC6: a case without device settings starts as before", async () => {
    const r = run(undefined, { "appium:appPackage": "a.b" }, "android", "TC-02");
    await r.session.driver();
    expect(r.caps()).toEqual({ "appium:appPackage": "a.b" });
    expect(r.calls).toEqual([]);
    expect((await r.session.close(false)).map((i) => i.name)).toEqual(["logcat.log"]);
  });
});

describe("the app file of a run (REQ-ENV-06)", () => {
  it("REQ-ENV-06/AC4: a new build with the version number of the installed app is installed, not skipped", async () => {
    const start = async (capabilities: Record<string, unknown>) => {
      let caps: Record<string, unknown> = {};
      const connect = (c: Record<string, unknown>) => {
        caps = c;
        return Promise.resolve(fakeClient().client);
      };
      await createAppiumDeviceFactory({ platform: "android", connect, capabilities })(input).driver();
      return caps;
    };
    expect(await start({ "appium:app": "/builds/shop.apk" })).toHaveProperty(
      "appium:enforceAppInstall",
      true,
    );
    // An app that is already installed is only started (REQ-EXEC-23/AC1).
    expect(await start({ "appium:noReset": true })).toEqual({ "appium:noReset": true });
  });
});

describe("conditions of the phone in a case (REQ-EXEC-71)", () => {
  const withSteps = (...devices: unknown[]): AttemptInput =>
    ({
      ...input,
      caseId: "TC-01",
      plan: {
        cases: [{ id: "TC-01", steps: devices.map((device, i) => ({ id: `S${String(i + 1)}`, device })) }],
      },
    }) as unknown as AttemptInput;

  const factoryWith = (
    options: Partial<Parameters<typeof createAppiumDeviceFactory>[0]> = {},
    adbAnswers: (cmd: string) => string = () => "",
  ) => {
    const { client, calls } = fakeClient();
    const sessions: Record<string, unknown>[] = [];
    let time = 0;
    const factory = createAppiumDeviceFactory({
      platform: "android",
      connect: (caps) => {
        sessions.push(caps);
        return Promise.resolve({
          ...client,
          execute: (script: string, args?: unknown) =>
            script === "mobile: getCurrentPackage"
              ? Promise.resolve("dev.shop")
              : client.execute(script, args),
        });
      },
      capabilities: { "appium:app": "/builds/new.apk", "appium:appPackage": "dev.shop" },
      appId: "dev.shop",
      recording: "always",
      bootTimeoutMs: 1000,
      now: () => time,
      sleep: (ms) => {
        time += ms;
        return Promise.resolve();
      },
      adb: (args) => Promise.resolve(adbAnswers(args.join(" "))),
      ...options,
    });
    return { factory, sessions, calls };
  };

  it("REQ-EXEC-71/AC4: after a restart the app opens in a new session with its data; the recording is kept in parts", async () => {
    let boot = 1;
    const r = factoryWith({}, (cmd) => {
      if (cmd === "reboot") boot += 1;
      return cmd.includes("boot_id") ? `boot-${String(boot)}` : cmd.includes("boot_completed") ? "1" : "";
    });
    const session = r.factory(withSteps({ do: "reboot" }));
    const driver = await session.driver();
    expect(await driver.condition?.({ do: "reboot" })).toMatchObject({ boot_after: "boot-2" });
    // Ending a session would force-stop the app and delete its alarms.
    expect(r.sessions[0]).toMatchObject({
      "appium:dontStopAppOnReset": true,
      "appium:app": "/builds/new.apk",
    });
    expect(r.sessions[1]).toEqual({
      "appium:appPackage": "dev.shop",
      "appium:noReset": true,
      "appium:autoLaunch": false,
    });
    await driver.click("testid:cart");
    const items = await session.close(false);
    expect(items.map((i) => i.name)).toEqual([
      "screen.mp4",
      "screen-before-restart-1.mp4",
      "logcat-before-restart-1.log",
      "logcat.log",
    ]);
    expect(String(items[2]?.content)).not.toContain("token-123");
  });

  it("REQ-EXEC-71/AC5: a case with an update starts on the previous version; without one it does not start", async () => {
    const r = factoryWith({ previousApp: "/builds/old.apk" });
    const driver = await r.factory(withSteps(undefined, { do: "update_app" })).driver();
    expect(r.sessions[0]).toMatchObject({
      "appium:app": "/builds/old.apk",
      "appium:enforceAppInstall": true,
    });
    await driver.condition?.({ do: "update_app" });
    expect(r.calls).toContain('mobile: installApp {"appPath":"/builds/new.apk","replace":true}');
    const without = factoryWith();
    await expect(without.factory(withSteps({ do: "update_app" })).driver()).rejects.toThrow(
      "mobile.android.previous_app",
    );
    expect(without.sessions).toEqual([]);
  });

  it("REQ-EXEC-71/AC7: iOS has no conditions of the phone yet: the case does not start", async () => {
    const r = factoryWith({ platform: "ios" });
    await expect(r.factory(withSteps({ do: "lock" })).driver()).rejects.toThrow("Android only for now");
    expect(r.sessions).toEqual([]);
  });

  it("REQ-EXEC-71/AC8: the phone is put back when the case ends; when that fails the next case does not start", async () => {
    let network = "103";
    let broken = true;
    const r = factoryWith({}, (cmd) => {
      if (cmd.endsWith("wifi disable")) network = "none";
      if (cmd.endsWith("wifi enable") && !broken) network = "104";
      return `Active default network: ${network}`;
    });
    const first = r.factory(withSteps({ do: "offline" }));
    await (await first.driver()).condition?.({ do: "offline" });
    await first.close(true);
    await expect(r.factory(withSteps({ do: "lock" })).driver()).rejects.toThrow(
      "the phone could not be put back after an earlier case",
    );
    broken = false;
    await r.factory(withSteps(undefined)).driver();
    expect([network, r.sessions.length]).toEqual(["104", 2]);
  });
});
