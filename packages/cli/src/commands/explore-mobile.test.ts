import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  createAppiumDeviceFactory,
  type AppiumClient,
  type AppiumElement,
} from "@qajitsu/adapter-runner-mobile";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline, DEMO_PASSWORD } from "../../../../tests/support/cli-pipeline.js";
import { promptOf, type Turn } from "../../../../tests/support/mock-model.js";
import { replayHint } from "./explore-bug.js";
import type { PreparedMobile } from "./mobile.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const APP = "dev.qajitsu.demoshop";
const LAUNCHER = "com.android.launcher3";
const CONFIG = [
  `mobile: { android: { app: { source: installed }, app_id: ${APP}, deep_link_scheme: demoshop, emulator: { avd: test, system_image: "system-images;android-34;google_apis;arm64-v8a" } } }`,
];

/** A white screen, so a painted field shows as black pixels. */
const WHITE = (() => {
  const png = new PNG({ width: 40, height: 40 });
  png.data.fill(255);
  return PNG.sync.write(png).toString("base64");
})();

/** A fake shop app: a login screen, then a cart; "Pay" closes the app, "Show password" shows what was typed. */
const fakeApp = () => {
  const state = { email: "", password: "", screen: "login", shown: false, front: APP };
  const log: string[] = [];
  const node = (cls: string, id: string, attrs: string): string =>
    `<android.widget.${cls} class="android.widget.${cls}" resource-id="${id}" enabled="true" displayed="true" ${attrs}/>`;
  const source = (): string =>
    `<hierarchy>${
      state.screen === "login"
        ? node("EditText", "email", `text="${state.email}" hint="E-mail"`) +
          node(
            "EditText",
            "password",
            `text="${state.shown ? state.password : "•".repeat(state.password.length)}" hint="Password" password="true"`,
          ) +
          node("CheckBox", "show", 'text="Show password" clickable="true"') +
          node("Button", "log-in", 'text="Log in" clickable="true"')
        : node("TextView", "", 'text="Cart: 0 items"') +
          node("ImageButton", "", 'text="" clickable="true"') +
          node("Button", "pay", 'text="Pay" clickable="true"')
    }</hierarchy>`;
  const idOf = (locator: string): string =>
    /@content-desc="([^"]*)"/.exec(locator)?.[1] ?? (locator.includes("ImageButton") ? "menu" : locator);
  const element = (locator: string): AppiumElement => {
    const id = idOf(locator);
    const here = (): boolean =>
      (state.screen === "login"
        ? ["email", "password", "show", "log-in"]
        : ["pay", "menu", "Cart: 0 items"]
      ).includes(id);
    return {
      click: () => {
        log.push(`tap ${id}`);
        if (id === "log-in" && state.password === DEMO_PASSWORD) state.screen = "cart";
        if (id === "show") state.shown = true;
        if (id === "pay") state.front = LAUNCHER;
        return Promise.resolve();
      },
      setValue: (v) => {
        if (id === "email" || id === "password") state[id] = v;
        return Promise.resolve();
      },
      isDisplayed: () => Promise.resolve(here()),
      isEnabled: () => Promise.resolve(true),
      isExisting: () => Promise.resolve(here()),
      getAttribute: () => Promise.resolve(null),
      getText: () => Promise.resolve(id),
      getLocation: () => Promise.resolve({ x: 10, y: id === "password" ? 20 : 5 }),
      getSize: () => Promise.resolve({ width: 10, height: 5 }),
      waitForDisplayed: () =>
        here() ? Promise.resolve(true) : Promise.reject(new Error(`${id} not displayed`)),
    };
  };
  const client: AppiumClient = {
    $: (s) => Promise.resolve(element(s)),
    back: () => Promise.resolve(log.push("back")),
    execute: (script, args) => {
      if (script === "mobile: getCurrentPackage") return Promise.resolve(state.front);
      log.push(`${script} ${JSON.stringify(args)}`);
      if (script === "mobile: activateApp") state.front = APP;
      return Promise.resolve();
    },
    keys: () => Promise.resolve(),
    getPageSource: () => Promise.resolve(source()),
    takeScreenshot: () => Promise.resolve(WHITE),
    getWindowSize: () => Promise.resolve({ width: 40, height: 40 }),
    performActions: (a) => Promise.resolve(log.push(`gesture ${String(a.length)}`)),
    startRecordingScreen: () => Promise.resolve(),
    stopRecordingScreen: () => Promise.resolve(Buffer.from("mp4").toString("base64")),
    getLogs: () => Promise.resolve([{ message: `ShopApp: signing in with ${DEMO_PASSWORD}` }]),
    deleteSession: () => Promise.resolve(log.push("session closed")),
  };
  return { client, log };
};

