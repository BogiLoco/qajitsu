import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobRecordSchema, jobPaths, type JobCommand } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { jobArgs, listJobs, scanEndedJobLog, startJob, type JobForm, type JobSpawn } from "./jobs.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const T0 = new Date("2026-12-09T15:00:00.000Z");

/** A fake spawn: records what it was asked and hands out pids that stay alive with a known start time. */
const lab = async () => {
  const home = await mkdtemp(join(tmpdir(), "qj-jobs-"));
  dirs.push(home);
  const calls: { cmd: string; args: readonly string[]; env: Readonly<Record<string, string | undefined>> }[] =
    [];
  let pid = 5000;
  const starts = new Map<number, number>();
  const spawn: JobSpawn = (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts.env });
    pid += 1;
    starts.set(pid, T0.getTime());
    return { pid };
  };
  let seq = 0;
  const start = (slug: string, command: JobCommand, form: JobForm, extra: Record<string, unknown> = {}) =>
    startJob({
      qjHome: home,
      slug,
      command,
      form,
      user: "bogi",
      env: { QAJITSU_HOME: home, PATH: "/usr/bin" },
      now: () => T0,
      random: () => ((seq += 7) % 36) / 36,
      spawn,
      processStart: (p) => starts.get(p),
      binPath: "/opt/qj/dist/bin.js",
      cwd: home,
      ...extra,
    });
  return { home, calls, starts, start };
};

