import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  JobRecordSchema,
  JobReplySchema,
  JobStateSchema,
  RunCancelSchema,
  StepControlSchema,
  createJobId,
  jobLiveness,
  jobPaths,
  readJobs,
  type JobRecord,
  type JobState,
} from "./jobs.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const record = (over: Partial<Record<string, unknown>> = {}): JobRecord =>
  JobRecordSchema.parse({
    schema: 1,
    id: "20261206-201500-ab12",
    project: "shop",
    command: "run",
    args: ["DEMO-1", "--env=local"],
    ticket: "DEMO-1",
    startedBy: { via: "console", user: "bogi" },
    startedAt: "2026-12-06T20:15:00.000Z",
    pid: 4242,
    ...over,
  });
const state = (over: Partial<Record<string, unknown>> = {}): JobState =>
  JobStateSchema.parse({
    pid: 4242,
    processStartedAt: "2026-12-06T20:15:00.000Z",
    heartbeatAt: "2026-12-06T20:16:00.000Z",
    ...over,
  });
const at = (iso: string) => new Date(iso);
// The job's process started at 20:15:00; `starts` maps a pid to the start time of the process holding it now.
const STARTED = Date.parse("2026-12-06T20:15:00.000Z");
const starts =
  (map: Record<number, number> = {}) =>
  (pid: number): number | undefined =>
    map[pid];
const alive = (pids: number[]) => starts(Object.fromEntries(pids.map((p) => [p, STARTED])));

