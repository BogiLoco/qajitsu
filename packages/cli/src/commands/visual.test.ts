import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import type { JobSpawn } from "../console/jobs.js";
import { startConsole } from "../console/server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const KEY = "TC-01/S1-checkout.chromium-desktop";

/** DEMO-4 with a visual expectation on the checkout page (TC-01 S1), against a real Chromium. */
const pipeline = async (baseline?: Uint8Array) => {
  const p = await createDemoPipeline({
    ticket: "DEMO-4",
    transformPlan: (draft) => {
      const plan = JSON.parse(draft) as { cases: { steps: { expect: Record<string, unknown> }[] }[] };
      const s1 = plan.cases[0]?.steps[0];
      if (s1) s1.expect = { ...s1.expect, visual: { name: "checkout" } };
      return JSON.stringify(plan);
    },
    transformSpec: (id, code) =>
      id === "TC-01"
        ? code.replace(
            'await ui.goto("/app/checkout");',
            'await ui.goto("/app/checkout");\n    verify("S1", "visual", undefined, plan.expect("TC-01.S1.visual"));',
          )
        : code,
  });
  cleanups.push(p.cleanup);
  if (baseline) {
    const file = join(p.project, ".qa", "baselines", `${KEY}.png`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, baseline);
  }
  const results = async () =>
    (
      JSON.parse(await readFile(join(p.runDir, "run.json"), "utf8")) as {
        data: { results: Record<string, string> };
      }
    ).data.results;
  return { ...p, results };
};

