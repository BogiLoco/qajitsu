import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { livePage } from "./pages-live.js";
import { startConsole } from "./server.js";
import { readRunVerdict } from "./verdict-view.js";
import { liveFrames, liveScreenshots } from "../commands/progress.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const SECRET = "sk-ant-abcdefghijklmnopqrstuvwxyz0123";

/** DEMO-1 run to the end (a case title carries a credential-shaped text), and a signed-in console over its home. */
const setup = async () => {
  const p = await createDemoPipeline({
    transformPlan: (d) =>
      d.replace(
        '"title": "Cart total is rounded once"',
        // Credentials as they sit in text: after a key, quoted (JSON-escaped in the draft), and a cookie header.
        `"title": "Cart total is rounded once token=${SECRET} password=\\"hunter2-secret\\" Cookie: session=topsecretcookie"`,
      ),
  });
  cleanups.push(p.cleanup);
  await p.executed();
  const runId = p.runDir.split("/").at(-1) ?? "";
  const server = await startConsole({
    env: {},
    userHome: p.home,
    token: "fictional-live-token-0123456789abcdef",
  });
  cleanups.push(server.close);
  const start = new URL(server.url);
  const prefix = start.pathname.replace(/\/signin$/, "");
  const signin = await fetch(server.url, { redirect: "manual" });
  const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const get = (path: string) =>
    fetch(`${start.origin}${prefix}${path}`, { headers: { cookie }, redirect: "manual" });
  return { p, runId, get, prefix, base: `/p/demo/t/DEMO-1/r/${runId}` };
};

