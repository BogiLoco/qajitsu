import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { jobPaths, qajitsuHome } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import type { JobSpawn } from "./jobs.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const TOKEN = "fictional-console-token-0123456789abcd";

/** A demo project, a console over its home whose jobs start through a fake spawn, signed in. */
const setup = async (options: { maxJobs?: number } = {}) => {
  const p = await createDemoPipeline();
  cleanups.push(p.cleanup);
  const spawned: { args: readonly string[]; env: Readonly<Record<string, string | undefined>> }[] = [];
  let pid = 7000;
  const alive = new Map<number, number>();
  const spawn: JobSpawn = (_cmd, args, opts) => {
    spawned.push({ args, env: opts.env });
    pid += 1;
    alive.set(pid, Date.now() - 1000);
    return { pid };
  };
  const server = await startConsole({
    env: {},
    userHome: p.home,
    token: TOKEN,
    jobs: {
      user: "qa-lead",
      spawn,
      processStart: (n) => alive.get(n),
      binPath: "/opt/qj/bin.js",
      ...options,
    },
  });
  cleanups.push(server.close);
  const start = new URL(server.url);
  const prefix = start.pathname.replace(/\/signin$/, "");
  const signin = await fetch(server.url, { redirect: "manual" });
  const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const get = (path: string) =>
    fetch(`${start.origin}${prefix}${path}`, { headers: { cookie }, redirect: "manual" });
  const csrfFrom = async (path: string) =>
    /name="csrf" value="([^"]+)"/.exec(await (await get(path)).text())?.[1] ?? "";
  const post = async (path: string, form: Record<string, string>) =>
    fetch(`${start.origin}${prefix}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: start.origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  return { p, spawned, alive, get, post, csrfFrom, prefix, qjHome: qajitsuHome({}, p.home) };
};

describe("console jobs: pages (REQ-WEB-12)", () => {
  it("REQ-WEB-12/AC1+AC2: a ticket's page starts work; the job runs the CLI and its page shows its state and masked log", async () => {
    const s = await setup();
    const ticketPage = await (await s.get("/p/demo/t/DEMO-1")).text();
    expect(ticketPage).toContain('action="');
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    const started = await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "fetch", ref: "shop=main" });
    expect(started.status).toBe(303);
    const location = started.headers.get("location") ?? "";
    expect(location).toMatch(/\/jobs\/demo\/\d{8}-\d{6}-[a-z0-9]{4}$/);
    expect(s.spawned[0]?.args).toEqual([
      "/opt/qj/bin.js",
      "--project",
      "demo",
      "fetch",
      "DEMO-1",
      "--ref=shop=main",
    ]);
    const id = location.split("/").at(-1) ?? "";
    await writeFile(
      jobPaths(s.qjHome, "demo", id).output,
      "Run 20261209-1500-abcd for DEMO-1\ntoken=sk-ant-abcdefghijklmnopqrstuvwxyz\n",
    );
    const jobPage = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(jobPage).toContain("fetch DEMO-1");
    expect(jobPage).toContain("running");
    expect(jobPage).toContain("Run 20261209-1500-abcd for DEMO-1");
    expect(jobPage).not.toContain("sk-ant-abcdefghijklmnopqrstuvwxyz");
    // While it runs the page refreshes itself, without any script.
    expect(jobPage).toMatch(/<meta http-equiv="refresh" content="\d+">/);
    // Every page lists the running jobs.
    expect(await (await s.get("/")).text()).toContain(`/jobs/demo/${id}`);
  }, 240_000);

  it("REQ-WEB-12/AC3: the same work twice is refused with the reason, and nothing more starts", async () => {
    const s = await setup();
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    expect((await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "plan" })).status).toBe(303);
    const again = await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "plan" });
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("already runs");
    expect(s.spawned).toHaveLength(1);
    const bad = await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "fetch", pr: "file:///etc/passwd" });
    expect(bad.status).toBe(409);
    expect(await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "clean" })).toMatchObject({ status: 400 });
    expect(await s.post("/p/demo/t/DEMO-1/jobs", { csrf: "wrong", command: "plan" })).toMatchObject({
      status: 403,
    });
    expect(s.spawned).toHaveLength(1);
  }, 240_000);

  it("REQ-WEB-12/AC7 + INV-1: an ended job shows its exit code, never a test status; a failed one says it failed", async () => {
    const s = await setup();
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    const location =
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "run" })).headers.get("location") ?? "";
    const id = location.split("/").at(-1) ?? "";
    const paths = jobPaths(s.qjHome, "demo", id);
    const record = JSON.parse(await readFile(paths.record, "utf8")) as { pid: number };
    const end = async (code: number) =>
      writeFile(
        paths.state,
        JSON.stringify({
          pid: record.pid,
          processStartedAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
          end: { code, at: new Date().toISOString() },
        }),
      );
    await end(0);
    const ok = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(ok).toContain("ended (exit 0)");
    // The page's style sheet names status classes for other pages; its content holds no test status.
    expect(ok.replace(/<style>[\s\S]*?<\/style>/, "")).not.toMatch(/PASSED|FAILED|NOT_RUN|BLOCKED/);
    expect(ok).not.toContain('http-equiv="refresh"');
    await end(3);
    const failed = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(failed).toContain("failed (exit 3)");
    s.alive.delete(record.pid);
    await writeFile(
      paths.state,
      JSON.stringify({
        pid: record.pid,
        processStartedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
      }),
    );
    expect(await (await s.get(`/jobs/demo/${id}`)).text()).toContain("interrupted");
    // A tool of the job swaps its log for a link to another file: the page never shows that file.
    await writeFile(join(s.qjHome, "private-notes.txt"), "password-of-someone-else-123");
    await rm(paths.output);
    await symlink(join(s.qjHome, "private-notes.txt"), paths.output);
    const linked = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(linked).not.toContain("password-of-someone-else-123");
    expect(linked).toContain("could not be scanned");
    // The same while the job still runs, when its log is not scanned yet.
    s.alive.set(record.pid, Date.now());
    await writeFile(
      paths.state,
      JSON.stringify({
        pid: record.pid,
        processStartedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
      }),
    );
    const running = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(running).toContain("running");
    expect(running).not.toContain("password-of-someone-else-123");
    expect((await s.get("/jobs/demo/not-a-job")).status).toBe(404);
    expect((await s.get("/jobs/other/20261209-150000-abcd")).status).toBe(404);
  }, 240_000);
});