describe("console jobs: starting work (REQ-WEB-12, ADR-0020)", () => {
  it("REQ-WEB-13/AC2+AC5+AC6: project jobs take no ticket: doctor, its recommendation and online check, and setup", () => {
    expect(jobArgs("doctor", {})).toEqual([]);
    expect(jobArgs("doctor", { variant: "recommend" })).toEqual(["--recommend"]);
    expect(jobArgs("doctor", { variant: "online" })).toEqual(["--online"]);
    expect(jobArgs("setup", { variant: "check" })).toEqual(["--check"]);
    expect(jobArgs("setup", { variant: "install", planHash: "c".repeat(64) })).toEqual([
      "--yes",
      `--plan-hash=${"c".repeat(64)}`,
    ]);
    expect(() => jobArgs("setup", { variant: "install" })).toThrow(/plan a finished check/);
    expect(() => jobArgs("setup", { variant: "install", planHash: "c".repeat(63) + " --fix" })).toThrow();
    expect(() => jobArgs("doctor", { variant: "--fix; rm" })).toThrow();
    expect(() => jobArgs("setup", {})).toThrow();
    // A ticket's command still needs its ticket.
    expect(() => jobArgs("fetch", {})).toThrow();
  });

  it("REQ-WEB-12/AC1: form values become --opt=value arguments checked like the CLI checks them", () => {
    expect(jobArgs("fetch", { ticket: "DEMO-1", ref: "shop=main" })).toEqual(["DEMO-1", "--ref=shop=main"]);
    expect(jobArgs("run", { ticket: "DEMO-1", run: "20261209-1500-abcd", env: "staging" })).toEqual([
      "DEMO-1",
      "--run=20261209-1500-abcd",
      "--env=staging",
    ]);
    expect(jobArgs("fetch", { ticket: "DEMO-1", pr: "https://github.com/acme/shop/pull/12" })).toEqual([
      "DEMO-1",
      "--pr=https://github.com/acme/shop/pull/12",
    ]);
    // A value can never be read as another option, reach a shell or carry credentials.
    for (const bad of [
      { ticket: "--project=other" },
      { ticket: "DEMO-1", env: "--yes" },
      { ticket: "DEMO-1", env: "staging; rm -rf /" },
      { ticket: "DEMO-1", run: "../../x" },
      { ticket: "DEMO-1", pr: "file:///etc/passwd" },
      { ticket: "DEMO-1", pr: "https://user:pass@github.com/acme/shop/pull/1" },
      { ticket: "DEMO-1", pr: " https://github.com/acme/shop/pull/1" },
      { ticket: "DEMO-1", pr: `https://github.com/${"a".repeat(2000)}` },
      { ticket: "DEMO-1", ref: "shop=--upload-pack=x" },
      { ticket: "DEMO-1", ref: "shop=../../x" },
      { ticket: "DEMO-1", ref: "shop=main.lock" },
    ])
      expect(() => jobArgs("fetch", bad), JSON.stringify(bad).slice(0, 80)).toThrow();
  });

  it("REQ-WEB-12/AC1+AC2: a job is the CLI with an argument array, its own folder and log, and a record without the environment", async () => {
    const l = await lab();
    const started = await l.start("shop", "run", { ticket: "DEMO-1", env: "staging" });
    if (!started.ok) throw new Error(started.reason);
    expect(l.calls[0]?.cmd).toBe(process.execPath);
    expect(l.calls[0]?.args).toEqual([
      "/opt/qj/dist/bin.js",
      "--project",
      "shop",
      "run",
      "DEMO-1",
      "--env=staging",
    ]);
    const paths = jobPaths(l.home, "shop", started.job.id);
    expect(l.calls[0]?.env["QAJITSU_JOB_DIR"]).toBe(paths.dir);
    const record = JobRecordSchema.parse(JSON.parse(await readFile(paths.record, "utf8")));
    expect(record).toMatchObject({
      command: "run",
      ticket: "DEMO-1",
      startedBy: { via: "console", user: "bogi" },
    });
    expect(JSON.stringify(record)).not.toContain("/usr/bin");
    expect((await stat(paths.dir)).mode & 0o777).toBe(0o700);
    expect((await stat(paths.output)).mode & 0o777).toBe(0o600);
    expect((await stat(paths.record)).mode & 0o777).toBe(0o600);
  });

  it("REQ-WEB-12/AC3: the same work twice is refused, naming the job that does it; other projects run in parallel", async () => {
    const l = await lab();
    const first = await l.start("shop", "run", { ticket: "DEMO-1" });
    expect(first.ok).toBe(true);
    const again = await l.start("shop", "run", { ticket: "DEMO-1" });
    expect(again).toMatchObject({ ok: false });
    if (!again.ok && first.ok) expect(again.reason).toContain(first.job.id);
    expect((await l.start("bank", "fetch", { ticket: "BANK-1" })).ok).toBe(true);
    expect(l.calls).toHaveLength(2);
  });

  it("REQ-WEB-12/AC3: starts at the same moment are checked one after the other, so the refusals hold", async () => {
    const l = await lab();
    const results = await Promise.all([0, 1, 2].map(() => l.start("shop", "fetch", { ticket: "DEMO-1" })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(l.calls).toHaveLength(1);
  });

  it("REQ-WEB-12/AC3: a run whose lock a live process holds is refused before anything starts", async () => {
    const l = await lab();
    const runDir = join(l.home, "runs", "DEMO-1", "20261209-1500-abcd");
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "run.lock"), String(process.pid));
    const refused = await l.start(
      "shop",
      "resume",
      { ticket: "DEMO-1", run: "20261209-1500-abcd" },
      { runDir },
    );
    expect(refused).toMatchObject({ ok: false });
    if (!refused.ok) expect(refused.reason).toContain(String(process.pid));
    expect(l.calls).toHaveLength(0);
  });

  it("REQ-WEB-12/AC3: at most two jobs drive a browser or device, and the machine's total has a limit; over it is refused, never queued", async () => {
    const l = await lab();
    expect((await l.start("shop", "run", { ticket: "DEMO-1" })).ok).toBe(true);
    expect((await l.start("bank", "run", { ticket: "BANK-1" })).ok).toBe(true);
    const third = await l.start("app", "explore", { ticket: "APP-1", goal: "checkout" });
    expect(third).toMatchObject({ ok: false });
    if (!third.ok) expect(third.reason).toMatch(/2 jobs .*browser or device/);
    expect((await l.start("app", "fetch", { ticket: "APP-1" }, { maxJobs: 3 })).ok).toBe(true);
    expect(await l.start("app", "plan", { ticket: "APP-1" }, { maxJobs: 3 })).toMatchObject({ ok: false });
  });

  it("REQ-WEB-12/AC3: a job whose record could not be read back is never started", async () => {
    const l = await lab();
    expect(await l.start("shop", "fetch", { ticket: "DEMO-1" }, { user: "" })).toMatchObject({ ok: false });
    expect(await l.start("shop", "fetch", { ticket: "DEMO-1" }, { user: "u".repeat(201) })).toMatchObject({
      ok: false,
    });
    expect(l.calls).toHaveLength(0);
  });

  it("REQ-WEB-12/AC1: a jobs folder that others can write is refused before anything is made in it", async () => {
    const l = await lab();
    await mkdir(join(l.home, "projects", "shop", "jobs"), { recursive: true });
    await chmod(join(l.home, "projects", "shop", "jobs"), 0o777);
    const refused = await l.start("shop", "fetch", { ticket: "DEMO-1" });
    expect(refused).toMatchObject({ ok: false });
    expect(l.calls).toHaveLength(0);
  });

  it("REQ-WEB-12/AC4: after a console restart jobs are read back: live ones running, dead ones interrupted, unknown ones not responding", async () => {
    const l = await lab();
    const a = await l.start("shop", "run", { ticket: "DEMO-1" });
    const b = await l.start("bank", "fetch", { ticket: "BANK-1" });
    const c = await l.start("app", "fetch", { ticket: "APP-1" });
    if (!a.ok || !b.ok || !c.ok) throw new Error("not started");
    l.starts.delete(b.job.pid);
    const later = () => new Date(T0.getTime() + 10_000);
    const jobs = await listJobs(l.home, later, (p) => (p === c.job.pid ? "unknown" : l.starts.get(p)));
    expect(jobs.map((j) => [j.project, j.liveness])).toEqual([
      ["app", "not-responding"],
      ["bank", "interrupted"],
      ["shop", "running"],
    ]);
  });

  it("REQ-WEB-12/AC7: when a job has ended its log is scanned once more for credentials; a linked log is not touched", async () => {
    const l = await lab();
    const started = await l.start("shop", "fetch", { ticket: "DEMO-1" });
    if (!started.ok) throw new Error(started.reason);
    const paths = jobPaths(l.home, "shop", started.job.id);
    await writeFile(
      paths.output,
      'connecting with AKIAABCDEFGHIJKLMNOP\n{"password":"Summer2026!"}\nfetched\n',
    );
    expect(await scanEndedJobLog(paths)).toBe("redacted");
    const log = await readFile(paths.output, "utf8");
    expect(log).not.toContain("AKIAABCDEFGHIJKLMNOP");
    expect(log).not.toContain("Summer2026!");
    expect(log).toContain("fetched");
    expect((await stat(paths.output)).mode & 0o777).toBe(0o600);
    expect(await scanEndedJobLog(paths)).toBe("clean");
    const secrets = join(l.home, "credentials.txt");
    await writeFile(secrets, "password=keep-me-out-of-the-log\n");
    await rm(paths.output);
    await symlink(secrets, paths.output);
    expect(await scanEndedJobLog(paths)).toBe("unscanned");
    expect(await readFile(secrets, "utf8")).toContain("keep-me-out-of-the-log");
  });
});