const pipeline = async (
  options: { device?: () => Promise<PreparedMobile>; connect?: () => Promise<AppiumClient> } = {},
) => {
  const app = fakeApp();
  const prepared = (): Promise<PreparedMobile> =>
    Promise.resolve({
      ok: true,
      names: ["pixel-8"],
      factories: [
        createAppiumDeviceFactory({
          platform: "android",
          connect: options.connect ?? (() => Promise.resolve(app.client)),
          capabilities: {},
          recording: "always",
          appId: APP,
          deepLinkScheme: "demoshop",
          pollMs: 0,
        }),
      ],
      stop: () => Promise.resolve(void app.log.push("device stopped")),
    });
  const p = await createDemoPipeline({
    ticket: "DEMO-4",
    config: CONFIG,
    ports: { mobileDevice: options.device ?? prepared, sleep: () => Promise.resolve() },
  });
  cleanups.push(p.cleanup);
  expect((await p.run(["fetch", "DEMO-4", "--ref", "shop=main"])).exitCode).toBe(0);
  return { ...p, app };
};
const EXPLORE = ["explore", "DEMO-4", "--mobile", "--goal", "Log in and pay"];
const tool = (name: string, input: Record<string, unknown> = {}): Turn => ({
  tools: [{ name: `explore_${name}`, input }],
});
const answer = (actions: string[]): Turn => ({
  text: JSON.stringify({
    checklist: [{ item: "log in and pay", actions }],
    findings: [],
    summary: "Paying closes the app.",
  }),
});
const LOG_IN: Turn[] = [
  tool("fill_account", { selector: "testid:email", alias: "user:standard", field: "username" }),
  tool("fill_account", { selector: "testid:password", alias: "user:standard", field: "password" }),
];
interface Session {
  mobile?: { platform: string; device: string; app: string };
  endReason: string;
  actions: {
    id: string;
    action: string;
    target: string;
    value?: string;
    ok: boolean;
    error?: string;
    note?: string;
    screenshot?: string;
  }[];
  recordings: string[];
}
const sessionOf = async (runDir: string) =>
  JSON.parse(await readFile(join(runDir, "explore", "S01", "session.json"), "utf8")) as Session;

