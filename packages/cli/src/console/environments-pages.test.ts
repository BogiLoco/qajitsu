import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { jobPaths, qajitsuHome, readJobs } from "@qajitsu/core";
import { profileProblems } from "./environments.js";
import { parseEnvUpOutput } from "./local-env.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const URL_A = "base_url: https://a.example.test\naccounts: {}\n";
const TOKEN = "fictional-console-token-0123456789abcd";
const unesc = (s: string) =>
  s.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e] ?? "",
  );
const hiddenOf = (html: string, action: string): [string, string][] => {
  const form =
    new RegExp(`<form method="post" action="[^"]*${action}">(.*?)</form>`, "s").exec(html)?.[1] ?? "";
  return [...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [
    m[1] ?? "",
    unesc(m[2] ?? ""),
  ]);
};

const setup = async (
  options: {
    readonly jobs?: boolean;
    readonly env?: Record<string, string>;
    readonly fetch?: typeof globalThis.fetch;
    /** Extra project configuration, e.g. a local build. */
    readonly config?: readonly string[];
    /** Lines of the project's `.env.local`, written before the console starts. */
    readonly envLocal?: string;
    /** How often a watched page re-checks (REQ-WEB-06/AC2). */
    readonly envWatchMs?: number;
    /** Run the demo pipeline first, so the ticket has a run with its change. */
    readonly executed?: boolean;
  } = {},
) => {
  const p = await createDemoPipeline({ config: options.config ?? [] });
  if (options.executed === true) await p.executed();
  const spawned: (readonly string[])[] = [];
  cleanups.push(p.cleanup);
  const qaDir = join(p.project, ".qa");
  const file = join(qaDir, "envs", "local.yaml");
  if (options.envLocal !== undefined)
    await writeFile(join(p.project, ".env.local"), options.envLocal, { mode: 0o600 });
  const server = await startConsole({
    env: options.env ?? {},
    userHome: p.home,
    token: TOKEN,
    now: () => new Date("2026-12-16T10:00:00.000Z"),
    ...(options.fetch ? { envFetch: options.fetch } : {}),
    ...(options.envWatchMs === undefined ? {} : { envWatchMs: options.envWatchMs }),
    ...(options.jobs === false
      ? {}
      : {
          jobs: {
            user: "qa-lead",
            spawn: (_cmd: string, args: readonly string[]) => {
              spawned.push(args);
              return { pid: 1 };
            },
            processStart: () => Date.now(),
            restartPollMs: 20,
          },
        }),
  });
  cleanups.push(server.close);
  const start = new URL(server.url);
  const prefix = start.pathname.replace(/\/signin$/, "");
  const signin = await fetch(server.url, { redirect: "manual" });
  const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const get = async (path: string) =>
    (await fetch(`${start.origin}${prefix}${path}`, { headers: { cookie }, redirect: "manual" })).text();
  const post = (path: string, form: [string, string][]) =>
    fetch(`${start.origin}${prefix}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: start.origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  const csrf = /name="csrf" value="([^"]+)"/.exec(await get("/p/demo/settings"))?.[1] ?? "";
  return { p, qaDir, file, get, post, csrf, spawned };
};

describe("console environments page (REQ-WEB-06)", () => {
  it("REQ-WEB-06/AC1+AC5: lists the profiles with mode, address, reachability, account aliases and login; credentials only as references", async () => {
    const s = await setup({ env: { DEMO_USER_PASSWORD: "fictional-pass-8812" } });
    expect(await s.get("/p/demo")).toMatch(/href="[^"]*\/p\/demo\/envs"/);
    await writeFile(
      join(s.qaDir, "envs", "elsewhere.yaml"),
      "base_url: https://elsewhere.example.test\naccounts: {}\n",
    );
    const page = await s.get("/p/demo/envs");
    expect(page).toContain('<h2 id="local">local</h2>');
    expect(page).toContain("provided · default");
    expect(page).toContain("user:standard, user:admin");
    expect(page).toMatch(/POST \/auth\/(login|session)/);
    expect(page).toContain("<th>Runs may reach it</th><td>yes</td>");
    // A profile outside the allowlist says why runs may not reach it.
    expect(page).toMatch(
      /<h2 id="elsewhere">elsewhere<\/h2>.*Runs may reach it<\/th><td>no: [^<]*allowlist/s,
    );
    expect(page).toContain("secret://env/DEMO_USER_PASSWORD");
    expect(page).not.toContain("fictional-pass-8812");
    expect(page).toMatch(/href="[^"]*\/p\/demo\/secrets"/);
    expect(page).toContain("not checked yet");
  });

  it("REQ-WEB-06/AC2: Check now shows health, version and the time of the check, and never calls a host runs may not reach", async () => {
    const called: string[] = [];
    const fakeFetch: typeof globalThis.fetch = (input) => {
      const url = input instanceof Request ? input.url : String(input);
      called.push(url);
      return Promise.resolve(
        url.endsWith("/version")
          ? Response.json({ sha: "ABCDEF1234567" })
          : new Response("ok", { status: 200 }),
      );
    };
    const s = await setup({ fetch: fakeFetch });
    await writeFile(s.file, `${await readFile(s.file, "utf8")}version_path: /version\n`);
    await writeFile(
      join(s.qaDir, "envs", "elsewhere.yaml"),
      "base_url: https://elsewhere.example.test\naccounts: {}\n",
    );
    const checked = await s.post("/p/demo/envs/local/check", [["csrf", s.csrf]]);
    expect(checked.status).toBe(303);
    expect((await s.post("/p/demo/envs/elsewhere/check", [["csrf", s.csrf]])).status).toBe(303);
    const page = await s.get("/p/demo/envs");
    expect(page).toContain("healthy: HTTP 200, version <code>abcdef1234567</code>");
    expect(page).toContain("2026-12-16T10:00:00.000Z");
    expect(page).toMatch(/not healthy: not checked: [^<]*allowlist/);
    expect(called.some((u) => u.includes("elsewhere.example.test"))).toBe(false);
    expect(called.some((u) => u.endsWith("/health"))).toBe(true);
  });

  it("REQ-WEB-06/AC2: watching re-checks health and version on its interval and compares the deployed version with a ticket's change", async () => {
    const called: string[] = [];
    let deployed = "";
    let release: (() => void) | undefined;
    const fakeFetch: typeof globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      called.push(url);
      // While `release` is set, health answers wait for it (a slow environment).
      if (release !== undefined && url.endsWith("/health")) await new Promise<void>((r) => (release = r));
      return url.endsWith("/version")
        ? Response.json({ sha: deployed })
        : new Response("ok", { status: 200 });
    };
    const s = await setup({ fetch: fakeFetch, envWatchMs: 0, executed: true });
    await writeFile(s.file, `${await readFile(s.file, "utf8")}version_path: /version\n`);
    // Profiles runs may not reach are never called, watched or not.
    await writeFile(
      join(s.qaDir, "envs", "elsewhere.yaml"),
      "base_url: https://elsewhere.example.test\naccounts: {}\n",
    );
    await writeFile(
      join(s.qaDir, "envs", "prod.yaml"),
      "base_url: https://shop.example.test\nproduction: true\naccounts: {}\n",
    );
    const record = JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
      repos: Record<string, { sha: string; role?: string }>;
    };
    const sha = Object.values(record.repos).find((r) => r.role !== "tests")?.sha ?? "";
    expect(sha).toMatch(/^[0-9a-f]{7,40}$/);
    deployed = sha;
    // Without watching, nothing is checked by opening the page; a link alone never starts watching.
    const plain = await s.get("/p/demo/envs?watch=1");
    expect(plain).toContain("not checked yet");
    expect(plain).toContain(">Watch</button>");
    expect(plain).not.toContain('http-equiv="refresh"');
    expect(called).toHaveLength(0);
    // Watch is a POST of the signed-in session: the page then checks at once, says until when, and reloads.
    expect(
      (
        await s.post("/p/demo/envs/watch", [
          ["csrf", s.csrf],
          ["action", "start"],
        ])
      ).status,
    ).toBe(303);
    const watched = await s.get("/p/demo/envs?ticket=DEMO-1");
    expect(watched).toContain('http-equiv="refresh" content="5"');
    expect(watched).toContain("Watching until 2026-12-16T11:00:00.000Z");
    expect(watched).toContain(">Stop watching</button>");
    expect(watched).toContain(`version <code>${sha}</code>`);
    expect(watched).toContain("(checked 2026-12-16T10:00:00.000Z)");
    expect(watched).toContain(`runs the change of DEMO-1 (<code>${sha.slice(0, 12)}</code>`);
    expect(called.filter((u) => u.endsWith("/health"))).toHaveLength(1);
    // A new deployment that is not the change shows as such on the next reload.
    deployed = "0123456789abcdef0123";
    expect(await s.get("/p/demo/envs?ticket=DEMO-1")).toContain(
      "<strong>does not run the change of DEMO-1</strong>",
    );
    expect(called.filter((u) => u.endsWith("/health"))).toHaveLength(2);
    // Reloads that overlap while an environment is slow share one check.
    release = () => undefined;
    const loads = [s.get("/p/demo/envs"), s.get("/p/demo/envs"), s.get("/p/demo/envs")];
    for (let i = 0; i < 100 && called.filter((u) => u.endsWith("/health")).length < 3; i += 1)
      await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 200));
    expect(called.filter((u) => u.endsWith("/health"))).toHaveLength(3);
    const done = release;
    release = undefined;
    done();
    await Promise.all(loads);
    expect(called.some((u) => u.includes("elsewhere.example.test") || u.includes("shop.example.test"))).toBe(
      false,
    );
    // Stop watching: the page no longer checks or reloads.
    await s.post("/p/demo/envs/watch", [
      ["csrf", s.csrf],
      ["action", "stop"],
    ]);
    const stopped = await s.get("/p/demo/envs");
    expect(stopped).not.toContain('http-equiv="refresh"');
    expect(called.filter((u) => u.endsWith("/health"))).toHaveLength(3);
    // A ticket without a run, and a key that is not one, compare nothing.
    expect(await s.get("/p/demo/envs?ticket=DEMO-9")).toContain("DEMO-9 has no run to compare with.");
    expect(await s.get("/p/demo/envs?ticket=..%2Fx")).not.toContain("compare with.");
  });

  it("REQ-WEB-06/AC2: a console without buttons never checks on its own", async () => {
    const called: string[] = [];
    const s = await setup({
      jobs: false,
      fetch: (input) => {
        called.push(input instanceof Request ? input.url : input.toString());
        return Promise.resolve(new Response("ok"));
      },
      envWatchMs: 0,
    });
    const page = await s.get("/p/demo/envs?watch=1");
    expect(page).not.toContain('http-equiv="refresh"');
    expect(page).not.toContain(">Watch</button>");
    expect(called).toHaveLength(0);
  });

  it("REQ-WEB-06/AC1: a profile's change is previewed as a diff and saved only after a confirmation", async () => {
    const s = await setup();
    const before = await readFile(s.file, "utf8");
    const preview = await s.post("/p/demo/envs/local/preview", [
      ["csrf", s.csrf],
      ["f0", `${before}health_path: /healthz`.replace(/\n/g, "\r\n")],
    ]);
    expect(preview.status).toBe(200);
    const html = await preview.text();
    expect(html).toContain("+ health_path: /healthz");
    expect(html).toContain("Save this change to .qa/envs/local.yaml");
    expect(await readFile(s.file, "utf8")).toBe(before);
    const fields = hiddenOf(html, "/envs/local/save");
    expect((await s.post("/p/demo/envs/local/save", fields)).status).toBe(400);
    const saved = await s.post("/p/demo/envs/local/save", [...fields, ["confirm", "1"]]);
    expect(saved.status).toBe(303);
    expect(await readFile(s.file, "utf8")).toBe(`${before}health_path: /healthz\n`);
  });

  it("REQ-WEB-06/AC1: an invalid profile, a stale file, a secret-like value or a production profile made reachable is never saved", async () => {
    const s = await setup({ env: { DEMO_USER_PASSWORD: "fictional-pass-8812" } });
    const before = await readFile(s.file, "utf8");
    const invalid = await (
      await s.post("/p/demo/envs/local/preview", [
        ["csrf", s.csrf],
        ["f0", `${before}nonsense: 1\n`],
      ])
    ).text();
    expect(invalid).toContain("Not valid");
    expect(invalid).not.toContain('name="confirm"');

    const secret = await (
      await s.post("/p/demo/envs/local/preview", [
        ["csrf", s.csrf],
        ["f0", before.replace("secret://env/DEMO_USER_PASSWORD", "fictional-pass-8812")],
      ])
    ).text();
    expect(secret).toContain("looks like a secret");
    expect(secret).not.toContain("fictional-pass-8812");

    // A save of a file changed since its preview is refused.
    const ok = await (
      await s.post("/p/demo/envs/local/preview", [
        ["csrf", s.csrf],
        ["f0", `${before}health_path: /healthz\n`],
      ])
    ).text();
    await writeFile(s.file, `${before}# edited by hand\n`);
    const stale = await s.post("/p/demo/envs/local/save", [
      ...hiddenOf(ok, "/envs/local/save"),
      ["confirm", "1"],
    ]);
    expect(stale.status).toBe(409);
    expect(await readFile(s.file, "utf8")).toBe(`${before}# edited by hand\n`);

    expect(profileProblems(`${URL_A}production: true\n`, `${URL_A}production: false\n`, (t) => t)).toContain(
      "A production profile stays production from the console; change that in the file.",
    );
    expect(profileProblems(URL_A, URL_A.replace("a.example", "b.example"), (t) => t)).toEqual([]);
    expect(profileProblems("a: 1\n", "a: [", (t) => t)[0]).toMatch(/^not valid YAML/);
    // A plaintext password in the login body is refused, whatever its key.
    const mask = (t: string) => t.replace(/RealPass2026/g, "***");
    expect(
      profileProblems(
        URL_A,
        `${URL_A}login: { method: POST, path: /login, body: { password: "RealPass2026" } }\n`,
        (t) => mask(t).replace(/password: "[^"{][^"]*"/g, 'password: "***"'),
      ),
    ).toContain("The change holds a value that looks like a secret; write it as a secret:// reference.");
    // A non-production profile never points at a production profile's host.
    expect(
      profileProblems(URL_A, URL_A.replace("a.example", "prod.example"), (t) => t, [
        "https://prod.example.test",
      ]),
    ).toContain(
      "base_url https://prod.example.test is the address of a production profile; only a production profile points there.",
    );
  });

  it("REQ-WEB-06/AC1: a profile holding a value the console masks is read-only", async () => {
    const s = await setup({ env: { DEMO_USER_PASSWORD: "fictional-pass-8812" } });
    const before = await readFile(s.file, "utf8");
    await writeFile(s.file, `${before}headers: { X-Token: fictional-pass-8812 }\n`);
    const page = await s.get("/p/demo/envs");
    expect(page).not.toContain("fictional-pass-8812");
    expect(page).not.toContain("/envs/local/preview");
    const refused = await s.post("/p/demo/envs/local/preview", [
      ["csrf", s.csrf],
      ["f0", before],
    ]);
    expect(refused.status).toBe(400);
  });

  it("REQ-WEB-06/AC1: a console without buttons shows the environments and changes nothing", async () => {
    const s = await setup({ jobs: false });
    const page = await s.get("/p/demo/envs");
    expect(page).toContain('<h2 id="local">local</h2>');
    expect(page).not.toContain("<form");
    expect((await s.post("/p/demo/envs/local/check", [["csrf", s.csrf]])).status).not.toBe(303);
    expect((await s.post("/p/demo/envs/../preview", [["csrf", s.csrf]])).status).not.toBe(200);
  });

  const LOCAL_BUILD = [
    "services:",
    "  api:",
    "    kind: process",
    '    command: ["node", "api/server.mjs", "--port", "{{port}}"]',
    "    health: { http: /health, timeout_s: 20 }",
    "build: { repo: shop, base_service: api, profile: local }",
  ];

  it("REQ-WEB-06/AC4: what qj env up printed gives the address, or the reason of a failed start and its logs", () => {
    expect(parseEnvUpOutput("Starting…\nEnvironment qj-x is up; base URL http://127.0.0.1:5555\n")).toEqual({
      baseUrl: "http://127.0.0.1:5555",
    });
    expect(
      parseEnvUpOutput(
        "Starting…\nThe environment did not start: api: health check timed out\n  log: logs/api.log\n  log: logs/db.log\nother\n",
      ),
    ).toEqual({ blocked: { reason: "api: health check timed out", logs: ["logs/api.log", "logs/db.log"] } });
    expect(parseEnvUpOutput("")).toEqual({});
  });

  it("REQ-WEB-06/AC3+AC4: an environment built locally starts as qj env up, shows its address, stops and restarts; a failed start shows why with its logs", async () => {
    // A secret the console knows, with characters HTML escapes: masked before it becomes HTML (INV-8).
    const SECRET = `p&ss"w0rd-8812`;
    const s = await setup({ config: LOCAL_BUILD, envLocal: `DEMO_USER_PASSWORD='${SECRET}'\n` });
    const page = await s.get("/p/demo/envs");
    expect(page).toContain("<h2>Built locally</h2>");
    expect(page).toContain("built locally · default");
    // Provided profiles only get Check now; the built one gets a start form.
    const started = await s.post("/p/demo/local-env", [
      ["csrf", s.csrf],
      ["ticket", "DEMO-1"],
      ["run", "20261003-1046-aaaa"],
    ]);
    expect(started.status).toBe(303);
    expect(s.spawned.at(-1)?.slice(-4)).toEqual(["env", "up", "DEMO-1", "--run=20261003-1046-aaaa"]);
    expect(s.spawned.at(-1)).not.toContain("--detach");
    const qjHome = qajitsuHome({}, s.p.home);
    const job = (await readJobs(qjHome)).find((j) => j.job?.command === "env");
    const id = job?.id ?? "";
    const paths = jobPaths(qjHome, "demo", id);
    await writeFile(paths.output, "Starting…\nEnvironment qj-demo is up; base URL http://127.0.0.1:5555\n");
    const up = await s.get("/p/demo/envs");
    expect(up).toContain("up at <code>http://127.0.0.1:5555</code>");
    expect(up).toMatch(
      new RegExp(`action="[^"]*/jobs/demo/${id}/cancel"><input[^>]*><button type="submit">Stop`),
    );
    expect(up).toMatch(new RegExp(`action="[^"]*/jobs/demo/${id}/restart"`));
    // Restart: the job is stopped, and once it ended the same env up starts again as a new job; a second click while
    // it stops starts nothing more.
    const restart = await s.post(`/jobs/demo/${id}/restart`, [["csrf", s.csrf]]);
    expect(restart.status).toBe(303);
    expect((await s.post(`/jobs/demo/${id}/restart`, [["csrf", s.csrf]])).status).toBe(303);
    const at = new Date().toISOString();
    await writeFile(
      paths.state,
      JSON.stringify({ pid: 1, processStartedAt: at, heartbeatAt: at, end: { code: 0, at } }),
    );
    for (let i = 0; i < 100 && s.spawned.length < 2; i += 1) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 200));
    expect(s.spawned).toHaveLength(2);
    expect(s.spawned[1]?.slice(-4)).toEqual(["env", "up", "DEMO-1", "--run=20261003-1046-aaaa"]);
    // A start that failed: BLOCKED with the reason and the logs it named; the run's service logs are linked.
    const second = (await readJobs(qjHome)).find((j) => j.job?.command === "env" && j.id !== id);
    const failed = jobPaths(qjHome, "demo", second?.id ?? "");
    await writeFile(
      failed.output,
      `Starting…\nThe environment did not start: api: health check timed out (login ${SECRET} refused)\n  log: logs/api.log\n`,
    );
    await writeFile(
      failed.state,
      JSON.stringify({ pid: 1, processStartedAt: at, heartbeatAt: at, end: { code: 2, at } }),
    );
    await mkdir(join(s.p.runDir, "logs"), { recursive: true });
    await writeFile(join(s.p.runDir, "logs", "api.log"), "listening\n");
    const blocked = await s.get("/p/demo/envs");
    expect(blocked).toContain("BLOCKED: the environment did not start");
    expect(blocked).toContain("Did not start: api: health check timed out (login ");
    expect(blocked).not.toContain("w0rd-8812");
    expect(blocked).toContain("<code>logs/api.log</code>");
    expect(blocked).toMatch(/href="[^"]*\/r\/[^"]+\/logs\?file=api\.log">api\.log<\/a>/);
    // A restart of a job that is not running is refused; a bad ticket starts nothing.
    expect((await s.post(`/jobs/demo/${second?.id ?? ""}/restart`, [["csrf", s.csrf]])).status).toBe(409);
    expect(
      (
        await s.post("/p/demo/local-env", [
          ["csrf", s.csrf],
          ["ticket", "DEMO-1;rm"],
        ])
      ).status,
    ).toBe(400);
    expect(s.spawned).toHaveLength(2);
  }, 120_000);

  it("REQ-WEB-06/AC3: a project that builds nothing locally offers only Check now", async () => {
    const s = await setup();
    expect(await s.get("/p/demo/envs")).not.toContain("Built locally");
  }, 120_000);
});
