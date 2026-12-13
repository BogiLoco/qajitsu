import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobQuestionSchema, JobStateSchema, jobPaths } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import { afterEach, describe, expect, it } from "vitest";
import { enterJobMode, jobModeFromEnv, type JobMode } from "./job-mode.js";

const dirs: string[] = [];
const jobs: JobMode[] = [];
afterEach(async () => {
  for (const j of jobs.splice(0)) j.stop();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const ID = "20261209-120000-ab12";
const T0 = new Date("2026-12-09T12:00:00.000Z");

/** A QAJitsu home with one job folder, as the console creates it. */
const lab = async () => {
  const home = await mkdtemp(join(tmpdir(), "qj-jobmode-"));
  dirs.push(home);
  const paths = jobPaths(home, "shop", ID);
  await mkdir(paths.dir, { recursive: true, mode: 0o700 });
  await chmod(paths.dir, 0o700);
  return { home, paths };
};
const start = async (home: string, jobDir: string, extra: { secret?: string } = {}) => {
  const out: string[] = [];
  const masker = createMasker();
  if (extra.secret) masker.register(extra.secret);
  const job = await enterJobMode({
    jobDir,
    qjHome: home,
    masker,
    stdout: (t) => out.push(t),
    stderr: (t) => out.push(t),
    now: () => T0,
    pid: 4242,
    processStartedAt: T0,
    heartbeatMs: 60_000,
    pollMs: 5,
  });
  jobs.push(job);
  return { job, out, masker };
};
const reply = (dir: string, n: number, answer: string, mode = 0o600) =>
  writeFile(join(dir, "ask", `${String(n)}.reply.json`), JSON.stringify({ n, answer, by: "bogi" }), { mode });
const state = async (file: string) => JobStateSchema.parse(JSON.parse(await readFile(file, "utf8")));
const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 400 && !(await check()); i += 1) await new Promise((r) => setTimeout(r, 5));
};

