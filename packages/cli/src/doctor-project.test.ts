import { mkdir, chmod, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { createBuildProject } from "../../../tests/support/cli-build.js";
import type { Turn } from "../../../tests/support/mock-model.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

describe("doctor project checks (REQ-GEN-03/AC2)", () => {
  it("REQ-GEN-03/AC2: secrets by reference only, Jira and code host access online, mobile tooling", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    const offline = await p.run(["doctor"]);
    expect(offline.out).toContain("✔ secrets:");
    expect(offline.out).not.toContain("✔ jira");
    const online = await p.run(["doctor", "--online"]);
    expect(online.out).toMatch(/✔ jira: ticket files in .+tickets/);
    expect(online.out).toMatch(/✔ code host local: repositories under/);
    expect(online.exitCode).toBe(0);
    // A secret that cannot be resolved is named by its reference, never by a value.
    const yaml = join(p.project, ".qa", "qa.project.yaml");
    await writeFile(
      yaml,
      (await readFile(yaml, "utf8")).replace(
        "secret://env/DEMO_USER_PASSWORD",
        "secret://env/NOT_SET_ANYWHERE",
      ) +
        "\nmobile:\n  appium: { bin: ./missing-appium }\n  android: { app: { source: path, repo: shop, path: a.apk }, app_id: a.b, sdk_root: /nonexistent/sdk }\n",
    );
    const broken = await p.run(["doctor"]);
    expect(broken.exitCode).toBe(3);
    expect(broken.out).toContain("✘ secrets: cannot resolve secret://env/NOT_SET_ANYWHERE");
    expect(broken.out).toContain("✘ android: missing /nonexistent/sdk/platform-tools/adb");
    expect(broken.out).toMatch(/✘ appium: .*missing-appium not found/);
  }, 120_000);
});

describe("versions in doctor (REQ-GEN-03/AC4+AC5)", () => {
  it("REQ-GEN-03/AC4+AC5: tool versions and the application's mirror, default branch, latest run and remote", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    const fresh = await p.run(["doctor"]);
    expect(fresh.out).toContain("Versions:");
    expect(fresh.out).toMatch(/✔ node +v22\.22\.0/);
    expect(fresh.out).toMatch(/✔ git +\d+\.\d+/);
    expect(fresh.out).toContain("Application under test:");
    expect(fresh.out).toMatch(/✔ shop +no mirror yet \(qj fetch downloads it\) · no run yet/);

    const dir = await p.prepare();
    await p.run(["run", "DEMO-1", "--build"]);
    const runId = dir.split("/").at(-1) ?? "";
    const record = JSON.parse(await readFile(join(dir, "run.json"), "utf8")) as {
      repos: { shop: { sha: string } };
      data: { versions: Record<string, string> };
    };
    const sha = record.repos.shop.sha;
    const after = await p.run(["doctor", "--online"]);
    expect(after.out).toMatch(
      new RegExp(
        `✔ shop +mirror updated [\\d-]+ [\\d:]+ · main [0-9a-f]{12} · last run ${sha.slice(0, 12)} \\(DEMO-1 ${runId}\\)`,
      ),
    );
    expect(after.out).toMatch(/✔ shop remote +main [0-9a-f]{12}, the mirror is up to date/);
    expect(after.exitCode).toBe(0);

    // REQ-OBS-10/AC1: the run recorded what it was tested with.
    expect(record.data.versions).toMatchObject({ node: process.version, "model default": "mock/scripted" });
    expect(record.data.versions["qajitsu"]).toMatch(/^\d+\.\d+\.\d+/);
    expect(Object.keys(record.data.versions)).toEqual(expect.arrayContaining(["os", "git"]));
    // The app runs as a managed process, not in Docker: Docker is not recorded for this project.
    expect(record.data.versions["docker"]).toBeUndefined();

    // A mirror that cannot be read is an error with the fix.
    const mirror = join(p.home, "cache", "local", "demo-org", "demo-shop.git");
    await rm(join(mirror, "refs"), { recursive: true, force: true });
    await rm(join(mirror, "packed-refs"), { force: true });
    const broken = await p.run(["doctor"]);
    expect(broken.exitCode).toBe(3);
    expect(broken.out).toMatch(
      /✘ shop: the mirror .+demo-shop\.git cannot be read; fix: qj clean --project, then qj fetch downloads it again/,
    );
  }, 240_000);

  it("REQ-GEN-03/AC5: deployed versions per environment online, and where the mobile app comes from", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    const env = join(p.project, ".qa", "envs", "local.yaml");
    await writeFile(env, `${await readFile(env, "utf8")}version_path: /version\n`);
    const yaml = join(p.project, ".qa", "qa.project.yaml");
    await writeFile(
      yaml,
      `${await readFile(yaml, "utf8")}\nmobile:\n  android: { app: { source: build, repo: shop, command: [node, android/build.mjs], output: android/app.apk }, app_id: a.b }\n`,
    );
    const r = await p.run(["doctor", "--online"]);
    expect(r.out).toMatch(
      /✔ env local +deployed version unknown \(http:\/\/localhost:3000\/version did not answer with a commit\)/,
    );
    expect(r.out).toMatch(
      /✔ android app +built in the shop worktree of each run: node android\/build\.mjs → android\/app\.apk/,
    );
  }, 120_000);

  it("REQ-EXEC-23/AC4: an app file that is not there fails with the path; one that is there passes", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    const yaml = join(p.project, ".qa", "qa.project.yaml");
    await writeFile(
      yaml,
      `${await readFile(yaml, "utf8")}\nmobile:\n  android: { app: { source: file, path: builds/app.apk }, app_id: a.b }\n`,
    );
    const file = join(p.project, "builds", "app.apk");
    const missing = await p.run(["doctor"]);
    expect(missing.out).toContain(`✘ android app: file ${file} not found`);
    await mkdir(join(p.project, "builds"));
    await writeFile(file, "apk");
    const present = await p.run(["doctor"]);
    expect(present.out).toMatch(/✔ android app +file builds\/app\.apk/);
    expect(present.out).not.toContain("✘ android app");
  }, 120_000);
});

