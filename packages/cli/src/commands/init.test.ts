import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseProjectConfig } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { gitExec } from "../../../../tests/support/cli-project.js";
import { createProgram } from "../program.js";
import { codeHostFromRemote, detectProject } from "./init.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** An unrelated project: a web shop with a GitHub remote, a compose file and an OpenAPI document. */
const otherProject = async () => {
  const home = await mkdtemp(join(tmpdir(), "qj-init-"));
  dirs.push(home);
  const repo = join(home, "work", "Pet-Clinic");
  await mkdir(join(repo, "docs"), { recursive: true });
  await gitExec(["init", "-q", repo]);
  await gitExec(["-C", repo, "remote", "add", "origin", "git@github.com:vet-org/pet-clinic.git"]);
  await writeFile(join(repo, "package.json"), JSON.stringify({ dependencies: { react: "^19.0.0" } }));
  await writeFile(join(repo, "docs", "openapi.yaml"), "openapi: 3.0.3\n");
  await writeFile(
    join(repo, "compose.yaml"),
    "services:\n  web:\n    build: .\n    ports: ['8080:80']\n  db:\n    image: postgres\n    expose: ['5432']\n  worker:\n    image: x\n",
  );
  return repo;
};

/**
 * Tools as an installed machine reports them. Without it a test probes the real machine's tools, each with a 15 s
 * limit: on a slow CI runner a few slow answers passed the 30 s test timeout (Release run of 2026-12-17).
 */
const installedTools = (cmd: string, args: readonly string[]): Promise<string | undefined> =>
  Promise.resolve(
    cmd === "docker" && args[0] === "compose"
      ? "v2.29.0"
      : cmd === "docker"
        ? "Docker version 27.0.0, build abc1234"
        : cmd === "git"
          ? "git version 2.47.0"
          : cmd === "java"
            ? 'openjdk version "17.0.12" 2024-07-16'
            : args.includes("--json")
              ? "{}"
              : "1.0.0",
  );

const run = async (
  cwd: string,
  args: string[],
  answers?: string[],
  env: Readonly<Record<string, string>> = {},
  versionExec?: (cmd: string, args: readonly string[]) => Promise<string | undefined>,
) => {
  let out = "";
  let err = "";
  let exitCode = 0;
  const queue = [...(answers ?? [])];
  await createProgram("1.0.0", {
    write: (t) => (out += t),
    writeError: (t) => (err += t),
    cwd,
    nodeVersion: "v22.22.0",
    setExitCode: (c) => (exitCode = c),
    ...(answers ? { ask: () => Promise.resolve(queue.shift() ?? "") } : {}),
    ports: {
      env: { QAJITSU_HOME: join(dirname(cwd), ".qajitsu-test"), ...env },
      home: dirname(cwd),
      now: () => new Date("2026-10-06T09:00:00Z"),
      random: () => 0,
      fetch: globalThis.fetch,
      gitExec: () => Promise.resolve({ stdout: "", stderr: "" }),
      versionExec: versionExec ?? installedTools,
    },
  })
    .exitOverride()
    .parseAsync(["node", "qj", ...args]);
  return { out, err, exitCode };
};

