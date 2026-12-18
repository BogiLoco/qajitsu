import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
const setup = async (options: { maxJobs?: number; cancelGraceMs?: number } = {}) => {
  const p = await createDemoPipeline();
  cleanups.push(p.cleanup);
  const spawned: { args: readonly string[]; env: Readonly<Record<string, string | undefined>> }[] = [];
  let pid = 7000;
  const alive = new Map<number, number>();
  const signals: [number, string][] = [];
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
      kill: (pid: number, signal: NodeJS.Signals) => {
        signals.push([pid, signal]);
      },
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
  return { p, spawned, alive, signals, get, post, csrfFrom, prefix, qjHome: qajitsuHome({}, p.home) };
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

  it("REQ-WEB-12/AC2+AC4: the tray on every page lists the job with a link to its run's live view; a job whose process died offers to resume its run", async () => {
    const s = await setup();
    const RUN = "20261003-1046-aaaa";
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    const location =
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "run", run: RUN })).headers.get("location") ??
      "";
    const id = location.split("/").at(-1) ?? "";
    for (const path of ["/", "/p/demo", "/p/demo/t/DEMO-1"]) {
      const html = await (await s.get(path)).text();
      expect(html).toContain(
        '<aside class="jobs"><strong>Jobs</strong> <span class="muted">(1 running)</span>',
      );
      expect(html).toMatch(new RegExp(`href="[^"]*/jobs/demo/${id}">demo: run DEMO-1</a>`));
      expect(html).toMatch(new RegExp(`href="[^"]*/p/demo/t/DEMO-1/r/${RUN}/live">live</a>`));
    }
    // A running job offers no resume.
    expect(await (await s.get(`/jobs/demo/${id}`)).text()).not.toContain('value="resume"');
    const record = JSON.parse(await readFile(jobPaths(s.qjHome, "demo", id).record, "utf8")) as {
      pid: number;
    };
    s.alive.delete(record.pid);
    const dead = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(dead).toContain("interrupted");
    expect(dead).toMatch(
      new RegExp(
        `action="[^"]*/p/demo/t/DEMO-1/jobs"><input type="hidden" name="csrf" value="[^"]+"><input type="hidden" name="command" value="resume"><input type="hidden" name="run" value="${RUN}"><button type="submit">Resume</button>`,
      ),
    );
    // The tray no longer links the live view of a job that is gone.
    expect(await (await s.get("/p/demo")).text()).not.toMatch(/r\/20261003-1046-aaaa\/live">live/);
    // Resume starts qj resume on the same run, as a new job.
    const resumed = await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "resume", run: RUN });
    expect(resumed.status).toBe(303);
    expect(s.spawned.at(-1)?.args.slice(-3)).toEqual(["resume", "DEMO-1", `--run=${RUN}`]);
  }, 120_000);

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

  it("REQ-WEB-12/AC1+AC4: Cancel on a run's job asks the run to stop, then signals its process group if it does not", async () => {
    const s = await setup({ cancelGraceMs: 100 });
    await s.p.run(["fetch", "DEMO-1"]);
    const runId = s.p.runDir.split("/").at(-1) ?? "";
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    const location =
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "run", run: runId })).headers.get("location") ??
      "";
    const id = location.split("/").at(-1) ?? "";
    const page = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(page).toContain(`action="${s.prefix}/jobs/demo/${id}/cancel"`);
    // The job holds its run, as a real run does.
    const job = JSON.parse(await readFile(jobPaths(s.qjHome, "demo", id).record, "utf8")) as { pid: number };
    await writeFile(join(s.p.runDir, "run.lock"), String(job.pid));
    const cancelled = await s.post(`/jobs/demo/${id}/cancel`, { csrf });
    expect(cancelled.status).toBe(303);
    const request = JSON.parse(await readFile(join(s.p.runDir, "control", "cancel.json"), "utf8")) as {
      by: string;
    };
    expect(request.by).toBe("qa-lead");
    // Still alive after the grace: the process group gets SIGTERM; nothing before.
    expect(s.signals).toEqual([]);
    await new Promise((r) => setTimeout(r, 400));
    const pid = JSON.parse(await readFile(jobPaths(s.qjHome, "demo", id).record, "utf8")) as { pid: number };
    expect(s.signals[0]).toEqual([-pid.pid, "SIGTERM"]);
  }, 240_000);

  it("REQ-WEB-12/AC4: Cancel on a fetch stops its process group at once; a job that is gone or a forged id is refused", async () => {
    const s = await setup();
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    const location =
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "fetch" })).headers.get("location") ?? "";
    const id = location.split("/").at(-1) ?? "";
    const record = JSON.parse(await readFile(jobPaths(s.qjHome, "demo", id).record, "utf8")) as {
      pid: number;
    };
    expect((await s.post(`/jobs/demo/${id}/cancel`, { csrf })).status).toBe(303);
    expect(s.signals).toEqual([[-record.pid, "SIGTERM"]]);
    // A job whose process is gone is never signalled.
    s.alive.delete(record.pid);
    expect((await s.post(`/jobs/demo/${id}/cancel`, { csrf })).status).toBe(409);
    expect(s.signals).toHaveLength(1);
    expect((await s.post(`/jobs/demo/20261209-150000-zzzz/cancel`, { csrf })).status).toBe(404);
    expect((await s.post(`/jobs/demo/${id}/cancel`, { csrf: "wrong" })).status).toBe(403);
  }, 240_000);

  it("REQ-WEB-12/AC4: a cancel never lands in a run the job does not hold; that job is stopped directly", async () => {
    const s = await setup({ cancelGraceMs: 100 });
    await s.p.run(["fetch", "DEMO-1"]);
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    // A run job without --run; meanwhile another process holds the ticket's latest run.
    const location =
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "run" })).headers.get("location") ?? "";
    const id = location.split("/").at(-1) ?? "";
    const job = JSON.parse(await readFile(jobPaths(s.qjHome, "demo", id).record, "utf8")) as { pid: number };
    await writeFile(join(s.p.runDir, "run.lock"), String(process.pid));
    expect((await s.post(`/jobs/demo/${id}/cancel`, { csrf })).status).toBe(303);
    await expect(readFile(join(s.p.runDir, "control", "cancel.json"))).rejects.toThrow();
    expect(s.signals).toEqual([[-job.pid, "SIGTERM"]]);
  }, 240_000);

  it("REQ-WEB-12/AC4: a control folder that is a link is never written through", async () => {
    const s = await setup({ cancelGraceMs: 100 });
    await s.p.run(["fetch", "DEMO-1"]);
    const runId = s.p.runDir.split("/").at(-1) ?? "";
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    const location =
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "run", run: runId })).headers.get("location") ??
      "";
    const id = location.split("/").at(-1) ?? "";
    const job = JSON.parse(await readFile(jobPaths(s.qjHome, "demo", id).record, "utf8")) as { pid: number };
    await writeFile(join(s.p.runDir, "run.lock"), String(job.pid));
    const elsewhere = join(s.qjHome, "elsewhere");
    await mkdir(elsewhere, { recursive: true });
    await symlink(elsewhere, join(s.p.runDir, "control"));
    await s.post(`/jobs/demo/${id}/cancel`, { csrf });
    await expect(readFile(join(elsewhere, "cancel.json"))).rejects.toThrow();
    expect(s.signals).toEqual([[-job.pid, "SIGTERM"]]);
  }, 240_000);

  it("REQ-WEB-12/AC5: the ticket page shows the stages from the run's records and one next step", async () => {
    const s = await setup();
    const before = await (await s.get("/p/demo/t/DEMO-1")).text();
    expect(before).toContain("<h2>Pipeline</h2>");
    expect(before).toMatch(
      /name="command" value="fetch"><input type="hidden" name="run" value=""><button type="submit" class="primary">Fetch the ticket/,
    );
    await s.p.run(["fetch", "DEMO-1"]);
    const runId = s.p.runDir.split("/").at(-1) ?? "";
    const fetched = await (await s.get("/p/demo/t/DEMO-1")).text();
    expect(fetched).toContain('<span class="stage-name">fetch</span> <span class="stage-state">done</span>');
    expect(fetched).toContain(
      `name="command" value="plan"><input type="hidden" name="run" value="${runId}">`,
    );
    // A job of the ticket that runs is the one next step: follow it.
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    const location =
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "plan", run: runId })).headers.get(
        "location",
      ) ?? "";
    const id = location.split("/").at(-1) ?? "";
    const busy = await (await s.get("/p/demo/t/DEMO-1")).text();
    expect(busy).toContain(
      `<strong>Next:</strong> <a href="${s.prefix}/jobs/demo/${id}">Follow the plan job</a>`,
    );
  }, 240_000);

  it("REQ-WEB-12/AC6: the publish preview is a form; nothing is confirmed but the question the job waits on", async () => {
    const s = await setup();
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    const location =
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "publish" })).headers.get("location") ?? "";
    expect(s.spawned[0]?.args.slice(-2)).toEqual(["publish", "DEMO-1"]);
    // Publish in a job never passes --auto-publish: the CLI asks for the preview's confirmation.
    expect(s.spawned[0]?.args.join(" ")).not.toContain("auto-publish");
    const id = location.split("/").at(-1) ?? "";
    const paths = jobPaths(s.qjHome, "demo", id);
    const record = JSON.parse(await readFile(paths.record, "utf8")) as { pid: number };
    const state = (waiting?: number) =>
      writeFile(
        paths.state,
        JSON.stringify({
          pid: record.pid,
          processStartedAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
          ...(waiting === undefined ? {} : { waiting }),
        }),
      );
    await mkdir(paths.ask, { recursive: true, mode: 0o700 });
    await writeFile(
      join(paths.ask, "0.json"),
      JSON.stringify({
        n: 0,
        prompt: "Publish this to DEMO-1? [y/N] ",
        answers: [],
        context: "DEMO-1: 2 PASSED\ntoken=sk-ant-abcdefghijklmnopqrstuvwxyz\n",
      }),
      { mode: 0o600 },
    );
    await state(0);
    const waiting = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(waiting).toContain(`action="${s.prefix}/jobs/demo/${id}/answer"`);
    expect(waiting).toContain(">Publish</button>");
    expect(waiting).toContain(">Do not publish</button>");
    expect(waiting).toContain("DEMO-1: 2 PASSED");
    expect(waiting).not.toContain("sk-ant-abcdefghijklmnopqrstuvwxyz");
    // A page that waits for a person never reloads under their hand.
    expect(waiting).not.toContain('http-equiv="refresh"');
    const reply = join(paths.ask, "0.reply.json");
    expect((await s.post(`/jobs/demo/${id}/answer`, { csrf, n: "0", answer: "yes please" })).status).toBe(
      400,
    );
    expect((await s.post(`/jobs/demo/${id}/answer`, { csrf, n: "1", answer: "y" })).status).toBe(409);
    expect((await s.post(`/jobs/demo/${id}/answer`, { csrf: "wrong", n: "0", answer: "y" })).status).toBe(
      403,
    );
    await expect(readFile(reply)).rejects.toThrow();
    expect((await s.post(`/jobs/demo/${id}/answer`, { csrf, n: "0", answer: "y" })).status).toBe(303);
    expect(JSON.parse(await readFile(reply, "utf8"))).toEqual({ n: 0, answer: "y", by: "qa-lead" });
    // Answered, the job not yet past it: the page does not ask again; it follows the job (found by SELF-6).
    const answered = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(answered).not.toContain(`action="${s.prefix}/jobs/demo/${id}/answer"`);
    expect(answered).toContain("Answer sent");
    expect(answered).toMatch(/<meta http-equiv="refresh" content="\d+">/);
    // No question open any more: nothing is written.
    await rm(reply);
    await state();
    expect((await s.post(`/jobs/demo/${id}/answer`, { csrf, n: "0", answer: "y" })).status).toBe(409);
    await expect(readFile(reply)).rejects.toThrow();
  }, 240_000);

  it("REQ-WEB-12/AC6: bugs are filed by a job that asks first; the cases are checked", async () => {
    const s = await setup();
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    expect(
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "bug", cases: "TC-01,TC-03" })).status,
    ).toBe(303);
    expect(s.spawned[0]?.args.slice(-3)).toEqual(["bug", "DEMO-1", "--cases=TC-01,TC-03"]);
    expect(s.spawned[0]?.args.join(" ")).not.toMatch(/--yes|--force-new/);
    expect(
      (await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "bug", cases: "TC-01;rm -rf" })).status,
    ).toBe(409);
    expect(s.spawned).toHaveLength(1);
  }, 240_000);

  it("REQ-WEB-13/AC2+AC5: a project's page checks its health as jobs: doctor, recommendations and the connection test", async () => {
    const s = await setup();
    const page = await (await s.get("/p/demo")).text();
    expect(page).toContain("<h2>Health</h2>");
    const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
    expect((await s.post("/p/demo/jobs", { csrf, command: "doctor", variant: "" })).status).toBe(303);
    expect((await s.post("/p/demo/jobs", { csrf, command: "doctor", variant: "online" })).status).toBe(303);
    expect(s.spawned.map((x) => x.args.slice(1))).toEqual([
      ["--project", "demo", "doctor"],
      ["--project", "demo", "doctor", "--online"],
    ]);
    expect((await s.post("/p/demo/jobs", { csrf, command: "doctor", variant: "--fix" })).status).toBe(409);
    expect((await s.post("/p/demo/jobs", { csrf, command: "run" })).status).toBe(400);
    expect((await s.post("/p/demo/jobs", { csrf: "wrong", command: "doctor" })).status).toBe(403);
  }, 240_000);

  it("REQ-WEB-13/AC6: tools are installed only after a plan, from its page, with a confirmation", async () => {
    const s = await setup();
    const csrf = await s.csrfFrom("/p/demo");
    // Installing without having read a plan is refused; nothing starts.
    expect((await s.post("/p/demo/jobs", { csrf, command: "setup", variant: "install" })).status).toBe(400);
    expect(s.spawned).toHaveLength(0);
    const location =
      (await s.post("/p/demo/jobs", { csrf, command: "setup", variant: "check" })).headers.get("location") ??
      "";
    expect(s.spawned[0]?.args.slice(-2)).toEqual(["setup", "--check"]);
    const id = location.split("/").at(-1) ?? "";
    const paths = jobPaths(s.qjHome, "demo", id);
    const record = JSON.parse(await readFile(paths.record, "utf8")) as { pid: number };
    // While the plan runs, nothing to install yet.
    expect(await (await s.get(`/jobs/demo/${id}`)).text()).not.toContain("Install these tools");
    await writeFile(
      paths.state,
      JSON.stringify({
        pid: record.pid,
        processStartedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
        end: { code: 0, at: new Date().toISOString() },
      }),
    );
    const planned = await (await s.get(`/jobs/demo/${id}`)).text();
    expect(planned).toContain("Install these tools");
    expect(planned).toMatch(/name="confirm" value="1" required/);
    expect(planned).toContain(`name="plan" value="${id}"`);
    const install = (plan: string) =>
      s.post("/p/demo/jobs", { csrf, command: "setup", variant: "install", confirm: "1", plan });
    // Not bound to a check that printed its plan: refused, nothing starts.
    expect((await install("")).status).toBe(400);
    expect((await install(id)).status).toBe(400);
    expect((await install("../../etc")).status).toBe(400);
    expect(s.spawned).toHaveLength(1);
    const hash = "a".repeat(64);
    await writeFile(paths.output, `Toolchain plan (/t):\nPlan hash: ${"b".repeat(64)}\nPlan hash: ${hash}\n`);
    expect((await install(id)).status).toBe(303);
    // Setup installs exactly the plan read; if it changed since, it installs nothing.
    expect(s.spawned.at(-1)?.args.slice(-3)).toEqual(["setup", "--yes", `--plan-hash=${hash}`]);
  }, 240_000);

  it("REQ-WEB-15/AC2+AC4: a ticket with runs offers promote, feedback, verify and reproduce; the jobs run the CLI on the run's own folder", async () => {
    const s = await setup();
    // A fetch makes the ticket's first run.
    expect((await s.p.run(["fetch", "DEMO-1"])).exitCode).toBe(0);
    const runId = s.p.runDir.split("/").at(-1) ?? "";
    const page = await (await s.get("/p/demo/t/DEMO-1")).text();
    for (const command of ["promote", "feedback", "note", "verify-report", "reproduce"])
      expect(page).toContain(`name="command" value="${command}"`);
    const csrf = await s.csrfFrom("/p/demo/t/DEMO-1");
    const verify = await s.post("/p/demo/t/DEMO-1/jobs", {
      csrf,
      command: "verify-report",
      run: runId,
      runDir: "/etc",
    });
    expect(verify.status).toBe(303);
    expect(s.spawned.at(-1)?.args.slice(1)).toEqual(["--project", "demo", "verify-report", s.p.runDir]);
    const note = await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "note", note: "--yes ship it" });
    expect(note.status).toBe(303);
    expect(s.spawned.at(-1)?.args.slice(3)).toEqual(["note", "DEMO-1", "--", "--yes ship it"]);
    // The CLI takes exactly those arguments: the note is stored as text, not read as --yes.
    const cli = await s.p.run(["note", "DEMO-1", "--", "--yes ship it"]);
    expect(cli.exitCode).toBe(0);
    expect((await s.p.run(["status"])).out).toContain("--yes ship it");
    // A run that is not an id never names a folder.
    const forged = await s.post("/p/demo/t/DEMO-1/jobs", { csrf, command: "reproduce", run: "../../x" });
    expect(forged.status).toBe(409);
  }, 240_000);

  it("REQ-WEB-15/AC1: a project's page starts regression, release, map and knowledge jobs as the CLI commands", async () => {
    const s = await setup();
    const page = await (await s.get("/p/demo")).text();
    for (const command of ["regression", "release", "map", "knowledge"])
      expect(page).toContain(`name="command" value="${command}"`);
    const csrf = await s.csrfFrom("/p/demo");
    const release = await s.post("/p/demo/jobs", {
      csrf,
      command: "release",
      name: "Sprint 12",
      variant: "sprint",
    });
    expect(release.status).toBe(303);
    expect(s.spawned.at(-1)?.args.slice(1)).toEqual([
      "--project",
      "demo",
      "release",
      "--sprint",
      "--",
      "Sprint 12",
    ]);
    const search = await s.post("/p/demo/jobs", {
      csrf,
      command: "knowledge",
      variant: "search",
      query: "refunds",
    });
    expect(search.status).toBe(303);
    expect(s.spawned.at(-1)?.args.slice(3)).toEqual(["knowledge", "search", "--", "refunds"]);
    const refused = await s.post("/p/demo/jobs", { csrf, command: "plan" });
    expect(refused.status).toBe(400);
    // Removing documents needs its own confirmation; adding reads only inside the project.
    const remove = { csrf, command: "knowledge", variant: "remove", query: "docs" };
    expect((await s.post("/p/demo/jobs", remove)).status).toBe(400);
    expect((await s.post("/p/demo/jobs", { ...remove, confirm: "1" })).status).toBe(303);
    expect(s.spawned.at(-1)?.args.slice(3)).toEqual(["knowledge", "remove", "--", "docs"]);
    const add = { csrf, command: "knowledge", variant: "add" };
    expect((await s.post("/p/demo/jobs", { ...add, query: "/etc" })).status).toBe(400);
    expect((await s.post("/p/demo/jobs", { ...add, query: "../.." })).status).toBe(400);
    const ok = await s.post("/p/demo/jobs", { ...add, query: "tickets" });
    expect(ok.status).toBe(303);
    expect(s.spawned.at(-1)?.args.at(-1)).toBe(join(s.p.project, "tickets"));
    // The CLI reads the name after -- as the release name.
    const cli = await s.p.run(["release", "--sprint", "--", "Sprint 12"]);
    expect(cli.err).not.toMatch(/unknown option|too many arguments/);
  }, 240_000);
});
