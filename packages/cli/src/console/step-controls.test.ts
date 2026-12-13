import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** DEMO-1 approved but not run yet, and a signed-in console over its home. */
const setup = async (readOnly = false, onAttempt?: () => Promise<void>) => {
  // The attempt waits for onAttempt (a person pressing a button while the run runs), then runs.
  const p = await createDemoPipeline(
    onAttempt
      ? {
          wrapExecutor: (execute) => async (request) => {
            await onAttempt();
            return execute(request);
          },
        }
      : {},
  );
  cleanups.push(p.cleanup);
  await p.run(["fetch", "DEMO-1"]);
  await p.run(["plan", "DEMO-1"], {
    script: [
      {
        text: JSON.stringify({
          summary: "s",
          change_type: ["api"],
          endpoints: [],
          screens: [],
          risks: [],
          confidence: "high",
          open_questions: [],
        }),
      },
      {
        text: await readFile(
          new URL("../../../../fixtures/plans/demo-1-draft.json", import.meta.url),
          "utf8",
        ),
      },
    ],
  });
  expect((await p.run(["approve", "DEMO-1"])).exitCode).toBe(0);
  const runId = p.runDir.split("/").at(-1) ?? "";
  // A console with buttons (actions); without them it only reads.
  const actions = {
    approve: () => Promise.resolve({ ok: false, output: "" }),
    revise: () => Promise.resolve({ ok: false, output: "" }),
    edit: () => Promise.resolve({ ok: false, output: "" }),
  };
  const server = await startConsole({
    env: {},
    userHome: p.home,
    token: "fictional-step-token-0123456789abcdef",
    ...(readOnly ? {} : { actions }),
  });
  cleanups.push(server.close);
  const start = new URL(server.url);
  const prefix = start.pathname.replace(/\/signin$/, "");
  const signin = await fetch(server.url, { redirect: "manual" });
  const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const base = `/p/demo/t/DEMO-1/r/${runId}`;
  const get = (path: string) => fetch(`${start.origin}${prefix}${path}`, { headers: { cookie } });
  const post = (path: string, form: Record<string, string>) =>
    fetch(`${start.origin}${prefix}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: start.origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  const control = async () =>
    JSON.parse(await readFile(join(p.runDir, "control", "step.json"), "utf8")) as {
      paused: boolean;
      next: number;
      paceMs: number;
    };
  return { p, base, get, post, control, prefix };
};

describe("step controls in the console (REQ-WEB-05/AC7)", () => {
  it("REQ-WEB-05/AC7: the live view of a run not finished has pause, next step and pace; each writes control/step.json", async () => {
    const s = await setup();
    const page = await (await s.get(`${s.base}/live`)).text();
    expect(page).toContain(`action="${s.prefix}${s.base}/step"`);
    expect(page).toContain(">Pause</button>");
    const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
    expect((await s.post(`${s.base}/step`, { csrf, action: "pause" })).status).toBe(303);
    expect(await s.control()).toMatchObject({ paused: true, next: 0, paceMs: 0, by: "console" });
    const paused = await (await s.get(`${s.base}/live`)).text();
    expect(paused).toContain(">Resume</button>");
    expect(paused).toContain(">Next step</button>");
    await s.post(`${s.base}/step`, { csrf, action: "next" });
    await s.post(`${s.base}/step`, { csrf, action: "next" });
    expect(await s.control()).toMatchObject({ paused: true, next: 2, paceMs: 0 });
    await s.post(`${s.base}/step`, { csrf, action: "pace", pace: "1000" });
    await s.post(`${s.base}/step`, { csrf, action: "resume" });
    expect(await s.control()).toMatchObject({ paused: false, next: 2, paceMs: 1000 });
  }, 240_000);

  it("REQ-WEB-05/AC7: only the console's form with its token sets controls, and only valid ones", async () => {
    const s = await setup();
    const csrf = /name="csrf" value="([^"]+)"/.exec(await (await s.get(`${s.base}/live`)).text())?.[1] ?? "";
    expect((await s.post(`${s.base}/step`, { csrf: "wrong", action: "pause" })).status).toBe(403);
    expect((await s.post(`${s.base}/step`, { csrf, action: "pace", pace: "999999" })).status).toBe(400);
    expect((await s.post(`${s.base}/step`, { csrf, action: "approve" })).status).toBe(400);
    expect((await s.post(`/p/demo/t/DEMO-1/r/not-a-run/step`, { csrf, action: "pause" })).status).toBe(404);
    await expect(readFile(join(s.p.runDir, "control", "step.json"))).rejects.toThrow();
  }, 240_000);

  it("REQ-WEB-05/AC7: a run of one case holds before its step while paused and goes on when resumed; the result is its own", async () => {
    let press: () => Promise<void> = () => Promise.resolve();
    const s = await setup(false, () => press());
    await copyFile(
      new URL("../../../../fixtures/specs/demo-1/TC-01.spec.ts", import.meta.url),
      join(s.p.runDir, "specs", "TC-01.spec.ts"),
    );
    const csrf = /name="csrf" value="([^"]+)"/.exec(await (await s.get(`${s.base}/live`)).text())?.[1] ?? "";
    let resume: ReturnType<typeof setTimeout> | undefined;
    // While the run runs: Pause before the case's first step, and Resume a moment later.
    press = async () => {
      press = () => Promise.resolve();
      await s.post(`${s.base}/step`, { csrf, action: "pause" });
      resume = setTimeout(() => {
        void s.post(`${s.base}/step`, { csrf, action: "resume" });
      }, 800);
    };
    const ran = await s.p.run(["run", "DEMO-1", "--cases", "TC-01"]);
    if (resume !== undefined) clearTimeout(resume);
    const journal = await readFile(join(s.p.runDir, "journal", "events.jsonl"), "utf8");
    expect(journal).toContain('"event":"step.paused"');
    expect(journal).toContain('"event":"step.resumed"');
    const record = JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
      data: { results?: Record<string, string> };
    };
    expect(record.data.results?.["TC-01"]).toBe("PASSED");
    // How long the case was held is recorded for the verdict's notes.
    expect((record.data as Record<string, unknown>)["stepHolds"]).toMatchObject({
      "TC-01": expect.any(Number) as number,
    });
    // TC-02 was not chosen (--cases): NOT_RUN, so the run is not fully verified (exit 2), whatever the pause did.
    expect(record.data.results?.["TC-02"]).toBe("NOT_RUN");
    expect(ran.exitCode).toBe(2);
  }, 240_000);

  it("REQ-WEB-05/AC7: a pause left from before the run holds nothing; the run starts unpaused", async () => {
    const s = await setup();
    await copyFile(
      new URL("../../../../fixtures/specs/demo-1/TC-01.spec.ts", import.meta.url),
      join(s.p.runDir, "specs", "TC-01.spec.ts"),
    );
    const csrf = /name="csrf" value="([^"]+)"/.exec(await (await s.get(`${s.base}/live`)).text())?.[1] ?? "";
    await s.post(`${s.base}/step`, { csrf, action: "pause" });
    // Nobody resumes: the run must not hold on a pause from before it started.
    await s.p.run(["run", "DEMO-1", "--cases", "TC-01"]);
    const record = JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
      data: { results?: Record<string, string> };
    };
    expect(record.data.results?.["TC-01"]).toBe("PASSED");
  }, 240_000);

  it("REQ-WEB-01/AC3 + REQ-WEB-05/AC7: a console without buttons shows no step controls and refuses them", async () => {
    const s = await setup(true);
    const page = await (await s.get(`${s.base}/live`)).text();
    expect(page).not.toContain("/step");
    const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "x";
    expect((await s.post(`${s.base}/step`, { csrf, action: "pause" })).status).not.toBe(303);
    await expect(readFile(join(s.p.runDir, "control", "step.json"))).rejects.toThrow();
  }, 240_000);

  it("REQ-WEB-05/AC7: a run of several cases holds before its next case, never inside one; resumed, both cases are their own", async () => {
    let press: () => Promise<void> = () => Promise.resolve();
    const s = await setup(false, () => press());
    for (const id of ["TC-01", "TC-02"])
      await copyFile(
        new URL(`../../../../fixtures/specs/demo-1/${id}.spec.ts`, import.meta.url),
        join(s.p.runDir, "specs", `${id}.spec.ts`),
      );
    const csrf = /name="csrf" value="([^"]+)"/.exec(await (await s.get(`${s.base}/live`)).text())?.[1] ?? "";
    let resume: ReturnType<typeof setTimeout> | undefined;
    // While TC-01 runs, a person presses Pause: the run holds before TC-02; Resume a moment later.
    press = async () => {
      press = () => Promise.resolve();
      await s.post(`${s.base}/step`, { csrf, action: "pause" });
      resume = setTimeout(() => {
        void s.post(`${s.base}/step`, { csrf, action: "resume" });
      }, 800);
    };
    const ran = await s.p.run(["run", "DEMO-1"]);
    if (resume !== undefined) clearTimeout(resume);
    const journal = await readFile(join(s.p.runDir, "journal", "events.jsonl"), "utf8");
    expect(journal).toMatch(/"event":"step.paused"[^\n]*"caseId":"TC-02"[^\n]*"stepId":"start"/);
    expect(journal).toContain('"event":"step.resumed"');
    const record = JSON.parse(await readFile(join(s.p.runDir, "run.json"), "utf8")) as {
      data: { results?: Record<string, string> };
    };
    expect(record.data.results).toEqual({ "TC-01": "PASSED", "TC-02": "PASSED" });
    expect(ran.exitCode).toBe(0);
  }, 240_000);
});