describe("qajitsu init (REQ-GEN-03/AC3)", () => {
  it("REQ-GEN-08/AC1 + REQ-PRJ-02/AC3: init names the same missing tools as doctor (Docker without its Compose plugin)", async () => {
    const repo = await otherProject();
    const noCompose = (cmd: string, args: readonly string[]) =>
      Promise.resolve(
        cmd === "docker" && args[0] === "compose"
          ? undefined
          : cmd === "docker"
            ? "Docker version 24.0.6"
            : "1.0.0",
      );
    const r = await run(
      repo,
      ["init", "pet-clinic", "--yes", "--env-url", "http://localhost:8080"],
      undefined,
      {},
      noCompose,
    );
    expect(r.out).toMatch(
      /NOT READY:[\s\S]*✘ compose: not found \(needed for --build with compose services\); install: qj setup --only docker/,
    );
    const doctor = await run(repo, ["doctor"], undefined, {}, noCompose);
    expect(doctor.out).toContain("✘ compose: not found (needed for --build with compose services)");
  });

  it("REQ-GEN-08/AC1: whether Docker is there is asked through the same port as every other tool", async () => {
    // Without Docker at all, init and doctor say so, whether or not the machine running the test has Docker.
    const repo = await otherProject();
    const noDocker = (cmd: string) => Promise.resolve(cmd === "docker" ? undefined : "1.0.0");
    const r = await run(
      repo,
      ["init", "pet-clinic", "--yes", "--env-url", "http://localhost:8080"],
      undefined,
      {},
      noDocker,
    );
    expect(r.out).toMatch(/NOT READY:[\s\S]*✘ docker: docker is not available \(needed by --build\)/);
    const doctor = await run(repo, ["doctor"], undefined, {}, noDocker);
    expect(doctor.out).toContain("docker is not available (needed by --build)");
  });

  it("REQ-GEN-03/AC3 + REQ-PRJ-02/AC2+AC3+AC5: onboards an unrelated project interactively, detecting host, compose, OpenAPI and test types", async () => {
    const repo = await otherProject();
    const r = await run(
      repo,
      ["init", "pet-clinic"],
      ["https://vets.atlassian.net", "vet", "http://localhost:8080"],
    );
    expect(r.err).toBe("");
    // REQ-PRJ-02/AC3: registered, but not ready until the Jira and GitHub tokens exist.
    expect(r.exitCode).toBe(2);
    expect(r.out).toContain("Project pet-clinic registered");
    expect(r.out).toContain("ticket prefixes: VET");
    expect(r.out).toMatch(/NOT READY:\n\s+✘ .*JIRA_TOKEN/);
    // Exploratory testing F2: the project list reports the same readiness, not "ready" because the config loads.
    const listed = await run(repo, ["projects", "list"]);
    expect(listed.out).toMatch(/pet-clinic {2}not ready \(.*secrets.*\)/);
    expect(r.out).toContain(
      "Detected: github repository vet-org/pet-clinic; tests: api, web; compose.yaml with 3 service(s); OpenAPI docs/openapi.yaml",
    );
    const raw = parse(await readFile(join(repo, ".qa", "qa.project.yaml"), "utf8")) as unknown;
    const config = parseProjectConfig(raw);
    expect(config).toMatchObject({
      project: "pet-clinic",
      jira: {
        type: "cloud",
        base_url: "https://vets.atlassian.net",
        project_key: "VET",
        token: "secret://env/JIRA_TOKEN",
      },
      code_hosts: { github: { type: "github", token: "secret://env/GITHUB_TOKEN" } },
      repos: { "pet-clinic": { host: "github", path: "vet-org/pet-clinic", openapi: "docs/openapi.yaml" } },
      environments: { default: "local", allowlist: ["http://localhost:8080"] },
      services: { web: { kind: "compose", port: 80 }, db: { kind: "compose", port: 5432 } },
      build: { repo: "pet-clinic", compose_file: "compose.yaml", base_service: "web" },
      test_types: ["api", "web"],
    });
    expect(await readFile(join(repo, ".qa", "envs", "local.yaml"), "utf8")).toContain(
      "base_url: http://localhost:8080",
    );
    // The generated project is the active one: doctor finds it.
    expect((await run(repo, ["doctor"])).out).toContain("✔ project config");
    // REQ-PRJ-02/AC5: re-running init changes nothing without --force.
    const again = await run(repo, ["init", "pet-clinic", "--yes"]);
    expect(again.out).toContain("already exists");
    expect(again.exitCode).toBe(0);
  });

  it("REQ-GEN-03/AC3: hosts from remotes; local repositories without a remote; mobile projects", async () => {
    expect(codeHostFromRemote("https://github.com/a/b.git", "/x/y")).toEqual({ type: "github", path: "a/b" });
    expect(codeHostFromRemote("git@gitlab.example.com:group/sub/app.git", "/x/y")).toEqual({
      type: "gitlab",
      path: "group/sub/app",
      baseUrl: "https://gitlab.example.com",
    });
    expect(codeHostFromRemote("https://gitlab.com/g/a", "/x/y")).toEqual({ type: "gitlab", path: "g/a" });
    expect(codeHostFromRemote(undefined, "/home/u/git/org/app")).toEqual({
      type: "local",
      root: "/home/u/git",
      path: "org/app",
    });
    expect(codeHostFromRemote("https://bitbucket.org/a/b.git", "/home/u/org/app")).toMatchObject({
      type: "local",
    });
    const home = await mkdtemp(join(tmpdir(), "qj-init-"));
    dirs.push(home);
    const app = join(home, "org", "mobile-app");
    await mkdir(join(app, "android"), { recursive: true });
    const d = await detectProject(app);
    expect(d).toMatchObject({
      name: "mobile-app",
      testTypes: ["api", "mobile"],
      codeHost: { type: "local", path: "org/mobile-app" },
    });
    expect(d.composeFile).toBeUndefined();
    const r = await run(app, ["init", "mobile-app", "--yes", "--env-url", "http://127.0.0.1:9000"]);
    expect(r.out).toContain("Project mobile-app registered");
    expect(parse(await readFile(join(app, ".qa", "qa.project.yaml"), "utf8"))).toMatchObject({
      code_hosts: { local: { type: "local", root: home } },
      test_types: ["api", "mobile"],
    });
    const fresh = join(home, "org", "other-app");
    await mkdir(fresh, { recursive: true });
    expect((await run(fresh, ["init", "other-app", "--yes", "--env-url", "not a url"])).exitCode).toBe(3);
  });

  it("REQ-GEN-03/AC6: init warns when .env.local would be committed, and only then", async () => {
    const home = await mkdtemp(join(tmpdir(), "qj-init-"));
    dirs.push(home);
    const warning = "Warning: .env.local is not ignored by git";
    const tracked = join(home, "org", "tracked");
    await mkdir(tracked, { recursive: true });
    await gitExec(["init", "-q", tracked]);
    const r = await run(tracked, ["init", "tracked", "--yes", "--env-url", "http://127.0.0.1:9000"]);
    expect(r.exitCode).toBe(0);
    expect(r.out).toContain(warning);
    expect(r.out).toContain("add .env.local to .gitignore");
    expect(await readdir(tracked)).not.toContain(".gitignore");
    const ignored = join(home, "org", "ignored");
    await mkdir(ignored, { recursive: true });
    await gitExec(["init", "-q", ignored]);
    await writeFile(join(ignored, ".gitignore"), ".env*\n");
    const s = await run(ignored, ["init", "ignored", "--yes", "--env-url", "http://127.0.0.1:9000"]);
    expect(s.exitCode).toBe(0);
    expect(s.out).not.toContain(warning);
    const plain = join(home, "plain");
    await mkdir(plain, { recursive: true });
    const p = await run(plain, ["init", "plain", "--yes", "--env-url", "http://127.0.0.1:9000"]);
    expect(p.exitCode).toBe(0);
    expect(p.out).not.toContain(warning);
  });

  it("REQ-PRJ-02/AC1+AC2+AC4+AC6 + REQ-PRJ-03/AC1+AC2+AC4+AC5: init links an existing .qa/, use switches, projects lists; tickets pick their project", async () => {
    const root = await mkdtemp(join(tmpdir(), "qj-projects-"));
    dirs.push(root);
    const link = async (name: string, key: string) => {
      const dir = join(root, name);
      await mkdir(join(dir, ".qa"), { recursive: true });
      await writeFile(
        join(dir, ".qa", "qa.project.yaml"),
        `project: ${name}\njira: { type: file, tickets_dir: t, project_key: ${key} }\n`,
      );
      return dir;
    };
    const bank = await link("bank", "BANK");
    const shop = await link("shop", "SHOP");
    const linked = await run(bank, ["init", "bank", "--yes"]);
    expect(linked.exitCode).toBe(0);
    expect(linked.out).toContain("active project: yes");
    expect(await readdir(join(root, ".qajitsu-test", "projects", "bank"))).toEqual(
      expect.arrayContaining(["runs", "cache", "knowledge", "exports", "logs", "project.yaml"]),
    );
    // REQ-PRJ-02/AC4: --no-use keeps the active project.
    const shopInit = await run(shop, [
      "init",
      "shop",
      "--yes",
      "--no-use",
      "--jira-prefix",
      "SHOP",
      "--jira-prefix",
      "store",
    ]);
    expect(shopInit.out).toContain("active project: no");
    expect(shopInit.out).toContain("ticket prefixes: SHOP, STORE");
    // REQ-PRJ-02/AC6: the knowledge base starts empty; nothing is indexed by init.
    expect(await readdir(join(root, ".qajitsu-test", "projects", "shop", "knowledge"))).toEqual([]);
    expect((await run(bank, ["projects", "current"])).out).toBe("bank\n");
    const list = (await run(bank, ["projects", "list"])).out;
    // `qj projects` alone lists them too (exploratory testing F1), with the readiness `qj status` reports (F2).
    const bare = await run(bank, ["projects"]);
    expect(bare.exitCode).toBe(0);
    expect(bare.out).toBe(list);
    expect(list).toMatch(/^\* bank {2}ready {2}prefixes BANK/m);
    expect(list).toMatch(/^ {2}shop {2}ready {2}prefixes SHOP,STORE/m);
    const used = await run(bank, ["use", "shop"]);
    expect(used.out).toContain("Active project: shop");
    expect(used.out).toContain("0 ticket(s), 0 run(s)");
    expect((await run(bank, ["projects", "current"])).out).toBe("shop\n");
    expect((await run(bank, ["use", "nope"])).err).toContain("PROJECT_NOT_FOUND");
    // REQ-PRJ-03/AC2+AC4: the ticket prefix wins over the active project; --project wins over both.
    expect((await run(bank, ["logs", "BANK-1"])).out.split("\n")[0]).toBe(
      "Project: bank (ticket prefix BANK)",
    );
    expect((await run(bank, ["--project", "shop", "logs", "BANK-1"])).out.split("\n")[0]).toBe(
      "Project: shop (flag)",
    );
  });
});