describe("qajitsu explore --mobile (REQ-EXEC-70)", () => {
  it("REQ-EXEC-70/AC1+AC3+AC4+AC5+AC7: explores the app, types the password unseen, brings the app back when it closes, and promotes to a mobile case", async () => {
    const { run, runDir, app } = await pipeline();
    const result = await run(EXPLORE, {
      script: [
        tool("look"),
        ...LOG_IN,
        tool("tap", { selector: "testid:log-in" }),
        tool("look"),
        tool("swipe", { direction: "up" }),
        tool("long_press", { selector: "xpath:(//android.widget.ImageButton)[1]" }),
        tool("goto", { path: "/cart" }),
        // Only paths of the app: never another site or scheme.
        tool("goto", { path: "https://evil.example.com/" }),
        tool("tap", { selector: "testid:pay" }),
        {
          tools: [
            {
              name: "record_observation",
              input: {
                title: "Pay closes the app",
                kind: "possible-bug",
                severity: "high",
                description: "The app is gone after Pay.",
                steps: ["A03", "A07"],
                expected: "A payment screen",
                actual: "The home screen of the phone",
              },
            },
          ],
        },
        answer(["A03", "A07"]),
      ],
    });
    expect(result.err).toBe("");
    expect(result.exitCode).toBe(0);
    const session = await sessionOf(runDir);
    expect(session.endReason).toBe("finished");
    expect(session.mobile).toMatchObject({ platform: "android", device: "pixel-8", app: APP });
    expect(session.actions.map((a) => [a.action, a.target, a.ok])).toEqual([
      ["fill_account", "testid:email", true],
      ["fill_account", "testid:password", true],
      ["tap", "testid:log-in", true],
      ["swipe", "up", true],
      ["long_press", "xpath:(//android.widget.ImageButton)[1]", true],
      ["goto", "/cart", true],
      ["tap", "testid:pay", true],
    ]);
    expect(session.actions[6]?.note).toBe(
      `the app was no longer in front (${LAUNCHER} was); QAJitsu brought it back`,
    );
    expect(app.log).toContain(`mobile: activateApp {"appId":"${APP}"}`);
    expect(result.out).toMatch(/A07 {2}tap testid:pay → ok \(the app was no longer in front/);
    // The device is released, also the Appium session.
    expect(app.log.slice(-2)).toEqual(["session closed", "device stopped"]);

    // Evidence: a screenshot per action, the recording and the device log, all in the manifest.
    const evidence = join(runDir, "explore", "S01", "evidence");
    expect(session.actions.every((a) => a.screenshot === `${a.id}.png`)).toBe(true);
    expect(session.recordings).toEqual(
      expect.arrayContaining(["recordings/screen.mp4", "recordings/logcat.log"]),
    );
    const manifest = JSON.parse(await readFile(join(evidence, "manifest.json"), "utf8")) as {
      path: string;
    }[];
    expect(manifest.map((m) => m.path)).toEqual(expect.arrayContaining(["A07.png", "recordings/screen.mp4"]));
    // The password field is painted over once it was typed into, and only there.
    const shot = PNG.sync.read(await readFile(join(evidence, "A02.png")));
    const pixel = (x: number, y: number): number => shot.data[(y * shot.width + x) * 4] ?? -1;
    expect([pixel(15, 22), pixel(35, 35)]).toEqual([0, 255]);

    // The password is nowhere: not in the model's prompts, the journal, the device log or the report.
    const files = await Promise.all(
      [
        join(runDir, "journal", "events.jsonl"),
        join(evidence, "recordings", "logcat.log"),
        join(runDir, "explore", "S01", "session.json"),
        join(runDir, "explore", "S01", "report.html"),
      ].map((f) => readFile(f, "utf8")),
    );
    const prompts = JSON.stringify(result.model.mock.doGenerateCalls);
    for (const text of [...files, prompts, result.out]) expect(text).not.toContain(DEMO_PASSWORD);
    expect(files[3]).toContain('<video src="evidence/recordings/screen.mp4"');
    expect(files[3]).toContain(`app ${APP} on pixel-8 (Android)`);
    expect(files[3]).toContain("the app was no longer in front");
    // No results, no statuses: exploration is not test execution.
    expect(await readdir(join(runDir, "results"))).toEqual([]);

    const promoted = await run(["explore", "promote", "DEMO-4", "--session", "S01", "--observation", "O1"]);
    expect(promoted.err).toBe("");
    const plans = (await readdir(join(runDir, "plan"), { recursive: true })).filter((f) => f.includes("v1"));
    const texts = await Promise.all(plans.map((f) => readFile(join(runDir, "plan", f), "utf8")));
    expect(texts.join("\n")).toMatch(/type"?: "?mobile/);
  }, 120_000);

  it("REQ-EXEC-70/AC2: the explorer sees the controls with their selectors, hints and missing labels, and is told it is on a phone", async () => {
    const { run } = await pipeline();
    const result = await run(EXPLORE, {
      script: [
        tool("look"),
        ...LOG_IN,
        tool("tap", { selector: "testid:log-in" }),
        tool("look"),
        answer(["A03"]),
      ],
    });
    expect(result.exitCode).toBe(0);
    const calls = result.model.mock.doGenerateCalls;
    const first = promptOf(result.model, 0);
    expect(first).toContain("You explore a mobile app on a phone");
    expect(first).toContain("The app runs on Android and is open.");
    const seen = promptOf(result.model, calls.length - 1).replaceAll("\\", "");
    expect(seen).toContain('testid:email (EditText, hint "E-mail")');
    expect(seen).toContain('testid:password (EditText, hint "Password", password)');
    expect(seen).toContain('testid:log-in (Button, "Log in")');
    expect(seen).toContain("xpath:(//android.widget.ImageButton)[1] (ImageButton, no label)");
  }, 120_000);

  it("REQ-EXEC-70/AC4: while a typed password is readable no screenshot is kept, and the recording is dropped", async () => {
    const { run, runDir } = await pipeline();
    const result = await run(EXPLORE, {
      script: [
        ...LOG_IN,
        tool("tap", { selector: "testid:show" }),
        // An account the environment does not have is refused before anything is typed.
        tool("fill_account", { selector: "testid:email", alias: "user:nobody", field: "password" }),
        tool("tap", { selector: "testid:log-in" }),
        tool("look"),
        answer(["A04"]),
      ],
    });
    expect(result.exitCode).toBe(0);
    const session = await sessionOf(runDir);
    expect(session.actions.map((a) => a.screenshot)).toEqual(["A01.png", "A02.png", undefined, "A04.png"]);
    expect(session.recordings).not.toContain("recordings/screen.mp4");
    expect(session.recordings).toContain("recordings/logcat.log");
    expect(result.err).toContain("The screen recording is not kept");
    const journal = await readFile(join(runDir, "journal", "events.jsonl"), "utf8");
    expect(journal).toContain('"explore.recording_dropped"');
    expect(journal).toContain('"explore.refused"');
    expect(journal).not.toContain(DEMO_PASSWORD);
  }, 120_000);

  it("REQ-EXEC-70/AC1: no device or no app means no session: exit code 2 with the reason", async () => {
    const noDevice = await pipeline({
      device: () => Promise.resolve({ ok: false, reason: "the emulator did not boot" }),
    });
    const refused = await noDevice.run(EXPLORE);
    expect(refused.exitCode).toBe(2);
    expect(refused.err).toContain(
      "The app cannot be explored: the emulator did not boot; no session started.",
    );
    expect(await readdir(join(noDevice.runDir, "explore")).catch(() => [])).toEqual([]);

    const noApp = await pipeline({ connect: () => Promise.reject(new Error("app not installed")) });
    const broken = await noApp.run(EXPLORE);
    expect(broken.exitCode).toBe(2);
    expect(broken.err).toContain("app not installed");
    expect(noApp.app.log).toEqual(["device stopped"]);
    expect(await readdir(join(noApp.runDir, "explore")).catch(() => [])).toEqual([]);
  }, 120_000);

  it("REQ-EXEC-70/AC1: a bug reported from a mobile session says which app and device to replay it on", () => {
    const base = {
      id: "S01",
      run: "20261227-1000-aaaa",
      environment: { name: "local", baseUrl: "http://localhost:3000" },
    };
    expect(replayHint(base)).toBe(
      "Replay the steps above on http://localhost:3000; the session's report is explore/S01/report.html in run 20261227-1000-aaaa.",
    );
    expect(
      replayHint({ ...base, mobile: { platform: "android", device: "pixel-8", app: APP, version: "1.4.2" } }),
    ).toContain(
      `Replay the steps above in ${APP} 1.4.2 on pixel-8 (Android), environment http://localhost:3000;`,
    );
  });

  it("REQ-EXEC-70/AC6: --mobile and --cli exclude each other, --build needs --mobile, and the branch's app is built only with --build", async () => {
    const p = await createDemoPipeline({
      ticket: "DEMO-4",
      config: [
        `mobile: { android: { app: { source: build, repo: shop, command: [node, build.mjs], output: app.apk }, app_id: ${APP} } }`,
      ],
    });
    cleanups.push(p.cleanup);
    expect((await p.run(["fetch", "DEMO-4", "--ref", "shop=main"])).exitCode).toBe(0);
    const both = await p.run([...EXPLORE, "--cli", "qj"]);
    expect([both.exitCode, both.err]).toEqual([3, expect.stringContaining("OPTION_INVALID")]);
    const buildOnly = await p.run(["explore", "DEMO-4", "--goal", "Look", "--build"]);
    expect([buildOnly.exitCode, buildOnly.err]).toEqual([3, expect.stringContaining("use it with --mobile")]);
    const unbuilt = await p.run(EXPLORE);
    expect(unbuilt.exitCode).toBe(2);
    expect(unbuilt.err).toContain("only with --build");
  }, 120_000);
});
