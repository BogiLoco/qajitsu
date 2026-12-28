import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256, zip } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createCliProject, gitExec } from "../../../../tests/support/cli-project.js";
import { createProgram } from "../program.js";
import type { RuntimePorts } from "../adapters.js";
import type { ReleaseCheckPorts } from "./release-check.js";
import { openLink, readPackageFacts, tryStart, type ReleaseExec, type ToolAnswer } from "./release-facts.js";

const SERVER = "https://api.shop.example";
const ok = (out = ""): ToolAnswer => ({ code: 0, out, err: "" });
const failed = (err: string, code: number | undefined = 1): ToolAnswer => ({ code, out: "", err });

const BADGING = [
  "package: name='dev.shop' versionCode='7' versionName='1.2.0' platformBuildVersionName='14'",
  "uses-permission: name='android.permission.CAMERA'",
  "uses-permission: name='dev.shop.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'",
  "launchable-activity: name='dev.shop.MainActivity'  label='Shop' icon=''",
].join("\n");
const manifest = (...attributes: string[]): string =>
  [
    "N: android=http://schemas.android.com/apk/res/android (line=2)",
    "  E: manifest (line=2)",
    '    A: package="dev.shop" (Raw: "dev.shop")',
    "      E: application (line=20)",
    ...attributes.map((a) => `        A: http://schemas.android.com/apk/res/android:${a}`),
    "          E: activity (line=30)",
    "            A: http://schemas.android.com/apk/res/android:allowBackup(0x01010280)=true",
  ].join("\n");
const TOP = "  topResumedActivity=ActivityRecord{1 u0 dev.shop/.MainActivity t9}";

/** The answers of a healthy release; `edit` replaces the ones whose command contains the key. */
const tools =
  (edit: Record<string, ToolAnswer> = {}, calls: string[] = []): ReleaseExec =>
  (cmd, args) => {
    const line = [cmd.split("/").at(-1), ...args].join(" ");
    calls.push(line);
    const answers: Record<string, ToolAnswer> = {
      ...edit,
      "--print-certs": ok("Signer #1 certificate DN: CN=Shop, O=Shop"),
      "dump badging": ok(BADGING),
      "dump xmltree": ok(manifest("allowBackup(0x01010280)=false")),
      " install ": ok("Performing Streamed Install\nSuccess"),
      pidof: ok("1234\n"),
      "dumpsys activity": ok(TOP),
      "crash -d": ok("--------- beginning of crash"),
    };
    for (const [key, answer] of Object.entries(edit)) answers[key] = answer;
    return Promise.resolve(Object.entries(answers).find(([key]) => line.includes(key))?.[1] ?? ok());
  };