describe("consistent doctor output and exit codes (REQ-GEN-08)", () => {
  const brokenMobile =
    "\nmobile:\n  appium: { bin: ./missing-appium }\n  android: { app: { source: path, repo: shop, path: a.apk }, app_id: a.b, sdk_root: /nonexistent/sdk, emulator: { avd: qa, system_image: 'system-images;android-34;google_apis;arm64-v8a' } }\n";
  const withConfig = async (p: { project: string }, extra: string) => {
    const yaml = join(p.project, ".qa", "qa.project.yaml");
    await writeFile(yaml, (await readFile(yaml, "utf8")) + extra);
  };

  it("REQ-GEN-08/AC1: a missing Android SDK and Appium are reported once each, with the command that installs them", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    await withConfig(p, brokenMobile);
    const r = await p.run(["doctor"]);
    expect(r.exitCode).toBe(3);
    const checks = r.out.split("\nVersions:")[0] ?? "";
    expect(checks).toMatch(
      /✘ android: missing \/nonexistent\/sdk\/platform-tools\/adb.*; install: qj setup --only android/,
    );
    expect(checks).toMatch(
      /✘ appium: .*missing-appium not found; install: qj setup --only appium,uiautomator2/,
    );
    expect(checks).not.toContain("✘ android sdk:");
    expect(checks).not.toContain("✘ emulator:");
    expect(checks).not.toContain("✘ appium uiautomator2:");
    // The versions table still lists them, pointing at the check above instead of repeating it.
    expect(r.out).toMatch(/✘ android sdk +not found \(see android above\)/);
    expect(r.out).toMatch(/✘ appium uiautomator2 +not found \(see appium above\)/);
  }, 120_000);

  it("REQ-GEN-08/AC2: doctor --models judges only the models, the approval flow's model included", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    await withConfig(p, `${brokenMobile}approval: { flow: [model, person], model: mock/approver }\n`);
    const probe: Turn[] = [{ tools: [{ name: "ping", input: { value: "ok" } }] }, { text: "done" }];
    const r = await p.run(["doctor", "--models"], Array.from({ length: 12 }, () => probe).flat());
    expect(r.out).toContain("✔ approver: mock/approver ok");
    expect(r.out).not.toContain("android");
    expect(r.exitCode).toBe(0);
    const both = await p.run(["doctor", "--models", "--online"]);
    expect(both.exitCode).toBe(3);
    expect(both.err).toContain(
      "--models checks only the models: run 'qj doctor --online' or 'qj doctor --fix' on its own.",
    );
  }, 120_000);

  it("REQ-GEN-08/AC3: a .env.local others can read is a warning with the fix, never with its content", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    const file = join(p.project, ".env.local");
    await writeFile(file, "SOME_TOKEN=do-not-print-me\n", { mode: 0o644 });
    await chmod(file, 0o644);
    const open = await p.run(["doctor"]);
    expect(open.out).toContain(
      `! secrets file: ${file} can be read by other users of this machine (mode 644); fix: chmod 600 ${file}`,
    );
    expect(open.out).not.toContain("do-not-print-me");
    expect(open.exitCode).toBe(0);
    await chmod(file, 0o600);
    expect((await p.run(["doctor"])).out).not.toContain("secrets file");
  }, 120_000);
});