describe("job mode of the CLI (REQ-WEB-12, ADR-0020)", () => {
  it("REQ-WEB-12/AC4: a job writes its state with its own pid and start time, and its exit code at the end", async () => {
    const { home, paths } = await lab();
    const { job } = await start(home, paths.dir);
    expect(await state(paths.state)).toEqual({
      pid: 4242,
      processStartedAt: T0.toISOString(),
      heartbeatAt: T0.toISOString(),
    });
    await job.finish(2);
    expect((await state(paths.state)).end).toEqual({ code: 2, at: T0.toISOString() });
  });

  it("REQ-WEB-12/AC4: a job records its start as the system reports it, the reading the console compares with", async () => {
    // On Linux, ps derives start times from the boot time, which drifts seconds from the wall clock on cloud machines;
    // a start computed from the wall clock would make the console take a live job for an interrupted one.
    const { home, paths } = await lab();
    const drifted = new Date(Date.now() - 7_000);
    const job = await enterJobMode({
      jobDir: paths.dir,
      qjHome: home,
      masker: createMasker(),
      stdout: () => undefined,
      stderr: () => undefined,
      pid: 4242,
      processStart: (pid) => Promise.resolve(pid === 4242 ? drifted.getTime() : undefined),
      heartbeatMs: 60_000,
    });
    jobs.push(job);
    expect((await state(paths.state)).processStartedAt).toBe(drifted.toISOString());
    await job.finish(0);
    // When the system cannot tell, the job's own uptime is used.
    const other = await lab();
    const fallback = await enterJobMode({
      jobDir: other.paths.dir,
      qjHome: other.home,
      masker: createMasker(),
      stdout: () => undefined,
      stderr: () => undefined,
      pid: 4242,
      processStart: () => Promise.resolve("unknown"),
      heartbeatMs: 60_000,
    });
    jobs.push(fallback);
    const recorded = Date.parse((await state(other.paths.state)).processStartedAt);
    expect(Math.abs(recorded - (Date.now() - process.uptime() * 1000))).toBeLessThan(1_000);
    await fallback.finish(0);
  });

  it("REQ-WEB-12/AC1: only a private job folder of this QAJitsu home turns job mode on", async () => {
    const { home, paths } = await lab();
    await expect(start(home, join(home, "elsewhere"))).rejects.toThrow(/not a job folder/);
    await expect(start(home, join(home, "projects", "shop", "jobs", "not-an-id"))).rejects.toThrow(
      /not a job folder/,
    );
    // A link to a job folder somewhere else.
    const other = await lab();
    const linked = jobPaths(home, "shop", "20261209-120001-cd34").dir;
    await symlink(other.paths.dir, linked);
    await expect(start(home, linked)).rejects.toThrow(/not a job folder/);
    await chmod(paths.dir, 0o777);
    await expect(start(home, paths.dir)).rejects.toThrow(/not a job folder/);
  });

  it("REQ-WEB-12/AC7: output is masked with the secrets the command registers while it runs", async () => {
    const { home, paths } = await lab();
    const { job, out, masker } = await start(home, paths.dir);
    masker.register("s3cr3t-session-value");
    job.write("logged in with s3cr3t-session-value\n");
    job.writeError("error: token s3cr3t-session-value expired\n");
    expect(out.join("")).not.toContain("s3cr3t-session-value");
    expect(out.join("")).toContain("logged in with");
  });

  it("REQ-WEB-12/AC7: at the end the job masks its log with the secrets it knows, which a tool may have printed raw", async () => {
    const { home, paths } = await lab();
    const { job, masker } = await start(home, paths.dir);
    masker.register("raw-tool-printed-secret");
    await writeFile(paths.output, "playwright: login with raw-tool-printed-secret failed\n", { mode: 0o600 });
    await job.finish(3);
    const log = await readFile(paths.output, "utf8");
    expect(log).not.toContain("raw-tool-printed-secret");
    expect(log).toContain("playwright: login with");
  });

  it("REQ-WEB-12/AC4: the end is recorded once and no heartbeat still being written can replace it", async () => {
    const { home, paths } = await lab();
    const { job } = await start(home, paths.dir);
    // A question writes the state (waiting); the end must come after it, never be overwritten by it.
    void job.ask("Anything? ");
    job.finishNow(130);
    await job.finish(0);
    await new Promise((r) => setTimeout(r, 50));
    expect((await state(paths.state)).end).toEqual({ code: 130, at: T0.toISOString() });
  });

  it("REQ-WEB-12/AC1: a job folder under folders others can write is refused", async () => {
    const { home, paths } = await lab();
    await chmod(join(home, "projects", "shop", "jobs"), 0o777);
    await expect(start(home, paths.dir)).rejects.toThrow(/not a job folder/);
  });

  it("REQ-WEB-12/AC6: a question becomes a file; only the reply to that question with an offered answer answers it", async () => {
    const { home, paths } = await lab();
    const { job, masker } = await start(home, paths.dir);
    masker.register("hidden-value-123");
    job.write("Preview of the comment (hidden-value-123)\n");
    // A reply left over from before: it must not answer the new question.
    await mkdir(paths.ask, { recursive: true });
    await reply(paths.dir, 0, "y");
    const answer = job.ask("Publish to SHOP-1? [y/N] ", ["y", "n"]);
    await until(async () => (await readdir(paths.ask)).includes("0.json"));
    const question = JobQuestionSchema.parse(JSON.parse(await readFile(join(paths.ask, "0.json"), "utf8")));
    expect(question).toMatchObject({ n: 0, prompt: "Publish to SHOP-1? [y/N] ", answers: ["y", "n"] });
    expect(question.context).toContain("Preview of the comment");
    expect(question.context).not.toContain("hidden-value-123");
    expect((await state(paths.state)).waiting).toBe(0);
    // A reply for another question, an answer not offered, and a file others can read are all ignored.
    await reply(paths.dir, 1, "y");
    await reply(paths.dir, 0, "yes-please");
    await new Promise((r) => setTimeout(r, 30));
    await reply(paths.dir, 0, "y", 0o644);
    await new Promise((r) => setTimeout(r, 30));
    let settled = false;
    void answer.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    await reply(paths.dir, 0, "n");
    expect(await answer).toBe("n");
    expect((await state(paths.state)).waiting).toBeUndefined();
  });

  it("REQ-WEB-12/AC6: a question without fixed answers takes any short text", async () => {
    const { home, paths } = await lab();
    const { job } = await start(home, paths.dir);
    const answer = job.ask("Environment profile or URL: ");
    await until(async () => (await readdir(paths.ask).catch(() => [] as string[])).includes("0.json"));
    await reply(paths.dir, 0, "staging");
    expect(await answer).toBe("staging");
  });

  it("REQ-WEB-12/AC7: a wrong job folder stops the CLI with a plain error and exit 3, never a stack trace (dogfood C2)", async () => {
    const { home } = await lab();
    const opened = await jobModeFromEnv({
      env: { QAJITSU_HOME: home, QAJITSU_JOB_DIR: "/tmp" },
      home,
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(opened).toEqual({
      error: "Error [JOB_DIR_INVALID]: /tmp is not a job folder of this QAJitsu home.\n",
    });
    expect(await jobModeFromEnv({ env: {}, home, stdout: () => undefined, stderr: () => undefined })).toEqual(
      {},
    );
  });
});