const apkOf = (text: string): Uint8Array =>
  zip([{ name: "lib/arm64-v8a/libapp.so", data: Buffer.from(text) }]);

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const RELEASE = [
  `server: ${SERVER}`,
  "permissions: [android.permission.CAMERA]",
  "backup: forbidden",
  "links: [https://shop.example/terms]",
];
const setup = async (app: string, options: { release?: string[]; exec?: ReleaseExec } = {}) => {
  const { home, project } = await createCliProject([]);
  dirs.push(home);
  const sdk = join(home, "sdk");
  await mkdir(join(sdk, "build-tools", "36.0.0"), { recursive: true });
  const config = join(project, ".qa", "qa.project.yaml");
  const base = (await readFile(config, "utf8")).replace(
    "'http://localhost:3000'",
    "'http://localhost:3000', 'https://shop.example'",
  );
  await writeFile(
    config,
    [
      base,
      "mobile:",
      "  android:",
      "    app: { source: installed }",
      "    app_id: dev.shop",
      `    sdk_root: ${sdk}`,
      ...(app === ""
        ? []
        : ["    release:", ...[`app: ${app}`, ...(options.release ?? RELEASE)].map((l) => `      ${l}`)]),
    ].join("\n"),
  );
  await writeFile(join(project, "app.apk"), apkOf(`\0${SERVER}\0`));
  let stopped = 0;
  const run = async (args: string[]) => {
    let out = "";
    let err = "";
    let exitCode = 0;
    const ports: RuntimePorts & ReleaseCheckPorts = {
      env: { SIGN: "fictional-store-password" },
      home,
      now: () => new Date("2026-12-28T14:00:00Z"),
      random: () => 0.5,
      gitExec,
      fetch: () => Promise.resolve(new Response("<h1>Terms</h1>")),
      releaseExec: options.exec ?? tools(),
      releaseEmulator: () =>
        Promise.resolve({
          serial: "emulator-5580",
          stop: () => {
            stopped++;
            return Promise.resolve();
          },
        }),
      sleep: () => Promise.resolve(),
    };
    const program = createProgram("0.0.0", {
      write: (t) => (out += t),
      writeError: (t) => (err += t),
      cwd: project,
      setExitCode: (c) => (exitCode = c),
      nodeVersion: process.versions.node,
      ports,
    });
    await program.parseAsync(["node", "qj", "release-check", ...args]);
    return { out, err, exitCode };
  };
  const report = join(home, ".qajitsu", "projects", "demo", "exports", "release-check", "20261228T140000");
  const json = async () =>
    JSON.parse(await readFile(join(report, "release-check.json"), "utf8")) as {
      verdict: string;
      file?: { sha256: string; version: string };
      checks: { id: string; result: string; observed: string }[];
    };
  return { home, project, run, report, json, stopped: () => stopped };
};
/** A build script in the repository `demo-shop`, committed or not. */
const buildScript = async (home: string, script: string, commit = true) => {
  const repo = join(home, "git", "demo-org", "demo-shop");
  await writeFile(join(repo, "build.mjs"), script);
  if (!commit) return;
  const g = ["-C", repo, "-c", "user.name=qa", "-c", "user.email=qa@example.com"];
  await gitExec([...g, "add", "."]);
  await gitExec([...g, "commit", "-qm", "build"]);
};
const BUILD =
  "{ source: build, repo: shop, command: [node, build.mjs], output: out.apk, env: { SIGN: 'secret://env/SIGN' } }";
const writeApk = (extra = ""): string =>
  `import { writeFileSync } from "node:fs";\n${extra}\nwriteFileSync("out.apk", Buffer.from("${Buffer.from(apkOf(`\0${SERVER}\0`)).toString("base64")}", "base64"));\n`;