describe("console jobs: workflows of a ticket and run (REQ-WEB-15)", () => {
  const RUN = "20261209-1500-abcd";
  const DIR = `/home/qa/runs/DEMO-1/${RUN}`;

  it("REQ-WEB-15/AC4: verify-report and reproduce read the run folder the console named, never one from the form", () => {
    expect(jobArgs("verify-report", { ticket: "DEMO-1", run: RUN, runDir: DIR })).toEqual([DIR]);
    expect(jobArgs("reproduce", { ticket: "DEMO-1", run: RUN, runDir: DIR, env: "staging" })).toEqual([
      DIR,
      "--env=staging",
    ]);
    // Without a run the console resolved, nothing starts.
    expect(() => jobArgs("verify-report", { ticket: "DEMO-1", run: RUN })).toThrow(/Choose the run/);
    expect(() => jobArgs("reproduce", { ticket: "DEMO-1", runDir: DIR })).toThrow(/Choose the run/);
    expect(() => jobArgs("reproduce", { ticket: "DEMO-1", run: RUN, runDir: DIR, env: "--build" })).toThrow();
  });

  it("REQ-WEB-15/AC4: a run folder in the browser's form is replaced by the one the console resolved", async () => {
    const l = await lab();
    const started = await l.start("demo", "verify-report", { ticket: "DEMO-1", run: RUN, runDir: "/etc" });
    expect(started.ok).toBe(false);
    const ok = await l.start("demo", "verify-report", { ticket: "DEMO-1", run: RUN }, { runDir: DIR });
    expect(ok.ok).toBe(true);
    expect(l.calls.at(-1)?.args.slice(-2)).toEqual(["verify-report", DIR]);
  });

  it("REQ-WEB-15/AC2: a note is one line after --, so it is never read as an option", () => {
    expect(jobArgs("note", { ticket: "DEMO-1", note: "--yes waiting for 2.4.1" })).toEqual([
      "DEMO-1",
      "--",
      "--yes waiting for 2.4.1",
    ]);
    for (const note of ["", "two\nlines", "bidi ‮ text", "x".repeat(2001)])
      expect(() => jobArgs("note", { ticket: "DEMO-1", note }), JSON.stringify(note).slice(0, 30)).toThrow();
  });

  it("REQ-WEB-15/AC2: feedback names a FAILED case and what it was, or an escaped defect, as the CLI takes them", () => {
    expect(
      jobArgs("feedback", {
        ticket: "DEMO-1",
        run: RUN,
        variant: "case",
        caseId: "TC-02",
        kind: "test-bug",
        note: "stale selector",
      }),
    ).toEqual(["DEMO-1", `--run=${RUN}`, "--case=TC-02", "--is=test-bug", "--note=stale selector"]);
    expect(jobArgs("feedback", { ticket: "DEMO-1", variant: "escaped", escaped: "SHOP-512" })).toEqual([
      "DEMO-1",
      "--escaped=SHOP-512",
    ]);
    for (const bad of [
      { variant: "case", caseId: "TC-02", kind: "flaky" },
      { variant: "case", caseId: "--x", kind: "data" },
      { variant: "escaped", escaped: "--run=x" },
      { variant: "case", caseId: "TC-02", kind: "data", note: "a\nb" },
    ])
      expect(() => jobArgs("feedback", { ticket: "DEMO-1", ...bad }), JSON.stringify(bad)).toThrow();
  });

  it("REQ-WEB-06/AC3: a local environment starts as qj env up held by its job, never detached and with no other option", () => {
    expect(jobArgs("env", { ticket: "DEMO-1", variant: "up" })).toEqual(["up", "DEMO-1"]);
    expect(jobArgs("env", { ticket: "DEMO-1", variant: "up", run: RUN })).toEqual([
      "up",
      "DEMO-1",
      `--run=${RUN}`,
    ]);
    for (const form of [
      { ticket: "DEMO-1" },
      { ticket: "DEMO-1", variant: "down" },
      { ticket: "DEMO-1", variant: "up", env: "prod" },
      { ticket: "DEMO-1", variant: "up", run: "../x" },
      { ticket: "DEMO-1", variant: "up", goal: "--detach" },
    ])
      expect(() => jobArgs("env", form)).toThrow();
  });

  it("REQ-WEB-14/AC3: an observation is reported as a bug through qj explore bug, never with --yes or a goal", () => {
    expect(
      jobArgs("explore", { ticket: "DEMO-1", variant: "bug", run: RUN, session: "S01", observation: "O2" }),
    ).toEqual(["bug", "DEMO-1", "--session=S01", "--observation=O2", `--run=${RUN}`]);
    expect(() =>
      jobArgs("explore", {
        ticket: "DEMO-1",
        variant: "bug",
        run: RUN,
        session: "S01",
        observation: "O2",
        goal: "x",
      }),
    ).toThrow();
    expect(() =>
      jobArgs("explore", {
        ticket: "DEMO-1",
        variant: "bug",
        run: RUN,
        session: "S01",
        observation: "O2 --yes",
      }),
    ).toThrow();
    expect(() => jobArgs("explore", { ticket: "DEMO-1", variant: "yes" })).toThrow();
  });

  it("REQ-WEB-15/AC2: promote keeps the CLI's confirmation: never --yes, a dry run only when asked", () => {
    expect(jobArgs("promote", { ticket: "DEMO-1", run: RUN, cases: "TC-01,TC-03" })).toEqual([
      "DEMO-1",
      `--run=${RUN}`,
      "--cases=TC-01,TC-03",
    ]);
    expect(jobArgs("promote", { ticket: "DEMO-1", variant: "dry-run" })).toEqual(["DEMO-1", "--dry-run"]);
    expect(() => jobArgs("promote", { ticket: "DEMO-1", variant: "yes" })).toThrow();
    expect(() => jobArgs("promote", { ticket: "DEMO-1", cases: "TC-01;rm" })).toThrow();
  });
});

