import { request } from "node:http";
import { readFile } from "node:fs/promises";
import { jobPaths, qajitsuHome, readJobs } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import type { JobSpawn } from "./jobs.js";
import { startConsole } from "./server.js";
import { TeamConfigSchema, type OidcClient, type PendingSignin, type TeamUser } from "./team.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const PEOPLE: Record<string, TeamUser> = {
  "code-viewer": { sub: "v", name: "viewer@example.test", email: "viewer@example.test", groups: [] },
  "code-tester": { sub: "t", name: "tester@example.test", email: "tester@example.test", groups: ["qa-team"] },
  "code-approver": { sub: "a", name: "lead@example.test", email: "lead@example.test", groups: ["qa-team"] },
  "code-outsider": { sub: "o", name: "outsider@example.test", email: "outsider@example.test", groups: [] },
};

/** A provider stand-in: the authorization address carries the state; each code names one person. */
const stubOidc = (): OidcClient => {
  let n = 0;
  return {
    start: (next) => {
      n += 1;
      const pending: PendingSignin = {
        state: `state-${String(n)}-abcdefgh`,
        nonce: "n",
        verifier: "v",
        next,
        at: Date.now(),
      };
      return Promise.resolve({ pending, url: `https://login.example.test/authorize?state=${pending.state}` });
    },
    finish: (_pending, code) => {
      const user = PEOPLE[code];
      return user ? Promise.resolve(user) : Promise.reject(new Error("unknown code"));
    },
  };
};

interface Answer {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

const setup = async () => {
  const p = await createDemoPipeline();
  cleanups.push(p.cleanup);
  expect((await p.run(["fetch", "DEMO-1"])).exitCode).toBe(0);
  const spawned: (readonly string[])[] = [];
  const spawn: JobSpawn = (_cmd, args) => {
    spawned.push(args);
    return { pid: process.pid };
  };
  const server = await startConsole({
    env: {},
    userHome: p.home,
    port: 0,
    jobs: { user: "console-owner", spawn, processStart: () => Date.now() - 1000, binPath: "/opt/qj/bin.js" },
    team: {
      config: TeamConfigSchema.parse({
        public_url: "http://127.0.0.1:4173/qa",
        oidc: {
          issuer: "https://login.example.test",
          client_id: "qajitsu",
          client_secret: "secret://env/QJ_OIDC",
        },
        roles: [
          { project: "demo", user: "viewer@example.test", role: "viewer" },
          { project: "*", group: "qa-team", role: "tester" },
          { project: "demo", user: "lead@example.test", role: "approver" },
        ],
      }),
      oidc: stubOidc(),
    },
  });
  cleanups.push(server.close);
  /** One person's browser: requests name the public host, as behind the TLS proxy. */
  const browser = () => {
    let cookie = "";
    const send = (method: string, path: string, form?: Record<string, string>, host = "127.0.0.1:4173") =>
      new Promise<Answer>((resolve, reject) => {
        const body = form === undefined ? undefined : new URLSearchParams(form).toString();
        const req = request(
          {
            host: "127.0.0.1",
            port: server.port,
            method,
            path: `/qa${path}`,
            headers: {
              host,
              ...(cookie ? { cookie } : {}),
              ...(body === undefined
                ? {}
                : { origin: "http://127.0.0.1:4173", "content-type": "application/x-www-form-urlencoded" }),
            },
          },
          (res) => {
            let text = "";
            res.on("data", (c: Buffer) => (text += c.toString("utf8")));
            res.on("end", () => {
              resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text });
            });
          },
        );
        req.on("error", reject);
        req.end(body);
      });
    const signIn = async (code: string, next = "/"): Promise<Answer> => {
      const start = await send("GET", `/signin?next=${encodeURIComponent(next)}`);
      const location = String(start.headers["location"] ?? "");
      const state = new URL(location).searchParams.get("state") ?? "";
      const bound = start.headers["set-cookie"];
      cookie = (Array.isArray(bound) ? (bound[0] ?? "") : "").split(";")[0] ?? "";
      const back = await send("GET", `/oidc/callback?state=${state}&code=${code}`);
      const set = back.headers["set-cookie"];
      cookie = (Array.isArray(set) ? (set[0] ?? "") : "").split(";")[0] ?? "";
      return back;
    };
    const csrf = async (path: string): Promise<string> =>
      /name="csrf" value="([^"]+)"/.exec((await send("GET", path)).body)?.[1] ?? "";
    return { send, signIn, csrf };
  };
  return { p, server, spawned, browser };
};