describe("qj release-check (REQ-VER-26)", () => {
  it("REQ-VER-26/AC1+AC6: builds from a clean checkout with --build; READY exits 0 and the report names file, version and commit", async () => {
    const p = await setup(BUILD);
    await buildScript(
      p.home,
      writeApk(
        'if (process.env.SIGN !== "fictional-store-password" || process.env.HOME === undefined) process.exit(1);',
      ),
    );
    const r = await p.run(["--build"]);
    expect(r.err).toBe("");
    expect(r.out).toContain("**READY**: 0 PROBLEM, 0 NOT CHECKED, 10 OK");
    expect(r.exitCode).toBe(0);
    expect(r.out).toMatch(/- Source: build of shop@[0-9a-f]{12}\n/);
    const { file } = await p.json();
    expect(file).toEqual({
      name: "out.apk",
      sha256: sha256(await readFile(join(p.report, "out.apk"))),
      version: "1.2.0 (7)",
    });
    expect((await readdir(p.report)).sort()).toEqual([
      "crash.log",
      "out.apk",
      "release-check.json",
      "release-check.md",
    ]);
    expect(p.stopped()).toBe(1);
  });

  it("REQ-VER-26/AC1: a file only on the developer's disk breaks the clean build; --ref @working-tree has it", async () => {
    const p = await setup(BUILD);
    await buildScript(p.home, writeApk(), false);
    const clean = await p.run(["--build"]);
    expect(clean.exitCode).toBe(1);
    const { checks, file } = await p.json();
    expect(file).toBeUndefined();
    expect(checks.find((c) => c.id === "clean-build")).toMatchObject({
      result: "PROBLEM",
      observed: expect.stringContaining("App build failed") as string,
    });
    expect(checks.find((c) => c.id === "starts")?.result).toBe("NOT CHECKED");
    expect(checks.find((c) => c.id === "links")?.result).toBe("OK");
    const frozen = await p.run(["--build", "--ref", "@working-tree"]);
    expect(frozen.exitCode).toBe(0);
    expect(frozen.out).toContain("a frozen working tree, not a commit");
  });

  it("REQ-VER-26/AC1: a secret the build prints is masked in the report", async () => {
    const p = await setup(BUILD);
    await buildScript(p.home, "console.error('store password ' + process.env.SIGN); process.exit(1);");
    const r = await p.run(["--build"]);
    expect(r.exitCode).toBe(1);
    expect(r.out).toContain("store password");
    expect(r.out + (await readFile(join(p.report, "release-check.json"), "utf8"))).not.toContain(
      "fictional-store-password",
    );
  });

  it("REQ-VER-26/AC1+AC5: a ready file is INCOMPLETE, exit 2: nobody saw it being built", async () => {
    const p = await setup("{ source: file, path: app.apk }");
    for (const args of [[], ["--apk", "app.apk"]]) {
      const r = await p.run(args);
      expect(r.exitCode).toBe(2);
      expect(r.out).toContain("**INCOMPLETE**: 0 PROBLEM, 1 NOT CHECKED, 9 OK");
    }
  });

  it("REQ-VER-26/AC5+AC6: a problem exits 1; settings left out are NOT CHECKED", async () => {
    const p = await setup("{ source: file, path: app.apk }", {
      release: [],
      exec: tools({ "--print-certs": ok("Signer #1 certificate DN: C=US, O=Android, CN=Android Debug") }),
    });
    const r = await p.run([]);
    expect(r.exitCode).toBe(1);
    expect(
      (await p.json()).checks.filter((c) => c.result !== "OK").map((c) => `${c.id} ${c.result}`),
    ).toEqual([
      "clean-build NOT CHECKED",
      "signed PROBLEM",
      "permissions NOT CHECKED",
      "backup NOT CHECKED",
      "server NOT CHECKED",
      "links NOT CHECKED",
    ]);
  });

  it("REQ-VER-26/AC6: errors exit 3 and say what to do", async () => {
    const build = await setup(BUILD);
    const noBuild = await build.run([]);
    expect(noBuild.exitCode).toBe(3);
    expect(noBuild.err).toContain("only with --build");
    expect(existsSync(join(build.report, "release-check.json"))).toBe(false);
    const none = await setup("");
    expect((await none.run([])).err).toContain("RELEASE_APP_REQUIRED");
    expect((await none.run(["--apk", "missing.apk"])).err).toContain("APP_NOT_FOUND");
    expect((await none.run(["--apk", "app.apk", "--ref", "main"])).err).toContain("REF_WITHOUT_BUILD");
    expect((await none.run(["--apk", "app.apk"])).exitCode).toBe(2);
  });
});