describe("console jobs: project workflows (REQ-WEB-15/AC1)", () => {
  it("REQ-WEB-15/AC1: regression, release, map and export become the CLI's arguments, publishing only after its preview", () => {
    expect(
      jobArgs("regression", { env: "staging", packs: "DEMO-1,DEMO-4", ref: "main", publishTo: "DEMO-9" }),
    ).toEqual(["--env=staging", "--packs=DEMO-1,DEMO-4", "--ref=main", "--publish=DEMO-9"]);
    expect(jobArgs("release", { name: "Sprint 12", variant: "sprint" })).toEqual([
      "--sprint",
      "--",
      "Sprint 12",
    ]);
    expect(jobArgs("release", { name: "--yes" })).toEqual(["--", "--yes"]);
    expect(jobArgs("map", {})).toEqual([]);
    expect(jobArgs("export", { ticket: "DEMO-1", run: "20261209-1500-abcd" })).toEqual([
      "DEMO-1",
      "--run=20261209-1500-abcd",
    ]);
    for (const [command, form] of [
      ["regression", { packs: "DEMO-1;x" }],
      ["regression", { ref: "--upload-pack=x" }],
      ["regression", { publishTo: "--yes" }],
      ["release", { name: "" }],
      ["release", { name: "2.4.0", variant: "yes" }],
      ["release", { name: "a\nb" }],
    ] as const)
      expect(() => jobArgs(command, form), `${command} ${JSON.stringify(form)}`).toThrow();
  });

  it("REQ-WEB-15/AC1: the knowledge base adds, removes and searches with the text after --, never --yes", () => {
    expect(
      jobArgs("knowledge", { variant: "search", query: "refund rules", tag: "payments", limit: "3" }),
    ).toEqual(["search", "--tag=payments", "--limit=3", "--", "refund rules"]);
    expect(
      jobArgs("knowledge", { variant: "add", query: "docs/payments", projectDir: "/work/shop" }),
    ).toEqual(["add", "--", "/work/shop/docs/payments"]);
    // From the console only the project's own files: never the home folder or another absolute path.
    for (const query of ["/home/qa", "~/.aws", "../secrets", "docs/../../x", ".", "a//b"])
      expect(
        () => jobArgs("knowledge", { variant: "add", query, projectDir: "/work/shop" }),
        query,
      ).toThrow();
    expect(() => jobArgs("knowledge", { variant: "add", query: "docs" })).toThrow();
    expect(jobArgs("knowledge", { variant: "qa-knowledge" })).toEqual(["add", "--qa-knowledge"]);
    expect(jobArgs("knowledge", { variant: "remove", query: "--all" })).toEqual(["remove", "--", "--all"]);
    for (const form of [
      { variant: "reset", query: "x" },
      { variant: "search", query: "" },
      { variant: "search", query: "x", limit: "0" },
      { variant: "add", query: "x", tag: "--yes" },
      { variant: "add", query: "two\nlines" },
    ])
      expect(() => jobArgs("knowledge", form), JSON.stringify(form)).toThrow();
  });
});

describe("console jobs: visual baselines (REQ-WEB-15/AC3)", () => {
  it("REQ-WEB-15/AC3: one image per job, from a named run, confirmed in the CLI (never --yes)", () => {
    const key = "TC-01/S1-checkout.chromium-desktop";
    expect(
      jobArgs("baseline", { ticket: "DEMO-4", run: "20261003-1046-aaaa", baselineKey: key, variant: "new" }),
    ).toEqual(["accept", "DEMO-4", "--run=20261003-1046-aaaa", `--key=${key}`]);
    expect(
      jobArgs("baseline", {
        ticket: "DEMO-4",
        run: "20261003-1046-aaaa",
        baselineKey: key,
        variant: "changed",
      }).at(-1),
    ).toBe("--include-failed");
    for (const form of [
      { run: "20261003-1046-aaaa", baselineKey: key },
      { run: "", baselineKey: key, variant: "new" },
      { run: "20261003-1046-aaaa", baselineKey: "../../qa.project", variant: "new" },
      { run: "20261003-1046-aaaa", baselineKey: "TC-01/*", variant: "new" },
    ])
      expect(() => jobArgs("baseline", { ticket: "DEMO-4", ...form }), JSON.stringify(form)).toThrow();
  });
});