describe("looking at a repository nobody reviewed yet (REQ-WEB-13/AC2)", () => {
  it("REQ-WEB-13/AC2: links, huge files and odd Compose entries are skipped, never read whole or fatal", async () => {
    const home = await mkdtemp(join(tmpdir(), "qj-init-hostile-"));
    dirs.push(home);
    const app = join(home, "app");
    await mkdir(app, { recursive: true });
    await writeFile(join(home, "elsewhere.yml"), "services:\n  secret-db: { ports: ['5432:5432'] }\n");
    await symlink(join(home, "elsewhere.yml"), join(app, "compose.yml"));
    await writeFile(
      join(app, "package.json"),
      `{"dependencies":{"react":"19.0.0"},"x":"${"a".repeat(1024 * 1024)}"}`,
    );
    const linked = await detectProject(app);
    expect(linked.composeServices).toEqual([]);
    expect(linked.testTypes).toEqual(["api"]);
    await rm(join(app, "compose.yml"));
    await writeFile(join(app, "compose.yml"), "services:\n  empty: null\n  web: { ports: ['8080:80'] }\n");
    expect((await detectProject(app)).composeServices).toEqual([
      { name: "empty" },
      { name: "web", port: 80 },
    ]);
  });
});

describe("start with an API key only (REQ-LLM-09/AC1+AC4)", () => {
  const configOf = async (repo: string) =>
    parseProjectConfig(parse(await readFile(join(repo, ".qa", "qa.project.yaml"), "utf8")) as unknown);

  it("REQ-LLM-09/AC1+AC4: a key in .env.local is found by its name; after a yes the roles use it with a spending limit", async () => {
    const repo = await otherProject();
    await writeFile(
      join(repo, ".env.local"),
      "# keys\nexport ANTHROPIC_API_KEY=sk-ant-do-not-print\nOTHER=1\n",
    );
    const r = await run(repo, ["init", "pet-clinic"], ["", "VET", "http://localhost:8080", "", ""]);
    expect(r.err).toBe("");
    expect(r.out).toContain("Found ANTHROPIC_API_KEY (.env.local): Anthropic can run every role.");
    expect(r.out).toContain(
      "Models: anthropic/claude-sonnet-5-5 for every role, anthropic/claude-haiku-5-5 as the auditor; at most $5.00 per run",
    );
    expect(r.out + r.err).not.toContain("sk-ant-do-not-print");
    // Found in the pass: the next step said "choose models in models.roles" although they were just chosen.
    expect(r.out).toContain(
      "Next: put the other secrets in .env.local (JIRA_TOKEN, GITHUB_TOKEN, ...), then run 'qajitsu doctor --models',",
    );
    const config = await configOf(repo);
    expect(config.models).toMatchObject({
      providers: { anthropic: { type: "anthropic", api_key: "secret://env/ANTHROPIC_API_KEY" } },
      roles: { default: "anthropic/claude-sonnet-5-5", auditor: "anthropic/claude-haiku-5-5" },
    });
    expect(config.budget.max_cost_usd).toBe(5);
  });

  it("REQ-LLM-09/AC1: nothing changes without a yes; with --yes the key in the environment is used and the limit is the default", async () => {
    const declined = await otherProject();
    const no = await run(declined, ["init", "pet-clinic"], ["", "VET", "http://localhost:8080", "n"], {
      ANTHROPIC_API_KEY: "sk-ant-x",
    });
    expect(no.out).toContain("Found ANTHROPIC_API_KEY (environment)");
    const kept = await configOf(declined);
    expect(kept.models.roles).toEqual({ default: "local/qwen2.5-coder:32b" });
    expect(kept.budget.max_cost_usd).toBeUndefined();
    const yes = await otherProject();
    await run(yes, ["init", "pet-clinic", "--yes"], undefined, { ANTHROPIC_API_KEY: "sk-ant-x" });
    expect((await configOf(yes)).models.roles["default"]).toBe("anthropic/claude-sonnet-5-5");
    expect((await configOf(yes)).budget.max_cost_usd).toBe(5);
  });

  it("REQ-LLM-09/AC6: OpenAI and Google keys get their models too; the first key found is proposed, OpenRouter is named", async () => {
    const repo = await otherProject();
    const r = await run(repo, ["init", "pet-clinic", "--yes"], undefined, {
      OPENAI_API_KEY: "sk-x",
      GEMINI_API_KEY: "g-x",
      OPENROUTER_API_KEY: "sk-or-x",
    });
    expect(r.out).toContain("Found OPENAI_API_KEY (environment): OpenAI can run every role.");
    expect(r.out).toContain(
      "Models: openai/gpt-6.1-sol for every role, openai/gpt-6-luna as the auditor; at most $5.00 per run",
    );
    // REQ-LLM-10: OpenRouter is a gateway QAJitsu reads model profiles from, so it is proposed like the others.
    expect(r.out).toContain(
      "Found OPENROUTER_API_KEY (environment): OpenRouter can run every role too; the project uses openai now",
    );
    expect(r.out).toContain(
      "Found GEMINI_API_KEY (environment): Google can run every role too; the project uses openai now, switch models.roles to use it instead.",
    );
    const config = await configOf(repo);
    expect(config.models).toMatchObject({
      providers: { openai: { type: "openai", api_key: "secret://env/OPENAI_API_KEY" } },
      roles: { default: "openai/gpt-6.1-sol", auditor: "openai/gpt-6-luna" },
    });
    const google = await otherProject();
    await run(google, ["init", "pet-clinic", "--yes"], undefined, { GEMINI_API_KEY: "g-x" });
    expect((await configOf(google)).models).toMatchObject({
      providers: { google: { type: "google", api_key: "secret://env/GEMINI_API_KEY" } },
      roles: { default: "google/gemini-4-argon", auditor: "google/gemini-3.8-flash" },
    });
  });

  it("REQ-LLM-10/AC1: an OpenRouter key sets OpenRouter up as a gateway; its models' profiles come from it", async () => {
    const repo = await otherProject();
    const r = await run(repo, ["init", "pet-clinic", "--yes"], undefined, { OPENROUTER_API_KEY: "sk-or-x" });
    expect(r.out).toContain("Found OPENROUTER_API_KEY (environment): OpenRouter can run every role.");
    expect((await configOf(repo)).models).toMatchObject({
      providers: {
        openrouter: {
          type: "openai-compatible",
          base_url: "https://openrouter.ai/api/v1",
          api_key: "secret://env/OPENROUTER_API_KEY",
          gateway: "openrouter",
        },
      },
      roles: { default: "openrouter/anthropic/claude-sonnet-4.5", auditor: "openrouter/openai/gpt-4o-mini" },
    });
  });

  it("REQ-LLM-10/AC1: a LiteLLM key with its address sets the gateway up; its model names go in models.roles", async () => {
    const repo = await otherProject();
    const r = await run(repo, ["init", "pet-clinic", "--yes"], undefined, {
      LITELLM_API_KEY: "sk-litellm-x",
      LITELLM_BASE_URL: "https://litellm.example.test",
    });
    expect(r.out).toContain(
      "Found LITELLM_API_KEY (environment): the LiteLLM gateway at https://litellm.example.test/v1",
    );
    expect(r.out).toContain("its model names go in models.roles");
    const config = await configOf(repo);
    expect(config.models.providers["litellm"]).toMatchObject({
      type: "openai-compatible",
      base_url: "https://litellm.example.test/v1",
      api_key: "secret://env/LITELLM_API_KEY",
      gateway: "litellm",
    });
    expect(r.out).not.toContain("plain http");
    const plain = await otherProject();
    const h = await run(plain, ["init", "pet-clinic", "--yes"], undefined, {
      LITELLM_API_KEY: "sk-litellm-x",
      LITELLM_API_BASE: "http://litellm.internal.example.test:4000",
    });
    expect(h.out).toContain("is plain http; the gateway's key would cross the network unencrypted");
    const local = await otherProject();
    const l = await run(local, ["init", "pet-clinic", "--yes"], undefined, {
      LITELLM_API_KEY: "sk-litellm-x",
      LITELLM_BASE_URL: "http://localhost:4000",
    });
    expect(l.out).not.toContain("plain http");
    // Without its address the key is only named: where the gateway is cannot be guessed.
    const bare = await otherProject();
    const b = await run(bare, ["init", "pet-clinic", "--yes"], undefined, {
      LITELLM_API_KEY: "sk-litellm-x",
    });
    expect(b.out).toContain(
      "Found LITELLM_API_KEY (environment): set LITELLM_BASE_URL to the gateway's address",
    );
    expect((await configOf(bare)).models.providers["litellm"]).toBeUndefined();
  });
});