describe("facts of the package (REQ-VER-26/AC2)", () => {
  const read = async (edit: Record<string, ToolAnswer>, text = `\0${SERVER}\0`) => {
    const p = await setup("");
    const apk = join(p.project, "x.apk");
    await writeFile(apk, text === "" ? "not a zip" : apkOf(text));
    return readPackageFacts({
      apk,
      aapt2: "aapt2",
      apksigner: "apksigner",
      exec: tools(edit),
      appId: "dev.shop",
      addresses: [SERVER, "10.0.2.2"],
    });
  };

  it("REQ-VER-26/AC2: unsigned is a fact; a tool that cannot run is unknown", async () => {
    expect(
      (await read({ "--print-certs": failed("DOES NOT VERIFY\nERROR: Missing META-INF") })).signers,
    ).toEqual({
      value: [],
    });
    expect((await read({ "--print-certs": failed("Unable to locate a Java Runtime.") })).signers).toEqual({
      unknown: "apksigner gave no answer: Unable to locate a Java Runtime.",
    });
    expect((await read({ "--print-certs": ok("") })).signers).toHaveProperty("unknown");
    const noTool = await read({
      "dump ": failed("", undefined),
      "dump badging": failed("", undefined),
      "dump xmltree": failed(""),
    });
    for (const key of ["appId", "debuggable", "permissions", "backup"] as const)
      expect(noTool[key], key).toHaveProperty("unknown");
  });

  it("REQ-VER-26/AC2: reads backup from the application element only", async () => {
    const backup = async (...a: string[]) => (await read({ "dump xmltree": ok(manifest(...a)) })).backup;
    expect(await backup("allowBackup(0x01010280)=false")).toEqual({ value: "forbidden" });
    expect(await backup('label(0x01010001)="Shop"')).toEqual({ value: "allowed" });
    expect(
      await backup("allowBackup(0x01010280)=true", "dataExtractionRules(0x01010649)=@0x7f0a0001"),
    ).toEqual({
      value: "rules",
    });
    expect(await backup("allowBackup(0x01010280)=@0x7f050001")).toHaveProperty("unknown");
  });

  it("REQ-VER-26/AC2: finds whole addresses only, in any encoding, and names the file", async () => {
    const found = async (text: string) => (await read({}, text)).addresses;
    expect(await found("x\0http://10.0.2.2:3000\0")).toEqual({
      value: [{ address: "10.0.2.2", where: "lib/arm64-v8a/libapp.so" }],
    });
    expect(await found(Buffer.from("|10.0.2.2|", "utf16le").toString("latin1"))).toMatchObject({
      value: [{ address: "10.0.2.2" }],
    });
    expect(await found(`110.0.2.2 10.0.2.21 1.10.0.2.2 ${SERVER}.evil.example`)).toEqual({ value: [] });
    expect(await found("")).toHaveProperty("unknown");
  });
});

describe("the start on an emulator (REQ-VER-26/AC3)", () => {
  const start = async (
    edit: Record<string, ToolAnswer>,
    activity: string | undefined = "dev.shop.MainActivity",
  ) => {
    const calls: string[] = [];
    const exec = tools(edit, calls);
    const waited: number[] = [];
    const facts = await tryStart({
      adb: (args) => exec("adb", args),
      apk: "app.apk",
      appId: "dev.shop",
      activity,
      seconds: 7,
      sleep: (ms) => {
        waited.push(ms);
        return Promise.resolve();
      },
      screenshot: "start.png",
    });
    return { ...facts, calls, waited };
  };

  it("REQ-VER-26/AC3: installs, opens, waits the configured time, keeps screenshot and crash log", async () => {
    const r = await start({});
    expect(r.start).toEqual({ value: { ok: true, detail: "in front, no crash 7 s after the start" } });
    expect(r.waited).toEqual([7000]);
    expect(r.crashLog).toContain("beginning of crash");
    expect(r.calls).toContain("adb shell am start -W -n dev.shop/dev.shop.MainActivity");
    // An older version left on the emulator wakes up at boot; replaced at that moment it crashes, not the release.
    const at = (part: string) => r.calls.findIndex((c) => c.includes(part));
    expect(at("wait-for-broadcast-idle")).toBeGreaterThanOrEqual(0);
    expect(at("wait-for-broadcast-idle")).toBeLessThan(at("uninstall"));
    expect(r.calls).toContain("adb pull /data/local/tmp/qajitsu-release-check.png start.png");
  });

  it("REQ-VER-26/AC3: a crash, a dead process and another app in front are problems", async () => {
    const crash =
      "E AndroidRuntime: Process: dev.shop, PID: 9\nE AndroidRuntime: java.lang.NoSuchMethodError: no a()";
    for (const [edit, detail] of [
      [{ "crash -d": ok(crash) }, "the app crashed: java.lang.NoSuchMethodError: no a()"],
      [{ pidof: ok("none\n") }, "the app is not running 7 s after the start"],
      [
        { "dumpsys activity": ok("topResumedActivity=ActivityRecord{1 u0 com.launcher/.Home t1}") },
        "com.launcher is in front 7 s after the start",
      ],
      [
        { " install ": failed("Failure [INSTALL_PARSE_FAILED_NO_CERTIFICATES: x]") },
        "Android refuses to install it: INSTALL_PARSE_FAILED_NO_CERTIFICATES",
      ],
    ] as const)
      expect((await start(edit)).start).toEqual({ value: { ok: false, detail } });
    // A crash of another app is not this app's crash.
    expect((await start({ "crash -d": ok("Process: dev.shopping, PID: 9") })).start).toMatchObject({
      value: { ok: true },
    });
  });

  it("REQ-VER-26/AC3+AC5: what the emulator does not answer is unknown", async () => {
    for (const edit of [
      { " install ": failed("Failure [INSTALL_FAILED_NO_MATCHING_ABIS: x]") },
      { pidof: failed("device offline") },
      { "dumpsys activity": ok("") },
      { "crash -d": failed("device offline") },
    ])
      expect((await start(edit as Record<string, ToolAnswer>)).start, JSON.stringify(edit)).toHaveProperty(
        "unknown",
      );
    expect((await start({}, "x; rm -rf /")).start).toHaveProperty("unknown");
  });

  it("REQ-VER-26/AC3: a permission question of the app is a start", async () => {
    const top = ok("topResumedActivity=ActivityRecord{1 u0 com.android.permissioncontroller/.Grant t1}");
    expect((await start({ "dumpsys activity": top })).start).toEqual({
      value: { ok: true, detail: "asks for a permission, no crash 7 s after the start" },
    });
  });
});