describe("team console (REQ-WEB-17)", () => {
  it("REQ-WEB-17/AC1: nothing is served without a session; sign-in goes through the provider; a forged callback signs nobody in", async () => {
    const s = await setup();
    const b = s.browser();
    const home = await b.send("GET", "/p/demo");
    expect(home.status).toBe(303);
    expect(home.headers["location"]).toBe("/qa/signin?next=%2Fp%2Fdemo");
    const start = await b.send("GET", "/signin?next=%2Fp%2Fdemo");
    expect(String(start.headers["location"])).toMatch(/^https:\/\/login\.example\.test\/authorize\?state=/);
    // A state the console never issued, or the one-time token of the local console, signs nobody in.
    expect((await b.send("GET", "/oidc/callback?state=forged&code=code-tester")).status).toBe(403);
    // Login CSRF: a real state and code, sent to another browser that never started this sign-in, sign nobody in.
    const issued = new URL(String(start.headers["location"])).searchParams.get("state") ?? "";
    const victim = s.browser();
    expect((await victim.send("GET", `/oidc/callback?state=${issued}&code=code-tester`)).status).toBe(403);
    const forged = await b.send("GET", "/oidc/callback?state=forged&code=code-tester");
    expect(forged.headers["set-cookie"]).toBeUndefined();
    expect((await b.send("GET", "/signin?token=anything")).status).toBe(303);
    const back = await b.signIn("code-tester", "/p/demo");
    expect(back.status).toBe(303);
    expect(back.headers["location"]).toBe("/qa/p/demo");
    expect(String(back.headers["set-cookie"])).toMatch(/HttpOnly; SameSite=Lax; Path=\/qa\//);
    expect((await b.send("GET", "/p/demo")).status).toBe(200);
    // Another host name is refused (no DNS rebinding, no other virtual host).
    expect((await b.send("GET", "/p/demo", undefined, "evil.example:4173")).status).toBe(421);
  }, 240_000);

  it("REQ-WEB-17/AC2+AC4: roles per project decide each change; actions name the person; tools are never installed", async () => {
    const s = await setup();
    const outsider = s.browser();
    await outsider.signIn("code-outsider");
    expect((await outsider.send("GET", "/p/demo")).status).toBe(404);
    expect((await outsider.send("GET", "/")).body).not.toContain("/p/demo");

    const viewer = s.browser();
    await viewer.signIn("code-viewer");
    expect((await viewer.send("GET", "/p/demo/t/DEMO-1")).status).toBe(200);
    const vcsrf = await viewer.csrf("/p/demo/t/DEMO-1");
    expect(
      (await viewer.send("POST", "/p/demo/t/DEMO-1/jobs", { csrf: vcsrf, command: "plan" })).status,
    ).toBe(403);
    expect(s.spawned).toHaveLength(0);

    const tester = s.browser();
    await tester.signIn("code-tester");
    const tcsrf = await tester.csrf("/p/demo/t/DEMO-1");
    expect(
      (await tester.send("POST", "/p/demo/t/DEMO-1/jobs", { csrf: tcsrf, command: "plan" })).status,
    ).toBe(303);
    expect(s.spawned).toHaveLength(1);
    const jobs = (await readJobs(qajitsuHome({}, s.p.home))).filter((j) => j.project === "demo");
    expect(jobs[0]?.job?.startedBy).toEqual({ via: "console", user: "tester@example.test" });
    // Publishing is an approver's decision; settings an admin's; installing tools never happens here.
    const runId = s.p.runDir.split("/").at(-1) ?? "";
    expect(
      (await tester.send("POST", "/p/demo/t/DEMO-1/jobs", { csrf: tcsrf, command: "publish", run: runId }))
        .status,
    ).toBe(403);
    expect((await tester.send("POST", "/p/demo/settings/execution", { csrf: tcsrf })).status).toBe(403);
    expect(
      (await tester.send("POST", "/p/demo/jobs", { csrf: tcsrf, command: "setup", variant: "check" })).status,
    ).toBe(403);
    expect((await tester.send("POST", "/projects/add", { csrf: tcsrf })).status).toBe(403);

    const lead = s.browser();
    await lead.signIn("code-approver");
    const lcsrf = await lead.csrf("/p/demo/t/DEMO-1");
    expect(
      (await lead.send("POST", "/p/demo/t/DEMO-1/jobs", { csrf: lcsrf, command: "publish", run: runId }))
        .status,
    ).toBe(303);
    expect((await lead.send("POST", "/p/demo/settings/execution", { csrf: lcsrf })).status).toBe(403);
    // A form token of one person never works in another person's session.
    expect((await lead.send("POST", "/p/demo/t/DEMO-1/jobs", { csrf: tcsrf, command: "plan" })).status).toBe(
      403,
    );
    const recorded = await readFile(
      jobPaths(
        qajitsuHome({}, s.p.home),
        "demo",
        (await readJobs(qajitsuHome({}, s.p.home)))
          .filter((j) => j.project === "demo")
          .find((j) => j.job?.command === "publish")?.id ?? "",
      ).record,
      "utf8",
    );
    expect(recorded).toContain('"user": "lead@example.test"');
  }, 240_000);
});