describe("console jobs (REQ-WEB-12, ADR-0020)", () => {
  it("REQ-WEB-12/AC1: a job record holds the command and its arguments, never the environment or extra fields", () => {
    expect(record().command).toBe("run");
    expect(() => record({ env: { JIRA_TOKEN: "x" } })).toThrow();
    expect(() => record({ command: "clean" })).toThrow();
    expect(() => record({ project: "Not A Slug" })).toThrow();
    expect(() => record({ args: Array.from({ length: 65 }, () => "x") })).toThrow();
    expect(() => record({ startedBy: { via: "agent", user: "x" } })).toThrow();
  });

  it("REQ-WEB-12/AC4: a job is running only while its own pid is alive and its heartbeat is fresh", () => {
    const now = at("2026-12-06T20:16:20.000Z");
    expect(jobLiveness({ job: record(), state: state(), now, processStart: alive([4242]) })).toBe("running");
    expect(
      jobLiveness({ job: record(), state: state({ waiting: 0 }), now, processStart: alive([4242]) }),
    ).toBe("waiting");
    // 30 seconds without a heartbeat: the process is there but not answering.
    expect(
      jobLiveness({
        job: record(),
        state: state(),
        now: at("2026-12-06T20:16:31.000Z"),
        processStart: alive([4242]),
      }),
    ).toBe("not-responding");
    expect(
      jobLiveness({
        job: record(),
        state: state(),
        now: at("2026-12-06T20:16:30.000Z"),
        processStart: alive([4242]),
      }),
    ).toBe("running");
  });

  it("REQ-WEB-12/AC4: a job with no end and a dead pid is interrupted; an ended job is ended whatever its pid", () => {
    const now = at("2026-12-06T20:16:20.000Z");
    expect(jobLiveness({ job: record(), state: state(), now, processStart: alive([]) })).toBe("interrupted");
    const ended = state({ end: { code: 2, at: "2026-12-06T20:16:10.000Z" } });
    expect(jobLiveness({ job: record(), state: ended, now, processStart: alive([]) })).toBe("ended");
    expect(jobLiveness({ job: record(), state: ended, now, processStart: alive([4242]) })).toBe("ended");
  });

  it("REQ-WEB-12/AC4: a reused pid is never taken for the job: the process holding it must have the job's start time", () => {
    const now = at("2026-12-06T20:16:20.000Z");
    // The job crashed without an end; within seconds the OS gave pid 4242 to a process that started at 20:16:10.
    const stranger = starts({ 4242: Date.parse("2026-12-06T20:16:10.000Z") });
    expect(jobLiveness({ job: record(), state: state(), now, processStart: stranger })).toBe("interrupted");
    // A state naming another pid is not this job's.
    expect(
      jobLiveness({ job: record(), state: state({ pid: 777 }), now, processStart: alive([4242, 777]) }),
    ).toBe("interrupted");
    // Start times read from the system are coarse: two seconds apart is the same process.
    const coarse = starts({ 4242: STARTED + 1500 });
    expect(jobLiveness({ job: record(), state: state(), now, processStart: coarse })).toBe("running");
  });

  it("REQ-WEB-12/AC4: a heartbeat from the future or from before the job started is not trusted as alive", () => {
    const now = at("2026-12-06T20:16:20.000Z");
    expect(
      jobLiveness({
        job: record(),
        state: state({ heartbeatAt: "2026-12-06T21:00:00.000Z" }),
        now,
        processStart: alive([4242]),
      }),
    ).toBe("not-responding");
    expect(
      jobLiveness({
        job: record(),
        state: state({ heartbeatAt: "2026-12-06T20:14:00.000Z" }),
        now,
        processStart: alive([4242]),
      }),
    ).toBe("not-responding");
    expect(
      jobLiveness({
        job: record({ startedAt: "2026-12-06T21:00:00.000Z" }),
        now,
        processStart: alive([4242]),
      }),
    ).toBe("interrupted");
  });

  it("REQ-WEB-12/AC4: before the child writes its first state it counts as starting for 30 seconds only", () => {
    expect(
      jobLiveness({ job: record(), now: at("2026-12-06T20:15:20.000Z"), processStart: alive([4242]) }),
    ).toBe("running");
    expect(
      jobLiveness({ job: record(), now: at("2026-12-06T20:15:31.000Z"), processStart: alive([4242]) }),
    ).toBe("interrupted");
    expect(jobLiveness({ job: record(), now: at("2026-12-06T20:15:10.000Z"), processStart: alive([]) })).toBe(
      "interrupted",
    );
  });

  it("REQ-WEB-12/AC6 + REQ-WEB-05/AC7: replies, cancel and step control carry no status", () => {
    expect(() => JobReplySchema.parse({ n: 0, answer: "y", by: "bogi", status: "PASSED" })).toThrow();
    expect(() =>
      RunCancelSchema.parse({ by: "bogi", at: "2026-12-06T20:15:00.000Z", status: "PASSED" }),
    ).toThrow();
    expect(StepControlSchema.parse({ paused: true, next: 0, paceMs: 0 }).paused).toBe(true);
    expect(() => StepControlSchema.parse({ paused: false, next: -1, paceMs: 0 })).toThrow();
    expect(() => StepControlSchema.parse({ paused: false, next: 0, paceMs: 10_001 })).toThrow();
  });

  it("REQ-WEB-12/AC1: job ids are time-ordered and deterministic with injected time and randomness", () => {
    expect(createJobId(at("2026-12-06T20:15:03.000Z"), () => 0)).toBe("20261206-201503-aaaa");
    expect(jobPaths("/home/q", "shop", "20261206-201503-aaaa")).toEqual({
      dir: "/home/q/projects/shop/jobs/20261206-201503-aaaa",
      record: "/home/q/projects/shop/jobs/20261206-201503-aaaa/job.json",
      state: "/home/q/projects/shop/jobs/20261206-201503-aaaa/state.json",
      output: "/home/q/projects/shop/jobs/20261206-201503-aaaa/output.log",
      ask: "/home/q/projects/shop/jobs/20261206-201503-aaaa/ask",
    });
    expect(() => jobPaths("/home/q", "shop", "../../etc")).toThrow();
  });

  it("REQ-WEB-12/AC2+AC4: every project's jobs are read back; an unreadable job is reported, not dropped or guessed", async () => {
    const home = await mkdtemp(join(tmpdir(), "qj-jobs-"));
    dirs.push(home);
    const good = jobPaths(home, "shop", "20261206-201500-ab12");
    await mkdir(good.dir, { recursive: true });
    await writeFile(good.record, JSON.stringify(record()));
    await writeFile(good.state, JSON.stringify(state()));
    const other = jobPaths(home, "bank", "20261206-201600-cd34");
    await mkdir(other.dir, { recursive: true });
    await writeFile(other.record, JSON.stringify(record({ id: "20261206-201600-cd34", project: "bank" })));
    const broken = jobPaths(home, "bank", "20261206-201700-ef56");
    await mkdir(broken.dir, { recursive: true });
    await writeFile(broken.record, "{ not json");
    await mkdir(join(home, "projects", "bank", "jobs", "not-a-job-id"), { recursive: true });
    // A record copied into another job's folder names another project and id.
    const copied = jobPaths(home, "bank", "20261206-201800-gh78");
    await mkdir(copied.dir, { recursive: true });
    await writeFile(copied.record, JSON.stringify(record()));
    // A state that exists but cannot be read is a problem, not "no state yet".
    const unreadable = jobPaths(home, "shop", "20261206-201900-ij90");
    await mkdir(join(unreadable.state), { recursive: true });
    await writeFile(unreadable.record, JSON.stringify(record({ id: "20261206-201900-ij90" })));

    const jobs = await readJobs(home);
    expect(jobs.map((j) => `${j.project}/${j.id}`)).toEqual([
      "bank/20261206-201600-cd34",
      "bank/20261206-201700-ef56",
      "bank/20261206-201800-gh78",
      "shop/20261206-201500-ab12",
      "shop/20261206-201900-ij90",
    ]);
    expect(jobs[0]?.state).toBeUndefined();
    expect(jobs[1]?.problem).toBe("job.json cannot be read");
    expect(jobs[1]?.job).toBeUndefined();
    expect(jobs[2]).toMatchObject({ problem: "job.json does not match its folder" });
    expect(jobs[2]?.job).toBeUndefined();
    expect(jobs[3]?.state?.pid).toBe(4242);
    expect(jobs[4]).toMatchObject({ problem: "state.json cannot be read" });
    expect(await readJobs(join(home, "missing"))).toEqual([]);
  });

  it("REQ-WEB-12/AC3: a jobs folder that cannot be listed is an error, never 'no jobs' (the limits would count zero)", async () => {
    const home = await mkdtemp(join(tmpdir(), "qj-jobs-"));
    dirs.push(home);
    await mkdir(join(home, "projects", "shop"), { recursive: true });
    // A file where the jobs folder should be: listing it fails with ENOTDIR.
    await writeFile(join(home, "projects", "shop", "jobs"), "");
    await expect(readJobs(home)).rejects.toThrow(/cannot list/);
  });
});