describe("the console's live view of a run (REQ-WEB-05)", () => {
  it("REQ-WEB-05/AC1+AC4: a finished run shows the computed statuses, masked, with the details panel closed; one script from the console", async () => {
    const s = await setup();
    const res = await s.get(`${s.base}/live`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    const html = await res.text();
    expect(html).toMatch(/<details><summary>Details<\/summary>/);
    expect(html).not.toMatch(/<details open/);
    expect(html).not.toContain(SECRET);
    expect(html).not.toContain("hunter2-secret");
    expect(html).not.toContain("topsecretcookie");
    // The table stays whole: the masked title does not swallow the markup after it.
    expect(html).toMatch(/Cart total is rounded once[^<]*<\/td><td data-col="state">/);
    // The statuses are the verdict's, computed now from the run's files; nothing preliminary once it finished.
    const v = await readRunVerdict({}, s.p.home, "demo", "DEMO-1", s.runId);
    if ("problem" in v) throw new Error(v.problem);
    for (const c of v.cases)
      expect(html).toMatch(new RegExp(`data-case="${c.caseId}"[\\s\\S]*?data-col="outcome">${c.status}<`));
    expect(html).not.toContain("preliminary:");
    expect(html).not.toContain('<script src="/');
  }, 300_000);

  it("REQ-WEB-05/AC4: the stream sends the same progress, masked, and ends with a finished run", async () => {
    const s = await setup();
    const res = await s.get(`${s.base}/live/events`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain("event: progress");
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain("hunter2-secret");
    expect(body).not.toContain("topsecretcookie");
    // Still valid JSON: masking never breaks the event.
    const data = JSON.parse(/data: (.*)\n/.exec(body)?.[1] ?? "{}") as { state?: string };
    expect(data.state).toBe("finished");
    const js = await s.get("/assets/live.js");
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(await js.text()).toContain("textContent");
  }, 300_000);

  it("REQ-WEB-05/AC5: watching changes nothing in the run; a screen that is a link is never served", async () => {
    const s = await setup();
    const before = [
      await readFile(join(s.p.runDir, "run.json"), "utf8"),
      await readFile(join(s.p.runDir, "journal", "events.jsonl"), "utf8"),
    ];
    await (await s.get(`${s.base}/live`)).text();
    await (await s.get(`${s.base}/live/events`)).text();
    expect([
      await readFile(join(s.p.runDir, "run.json"), "utf8"),
      await readFile(join(s.p.runDir, "journal", "events.jsonl"), "utf8"),
    ]).toEqual(before);
    expect((await s.get(`${s.base}/live/TC-01.png`)).status).toBe(404);
    await writeFile(join(s.p.home, "elsewhere.png"), "not a screen");
    await mkdir(join(s.p.runDir, "live"), { recursive: true });
    await symlink(join(s.p.home, "elsewhere.png"), join(s.p.runDir, "live", "TC-01.png"));
    expect((await s.get(`${s.base}/live/TC-01.png`)).status).toBe(404);
  }, 300_000);

  it("REQ-WEB-05/AC4 + REQ-OBS-09/AC2: a case's latest screen is served; no other file of the run is", async () => {
    const s = await setup();
    const live = liveScreenshots(join(s.p.runDir, "live"));
    live("TC-01", "S1", new Uint8Array([137, 80, 78, 71]));
    live("../run", "S1", new Uint8Array([1]));
    await new Promise((r) => setTimeout(r, 100));
    await writeFile(join(s.p.runDir, "live", "secret.txt"), "x");
    const png = await s.get(`${s.base}/live/TC-01.png`);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await png.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
    for (const path of ["live/secret.txt", "live/..%2Frun.json", "live/TC-02.png", "live/run.json"])
      expect((await s.get(`${s.base}/${path}`)).status).toBe(404);
  }, 300_000);

  it("REQ-WEB-05/AC6: a live frame is served; a frame of another case or a bad name is not", async () => {
    const s = await setup();
    const frames = liveFrames(join(s.p.runDir, "live"));
    frames("TC-01", new Uint8Array([137, 80, 78, 71, 2]));
    frames("../x", new Uint8Array([9]));
    await new Promise((r) => setTimeout(r, 100));
    const frame = await s.get(`${s.base}/live/TC-01.frame.png`);
    expect(new Uint8Array(await frame.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71, 2]));
    expect((await s.get(`${s.base}/live/TC-02.frame.png`)).status).toBe(404);
    expect((await s.get(`${s.base}/live/TC-01.frame.png.png`)).status).toBe(404);
  }, 300_000);

  it("REQ-WEB-05/AC6: a web case shows its live frame labelled live, or its latest screenshot labelled as such", () => {
    const progress = (live: boolean, screenshot: boolean) => ({
      ticket: "DEMO-2",
      runId: "20261210-1000-abcd",
      state: "running" as const,
      elapsedMs: 1000,
      quietMs: 0,
      cases: [{ id: "TC-01", title: "web case", type: "web", state: "running" as const, screenshot, live }],
    });
    const framed = livePage("demo", "DEMO-2", "20261210-1000-abcd", progress(true, true));
    expect(framed).toContain('src="/p/demo/t/DEMO-2/r/20261210-1000-abcd/live/TC-01.frame.png"');
    expect(framed).toMatch(/data-col="screen">live</);
    const shot = livePage("demo", "DEMO-2", "20261210-1000-abcd", progress(false, true));
    expect(shot).toContain('src="/p/demo/t/DEMO-2/r/20261210-1000-abcd/live/TC-01.png"');
    expect(shot).toMatch(/data-col="screen">latest screenshot</);
    expect(livePage("demo", "DEMO-2", "20261210-1000-abcd", progress(false, false))).toContain(" hidden>");
  });

  it("REQ-WEB-05/AC6: closing the frame writer waits for writes and deletes every frame; later frames are refused", async () => {
    const s = await setup();
    const dir = join(s.p.runDir, "live");
    const frames = liveFrames(dir);
    frames("TC-01", new Uint8Array([1]));
    frames("TC-02", new Uint8Array([2]));
    await frames.close();
    frames("TC-01", new Uint8Array([3]));
    await new Promise((r) => setTimeout(r, 50));
    const left = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.includes("frame"));
    expect(left).toEqual([]);
  }, 300_000);
});
