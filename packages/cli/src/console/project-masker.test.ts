import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const PASSWORD = "fictional-demo-password";

describe("the console masks the project's own secret values (REQ-WEB-05/AC4, INV-8)", () => {
  it("REQ-WEB-05/AC4: a test account's password is masked in the live view even where no credential pattern shows it", async () => {
    // The plan names the password in plain words: no `password=` for the pattern masker to see.
    const p = await createDemoPipeline({
      transformPlan: (d) =>
        d.replace(
          '"title": "Cart total is rounded once"',
          `"title": "Cart total is rounded once ${PASSWORD}"`,
        ),
    });
    cleanups.push(p.cleanup);
    await p.executed();
    const runId = p.runDir.split("/").at(-1) ?? "";
    const server = await startConsole({
      env: { DEMO_USER_PASSWORD: PASSWORD },
      userHome: p.home,
      token: "fictional-masker-token-0123456789abcdef",
    });
    cleanups.push(server.close);
    const start = new URL(server.url);
    const prefix = start.pathname.replace(/\/signin$/, "");
    const signin = await fetch(server.url, { redirect: "manual" });
    const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const get = (path: string) => fetch(`${start.origin}${prefix}${path}`, { headers: { cookie } });
    const base = `/p/demo/t/DEMO-1/r/${runId}`;
    const page = await (await get(`${base}/live`)).text();
    expect(page).toContain("Cart total is rounded once");
    expect(page).not.toContain(PASSWORD);
    const events = await (await get(`${base}/live/events`)).text();
    expect(events).not.toContain(PASSWORD);
  }, 300_000);
});