describe("visual regression (REQ-EXEC-12)", () => {
  it("REQ-EXEC-12/AC3+AC4: no baseline: NEEDS_REVIEW with the screenshot proposed; a person accepts it into .qa/baselines/", async () => {
    const p = await pipeline();
    await p.executed();
    expect((await p.results())["TC-01"]).toBe("NEEDS_REVIEW");
    expect(await readFile(join(p.runDir, "results", "TC-01.json"), "utf8")).toContain(
      "(no baseline yet: this screenshot is proposed)",
    );
    expect((await p.run(["baseline", "accept", "DEMO-4"])).err).toContain(
      "Not interactive: nothing accepted",
    );
    await expect(readdir(join(p.project, ".qa", "baselines"))).rejects.toThrow();
    const accepted = await p.run(["baseline", "accept", "DEMO-4", "--yes"]);
    expect(accepted.out).toContain(`${KEY}.png  (TC-01, no baseline)`);
    expect(accepted.out).toContain("Accepted 1 baseline(s). Commit .qa/baselines/");
    const png = PNG.sync.read(await readFile(join(p.project, ".qa", "baselines", `${KEY}.png`)));
    expect(png.width).toBe(1280);
  }, 240_000);

  it("REQ-EXEC-12/AC1+AC2: the same page matches its baseline (PASSED); a different baseline fails with baseline, screenshot and diff", async () => {
    const first = await pipeline();
    await first.executed();
    await first.run(["baseline", "accept", "DEMO-4", "--yes"]);
    const approved = await readFile(join(first.project, ".qa", "baselines", `${KEY}.png`));

    const same = await pipeline(approved);
    await same.executed();
    expect((await same.results())["TC-01"]).toBe("PASSED");

    // A changed design: the baseline's top half is painted over.
    const img = PNG.sync.read(approved);
    for (let i = 0; i < img.data.length / 2; i += 4) img.data[i] = 255 - (img.data[i] ?? 0);
    const changed = await pipeline(new Uint8Array(PNG.sync.write(img)));
    const r = await changed.executed();
    expect(r.exitCode).toBe(1);
    expect((await changed.results())["TC-01"]).toBe("FAILED");
    const manifest = await readFile(join(changed.runDir, "evidence", "manifest.json"), "utf8");
    for (const name of ["S1-visual-actual.png", "S1-visual-baseline.png", "S1-visual-diff.png"])
      expect(manifest).toContain(name);
    // Changed screenshots become baselines only on request.
    expect((await changed.run(["baseline", "accept", "DEMO-4", "--yes"])).out).toContain(
      "add --include-failed",
    );
    expect((await changed.run(["baseline", "accept", "DEMO-4", "--yes", "--include-failed"])).out).toContain(
      "(TC-01, differs from the baseline)",
    );
  }, 300_000);

  it("REQ-EXEC-12/AC4: a screenshot changed after the run is never accepted as a baseline", async () => {
    const p = await pipeline();
    await p.executed();
    const manifest = await readFile(join(p.runDir, "evidence", "manifest.json"), "utf8");
    const path = /"path": "(TC-01\/attempt-1\/S1-visual-actual\.png)"/.exec(manifest)?.[1] ?? "";
    await writeFile(join(p.runDir, "evidence", path), "not the screenshot");
    const r = await p.run(["baseline", "accept", "DEMO-4", "--yes"]);
    expect(r.exitCode).toBe(3);
    expect(r.err).toContain("[BASELINE_EVIDENCE_CHANGED]");
    await expect(readdir(join(p.project, ".qa", "baselines"))).rejects.toThrow();
  }, 240_000);

  it("REQ-WEB-15/AC3: the console shows a changed screenshot next to its baseline and accepts it only image by image", async () => {
    const first = await pipeline();
    await first.executed();
    await first.run(["baseline", "accept", "DEMO-4", "--yes"]);
    const approved = await readFile(join(first.project, ".qa", "baselines", `${KEY}.png`));
    const img = PNG.sync.read(approved);
    for (let i = 0; i < img.data.length / 2; i += 4) img.data[i] = 255 - (img.data[i] ?? 0);
    const old = new Uint8Array(PNG.sync.write(img));
    const p = await pipeline(old);
    await p.executed();
    const runId = p.runDir.split("/").at(-1) ?? "";

    const spawned: (readonly string[])[] = [];
    const spawn: JobSpawn = (_cmd, args) => {
      spawned.push(args);
      return { pid: 9100 + spawned.length };
    };
    const server = await startConsole({
      env: {},
      userHome: p.home,
      token: "fictional-console-token-0123456789abcd",
      jobs: { user: "qa-lead", spawn, processStart: () => Date.now() - 1000, binPath: "/opt/qj/bin.js" },
    });
    cleanups.push(server.close);
    const start = new URL(server.url);
    const prefix = start.pathname.replace(/\/signin$/, "");
    const cookie =
      ((await fetch(server.url, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const get = (path: string) =>
      fetch(`${start.origin}${prefix}${path}`, { headers: { cookie }, redirect: "manual" });
    const base = `/p/demo/t/DEMO-4/r/${runId}`;

    const page = await (await get(`${base}/baselines`)).text();
    expect(page).toContain(KEY);
    expect(page).toContain("differs from the baseline");
    expect(page).toMatch(/files\/evidence\/TC-01\/attempt-\d+\/S1-visual-actual\.png/);
    expect(page).toMatch(/files\/evidence\/TC-01\/attempt-\d+\/S1-visual-diff\.png/);
    expect(page).toContain("baselines/image/TC-01/S1-checkout.chromium-desktop");
    const shot = /\/p\/demo[^"]*\/files\/evidence\/[^"]*S1-visual-actual\.png/.exec(page)?.[0] ?? "";
    expect((await get(shot.replace(/^.*?(\/p\/demo)/, "$1"))).status).toBe(200);
    // One Accept button per image, never one for all.
    expect(page.match(/name="command" value="baseline"/g)).toHaveLength(1);

    const current = await get(`${base}/baselines/image/TC-01/S1-checkout.chromium-desktop`);
    expect(current.status).toBe(200);
    expect(current.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await current.arrayBuffer()).equals(Buffer.from(old))).toBe(true);
    for (const bad of ["TC-01/..%2F..%2Fqa.project.yaml", "TC-01/S1-nothing.chromium-desktop", "x/y"])
      expect((await get(`${base}/baselines/image/${bad}`)).status, bad).toBe(404);

    const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
    const accept = await fetch(`${start.origin}${prefix}/p/demo/t/DEMO-4/jobs`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: start.origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        csrf,
        command: "baseline",
        run: runId,
        baselineKey: KEY,
        variant: "changed",
      }).toString(),
    });
    expect(accept.status).toBe(303);
    expect(spawned.at(-1)?.slice(3)).toEqual([
      "baseline",
      "accept",
      "DEMO-4",
      `--run=${runId}`,
      `--key=${KEY}`,
      "--include-failed",
    ]);

    // The CLI accepts exactly the named image.
    const other = await p.run([
      "baseline",
      "accept",
      "DEMO-4",
      "--key",
      "TC-01/S1-other.chromium-desktop",
      "--include-failed",
      "--yes",
    ]);
    expect(other.out).toContain("No screenshot to accept");
    const one = await p.run(["baseline", "accept", "DEMO-4", "--key", KEY, "--include-failed", "--yes"]);
    expect(one.out).toContain("Accepted 1 baseline(s)");
    expect((await p.run(["baseline", "accept", "DEMO-4", "--key", "../x", "--yes"])).err).toContain(
      "[BASELINE_KEY_INVALID]",
    );
  }, 400_000);
});
