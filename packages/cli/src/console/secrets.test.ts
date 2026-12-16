import { lstat, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseDotenv } from "@qajitsu/adapter-secrets-env";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { projectMaskers } from "./project-masker.js";
import { projectSecrets, replaceEnvSecret } from "./secrets.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const TOKEN = "fictional-console-token-0123456789abcd";
const REF = "secret://env/DEMO_USER_PASSWORD";
const OLD = "fictional-old-password-41";
const NEW = 'fictional new "password" #42 $HOME';

const demo = async () => {
  const p = await createDemoPipeline();
  cleanups.push(p.cleanup);
  return { p, envFile: join(p.project, ".env.local") };
};

/** A console over the demo project, signed in; with `jobs` it has buttons. */
const consoleOf = async (
  p: Awaited<ReturnType<typeof createDemoPipeline>>,
  options: { readonly jobs?: boolean; readonly ignored?: boolean | undefined } = {},
) => {
  const server = await startConsole({
    env: {},
    userHome: p.home,
    token: TOKEN,
    ...(options.jobs === false ? {} : { jobs: { user: "qa-lead", spawn: () => ({ pid: 1 }) } }),
    secretsGitIgnored: () => Promise.resolve("ignored" in options ? options.ignored : true),
  });
  cleanups.push(server.close);
  const start = new URL(server.url);
  const prefix = start.pathname.replace(/\/signin$/, "");
  const signin = await fetch(server.url, { redirect: "manual" });
  const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const get = async (path: string) =>
    (await fetch(`${start.origin}${prefix}${path}`, { headers: { cookie }, redirect: "manual" })).text();
  const post = (path: string, form: Record<string, string>) =>
    fetch(`${start.origin}${prefix}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: start.origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  const csrf = async () => /name="csrf" value="([^"]+)"/.exec(await get("/p/demo/secrets"))?.[1] ?? "";
  return { get, post, csrf };
};

describe("console secrets (REQ-WEB-13/AC4)", () => {
  it("REQ-WEB-13/AC4: secrets appear as references with where they are used and whether they resolve, never a value", async () => {
    const { p, envFile } = await demo();
    const before = await projectSecrets({}, p.home, "demo");
    const secret = before?.find((s) => s.ref === REF);
    expect(secret?.state).toBe("missing");
    expect(secret?.uses).toContain("envs/local.yaml: accounts.user:standard.password");
    await writeFile(envFile, `DEMO_USER_PASSWORD=${OLD}\n`, { mode: 0o600 });
    expect((await projectSecrets({}, p.home, "demo"))?.find((s) => s.ref === REF)?.state).toBe("env-file");
    const fromEnv = (await projectSecrets({ DEMO_USER_PASSWORD: "x" }, p.home, "demo"))?.find(
      (s) => s.ref === REF,
    );
    expect(fromEnv).toMatchObject({ state: "environment", replaceable: false });
    expect(await projectSecrets({}, p.home, "nope")).toBeUndefined();

    const c = await consoleOf(p);
    expect(await c.get("/p/demo")).toMatch(/href="[^"]*\/p\/demo\/secrets"/);
    const page = await c.get("/p/demo/secrets");
    expect(page).toContain(REF);
    expect(page).toContain("resolves (.env.local)");
    expect(page).toContain('type="password" name="value" autocomplete="new-password"');
    expect(page).not.toContain(OLD);
  });

  it("REQ-WEB-13/AC4: a value is replaced in .env.local (0600), other lines kept, never shown back, and masked at once", async () => {
    const { p, envFile } = await demo();
    await writeFile(
      envFile,
      `# local secrets\nOTHER_TOKEN=keep-me\nDEMO_USER_PASSWORD=${OLD}\nexport DEMO_USER_PASSWORD="${OLD}"\n`,
      { mode: 0o644 },
    );
    const maskers = projectMaskers({}, p.home);
    expect((await maskers("demo"))(`log ${NEW}`)).toContain(NEW);
    const c = await consoleOf(p);
    const res = await c.post("/p/demo/secrets", { csrf: await c.csrf(), ref: REF, value: NEW });
    expect(res.status).toBe(303);
    const location = res.headers.get("location") ?? "";
    expect(location).toMatch(/\/p\/demo\/secrets\?replaced=DEMO_USER_PASSWORD$/);
    expect(location).not.toContain("password'");
    const text = await readFile(envFile, "utf8");
    expect(text.split("\n")[0]).toBe("# local secrets");
    expect(parseDotenv(text)).toEqual({ OTHER_TOKEN: "keep-me", DEMO_USER_PASSWORD: NEW });
    expect(text.match(/DEMO_USER_PASSWORD/g)).toHaveLength(1);
    expect((await lstat(envFile)).mode & 0o777).toBe(0o600);
    const after = await c.get("/p/demo/secrets?replaced=DEMO_USER_PASSWORD");
    expect(after).toContain("Replaced DEMO_USER_PASSWORD");
    expect(after).not.toContain(NEW);
    expect(after).not.toContain(OLD);
    // The console's masker reads the new value again once forgotten.
    maskers.forget("demo");
    expect((await maskers("demo"))(`log ${NEW}`)).not.toContain(NEW);
  });

  it("REQ-WEB-13/AC4: nothing is written for a reference the project does not use, a bad value, an unignored or linked file", async () => {
    const { p, envFile } = await demo();
    await writeFile(envFile, `DEMO_USER_PASSWORD=${OLD}\n`, { mode: 0o600 });
    const c = await consoleOf(p);
    const csrf = await c.csrf();
    for (const form of [
      { ref: "secret://env/HOME", value: "x" },
      { ref: REF, value: "two\nlines" },
      { ref: REF, value: "" },
      { ref: REF, value: "x".repeat(8193) },
      // Compose's dotenv would end the value at the quote and read the rest as another variable.
      { ref: REF, value: "pw' NODE_OPTIONS='--require /tmp/x.js" },
    ])
      expect((await c.post("/p/demo/secrets", { csrf, ...form })).status).toBe(400);
    expect((await c.post("/p/demo/secrets", { csrf: "wrong", ref: REF, value: "x" })).status).toBe(403);
    expect(await readFile(envFile, "utf8")).toBe(`DEMO_USER_PASSWORD=${OLD}\n`);

    const tracked = await consoleOf(p, { ignored: false });
    const refused = await tracked.post("/p/demo/secrets", {
      csrf: await tracked.csrf(),
      ref: REF,
      value: "x",
    });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("git does not ignore .env.local");

    expect(
      await replaceEnvSecret({
        env: { DEMO_USER_PASSWORD: "x" },
        userHome: p.home,
        slug: "demo",
        ref: REF,
        value: "y",
        gitIgnored: () => Promise.resolve(true),
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("console's environment") as unknown });
    // A variable that changes how programs run is never written, even when the configuration names it as a secret.
    const yaml = join(p.project, ".qa", "envs", "local.yaml");
    await writeFile(yaml, `${await readFile(yaml, "utf8")}\nextra: { token: secret://env/NODE_OPTIONS }\n`);
    expect(
      (await projectSecrets({}, p.home, "demo"))?.find((x) => x.ref.endsWith("NODE_OPTIONS"))?.replaceable,
    ).toBe(false);
    expect(
      await replaceEnvSecret({
        env: {},
        userHome: p.home,
        slug: "demo",
        ref: "secret://env/NODE_OPTIONS",
        value: "y",
        gitIgnored: () => Promise.resolve(true),
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("changes how programs run") as unknown });
    // Inside a git work tree, git that cannot answer means no write.
    await mkdir(join(p.project, ".git"), { recursive: true });
    expect(
      await replaceEnvSecret({
        env: {},
        userHome: p.home,
        slug: "demo",
        ref: REF,
        value: "y",
        gitIgnored: () => Promise.resolve(undefined),
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("could not tell") as unknown });
    const target = join(p.home, "elsewhere.env");
    await writeFile(target, "");
    await rm(envFile);
    await symlink(target, envFile);
    expect(
      await replaceEnvSecret({
        env: {},
        userHome: p.home,
        slug: "demo",
        ref: REF,
        value: "y",
        gitIgnored: () => Promise.resolve(true),
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("not a regular file") as unknown });
    expect(await readFile(target, "utf8")).toBe("");
  });

  it("REQ-WEB-13/AC4: two replacements at once both land, one after the other", async () => {
    const { p, envFile } = await demo();
    const yaml = join(p.project, ".qa", "envs", "local.yaml");
    await writeFile(yaml, `${await readFile(yaml, "utf8")}\nextra: { token: secret://env/DEMO_API_TOKEN }\n`);
    const replace = (ref: string, value: string) =>
      replaceEnvSecret({
        env: {},
        userHome: p.home,
        slug: "demo",
        ref,
        value,
        gitIgnored: () => Promise.resolve(true),
      });
    const results = await Promise.all([
      replace(REF, "fictional-a"),
      replace("secret://env/DEMO_API_TOKEN", "fictional-b"),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(parseDotenv(await readFile(envFile, "utf8"))).toEqual({
      DEMO_USER_PASSWORD: "fictional-a",
      DEMO_API_TOKEN: "fictional-b",
    });
  });

  it("REQ-WEB-13/AC4: a console without buttons shows the references and replaces nothing", async () => {
    const { p } = await demo();
    const c = await consoleOf(p, { jobs: false });
    const page = await c.get("/p/demo/secrets");
    expect(page).toContain(REF);
    expect(page).not.toContain('name="value"');
  });
});