describe("init as a new user meets it (REQ-GEN-03/AC3, REQ-PRJ-02/AC2)", () => {
  it("REQ-PRJ-02/AC2: the generated configuration takes the project name and Jira key from init's arguments", async () => {
    const repo = await otherProject();
    const r = await run(repo, [
      "init",
      "vets",
      "--yes",
      "--jira-prefix",
      "vet",
      "--env-url",
      "http://localhost:8080",
    ]);
    expect(r.err).toBe("");
    const config = parseProjectConfig(parse(await readFile(join(repo, ".qa", "qa.project.yaml"), "utf8")));
    // The folder is Pet-Clinic; the project is the one the user named, its key the prefix the user gave.
    expect(config.project).toBe("vets");
    expect(config.jira.project_key).toBe("VET");
  });

  it("REQ-GEN-03/AC3: compose services without a port are named with what --build still needs", async () => {
    const home = await mkdtemp(join(tmpdir(), "qj-init-"));
    dirs.push(home);
    const app = join(home, "shop");
    await mkdir(app, { recursive: true });
    await writeFile(join(app, "docker-compose.yml"), "services:\n  api:\n    image: node:22-alpine\n");
    const r = await run(app, ["init", "shop", "--yes", "--env-url", "http://localhost:3000"]);
    expect(r.out).toContain(
      "docker-compose.yml: no port found for api; for --build add services and build to .qa/qa.project.yaml",
    );
    expect(parse(await readFile(join(app, ".qa", "qa.project.yaml"), "utf8"))).not.toHaveProperty("services");
  });

  it("REQ-GEN-03/AC2: mobile tests without a mobile section are not ready, in init and in doctor", async () => {
    const home = await mkdtemp(join(tmpdir(), "qj-init-"));
    dirs.push(home);
    const app = join(home, "org", "mobile-app");
    await mkdir(join(app, "android"), { recursive: true });
    const r = await run(app, ["init", "mobile-app", "--yes", "--env-url", "http://127.0.0.1:9000"]);
    const missing =
      "mobile: test_types lists mobile but .qa/qa.project.yaml has no mobile section; mobile cases would be BLOCKED";
    expect(r.out).toMatch(/NOT READY:[\s\S]*✘ mobile: test_types lists mobile/);
    expect(r.out).toContain(missing.slice("mobile: ".length));
    expect(r.exitCode).toBe(2);
    expect((await run(app, ["doctor"])).out).toContain(`✘ ${missing}`);
  });

  it("REQ-GEN-03/AC4: Docker installed with its daemon stopped is not reported as missing", async () => {
    const repo = await otherProject();
    const noDaemon = (cmd: string, args: readonly string[]) =>
      Promise.resolve(
        cmd !== "docker"
          ? "1.0.0"
          : args[0] === "--version"
            ? "Docker version 24.0.6, build ed223bc"
            : args[0] === "compose"
              ? "v2.23.0"
              : undefined,
      );
    const r = await run(
      repo,
      ["init", "pet-clinic", "--yes", "--env-url", "http://localhost:8080"],
      undefined,
      {},
      noDaemon,
    );
    expect(r.out).toContain(
      "✘ docker: Docker 24.0.6 is installed but its daemon is not running (needed by --build); start Docker",
    );
    const doctor = await run(repo, ["doctor"], undefined, {}, noDaemon);
    expect(doctor.out).toMatch(/✘ docker +daemon not running \(Docker 24\.0\.6 installed\)/);
    expect(doctor.out).not.toContain("docker is not available");
  });
});