describe("links (REQ-VER-26/AC4)", () => {
  const open = (answers: Record<string, () => Response>) => {
    const asked: string[] = [];
    return {
      asked,
      outcome: openLink("https://shop.example/terms", ["https://shop.example"], (input) => {
        const url = input instanceof Request ? input.url : String(input);
        asked.push(url);
        const answer = answers[url];
        return answer ? Promise.resolve(answer()) : Promise.reject(new Error("no such host"));
      }),
    };
  };
  const to = (location: string) => () => new Response(null, { status: 302, headers: { location } });

  it("REQ-VER-26/AC4: follows redirects only to allowlisted hosts over HTTPS", async () => {
    const good = open({
      "https://shop.example/terms": to("/en/terms"),
      "https://shop.example/en/terms": () => new Response("Terms"),
    });
    expect(await good.outcome).toEqual({ value: { ok: true, detail: "HTTP 200" } });
    const away = open({ "https://shop.example/terms": to("https://other.example/") });
    expect(await away.outcome).toEqual({ unknown: "https://other.example is not in environments.allowlist" });
    expect(away.asked).toEqual(["https://shop.example/terms"]);
    expect(await open({ "https://shop.example/terms": to("http://shop.example/") }).outcome).toEqual({
      value: { ok: false, detail: "leads to http://shop.example without HTTPS" },
    });
    expect(await open({ "https://shop.example/terms": to("/terms") }).outcome).toEqual({
      value: { ok: false, detail: "more than 5 redirects" },
    });
  });

  it("REQ-VER-26/AC4+AC5: an HTTP error or an empty page is a problem, no network is unknown", async () => {
    expect(
      await open({ "https://shop.example/terms": () => new Response("x", { status: 404 }) }).outcome,
    ).toEqual({
      value: { ok: false, detail: "HTTP 404" },
    });
    expect(await open({ "https://shop.example/terms": () => new Response(" ") }).outcome).toEqual({
      value: { ok: false, detail: "HTTP 200, an empty page" },
    });
    expect(await open({}).outcome).toEqual({ unknown: "no answer: no such host" });
  });
});