describe("doctor and plain-http model providers (REQ-LLM-16)", () => {
  it("REQ-LLM-16/AC2: a provider with insecure_http is a warning naming it and its address", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    const file = join(p.project, ".qa", "qa.project.yaml");
    const doc = parseDocument(await readFile(file, "utf8"));
    doc.setIn(
      ["models", "providers", "box"],
      doc.createNode({ type: "ollama", base_url: "http://gpu-box.lan:11434", insecure_http: true }),
    );
    // Once providers are declared, every role names one of them.
    doc.setIn(["models", "roles", "default"], "box/qwen3:4b");
    await writeFile(file, doc.toString());
    const r = await p.run(["doctor"]);
    expect(r.out).toContain(
      "! model provider box: plain http to http://gpu-box.lan:11434 (insecure_http: true): its key, tickets and code travel unencrypted",
    );
    doc.deleteIn(["models", "providers", "box"]);
    doc.setIn(["models", "roles", "default"], "mock/scripted");
    await writeFile(file, doc.toString());
    expect((await p.run(["doctor"])).out).not.toContain("plain http");
  }, 120_000);
});

describe("doctor --models with an API key (REQ-LLM-09/AC5)", () => {
  it("REQ-LLM-09/AC5: a rejected key is an error that names its variable, never its value", async () => {
    const key = "sk-ant-do-not-print-123";
    const rejecting = (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            type: "error",
            error: { type: "authentication_error", message: `invalid x-api-key ${key}` },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
      )) as typeof fetch;
    const p = await createBuildProject(undefined, { ports: { fetch: rejecting } });
    cleanups.push(p.cleanup);
    const yaml = join(p.project, ".qa", "qa.project.yaml");
    await writeFile(
      yaml,
      (await readFile(yaml, "utf8")).replace(
        "models: { roles: { default: mock/scripted } }",
        "models: { providers: { anthropic: { type: anthropic, api_key: 'secret://env/ANTHROPIC_API_KEY' } }, roles: { default: anthropic/claude-sonnet-5-5 } }",
      ),
    );
    const r = await p.run(["doctor", "--models"], undefined, { env: { ANTHROPIC_API_KEY: key } });
    expect(r.exitCode).toBe(3);
    expect(r.out).toContain(
      "✘ analyst: anthropic/claude-sonnet-5-5 unreachable: the provider rejected the key in ANTHROPIC_API_KEY",
    );
    expect(r.out + r.err).not.toContain(key);
  }, 120_000);
});

describe("doctor with an invalid configuration (REQ-GEN-08/AC1, REQ-CFG-01)", () => {
  it("REQ-GEN-08/AC1: the configuration check appears once, failed, with what is wrong", async () => {
    const p = await createBuildProject();
    cleanups.push(p.cleanup);
    const yaml = join(p.project, ".qa", "qa.project.yaml");
    await writeFile(yaml, `${await readFile(yaml, "utf8")}\ndecision: { tolerate: { high: [FAILED] } }\n`);
    const r = await p.run(["doctor"]);
    expect(r.exitCode).toBe(3);
    expect(r.out.match(/project config:/g)).toHaveLength(1);
    expect(r.out).toMatch(
      /✘ project config: Invalid configuration in .*qa\.project\.yaml:\n {2}- decision\.tolerate: .*high/,
    );
  }, 120_000);
});
