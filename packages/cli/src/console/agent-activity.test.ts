import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { agentActivity } from "./agent-activity.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const PASSWORD = 'fictional<&pass"8812';

const event = (
  ts: string,
  role: string,
  name: string,
  details: Record<string, unknown>,
  stage = "author",
) => ({
  ts,
  run: "r",
  ticket: "DEMO-1",
  stage,
  actor: { kind: "agent" as const, name: role },
  event: name,
  details,
});

describe("agent activity (REQ-WEB-16)", () => {
  it("REQ-WEB-16/AC1+AC2: tool calls in order with role, tool, arguments, outcome and duration; denials carry their rule", () => {
    const calls = agentActivity([
      event("2026-12-16T10:00:00.000Z", "author", "tool_allowed", {
        tool: "read_file",
        args: { path: "a.ts" },
      }),
      event("2026-12-16T10:00:00.100Z", "author", "tool_allowed", {
        tool: "read_file",
        args: { path: "b.ts" },
      }),
      event("2026-12-16T10:00:00.250Z", "author", "tool_result", { tool: "read_file", result: "b" }),
      event("2026-12-16T10:00:00.400Z", "author", "tool_result", { tool: "read_file", result: "a" }),
      event("2026-12-16T10:00:01.000Z", "author", "tool_denied", {
        tool: "write_file",
        code: "PROTECTED_PATH",
        reason: "results/ is written by runners only",
        args: { path: "results/TC-01.json" },
      }),
      // A result with no open call is not invented into one.
      event(
        "2026-12-16T10:00:02.000Z",
        "planner",
        "tool_result",
        { tool: "search_code", result: "x" },
        "plan",
      ),
      {
        ...event("2026-12-16T10:00:03.000Z", "x", "tool_allowed", { tool: "t" }),
        actor: { kind: "system" as const, name: "x" },
      },
    ]);
    expect(calls).toEqual([
      expect.objectContaining({
        role: "author",
        tool: "read_file",
        args: '{"path":"a.ts"}',
        outcome: "allowed",
        result: "a",
        durationMs: 400,
      }),
      expect.objectContaining({ tool: "read_file", args: '{"path":"b.ts"}', result: "b", durationMs: 150 }),
      expect.objectContaining({
        tool: "write_file",
        outcome: "denied",
        rule: "PROTECTED_PATH: results/ is written by runners only",
      }),
    ]);
  });

  it("REQ-WEB-16/AC1+AC2+AC3: the run's page lists them, masked and as text; a filter shows only denials", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.executed();
    const runId = p.runDir.split("/").at(-1) ?? "";
    const lines = [
      event("2026-12-16T10:00:00.000Z", "author", "tool_allowed", {
        tool: "write_file",
        args: { path: "tests/TC-01.spec.ts", content: `<script>alert(1)</script> ${PASSWORD}` },
      }),
      event("2026-12-16T10:00:00.300Z", "author", "tool_result", { tool: "write_file", result: "written" }),
      event("2026-12-16T10:00:01.000Z", "author", "tool_denied", {
        tool: "write_file",
        code: "PROTECTED_PATH",
        reason: "results/ is written by runners only",
      }),
    ];
    await appendFile(
      join(p.runDir, "journal", "events.jsonl"),
      lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
    );
    const server = await startConsole({
      env: { DEMO_USER_PASSWORD: PASSWORD },
      userHome: p.home,
      token: "fictional-agents-token-0123456789abcdef",
    });
    cleanups.push(server.close);
    const start = new URL(server.url);
    const prefix = start.pathname.replace(/\/signin$/, "");
    const cookie =
      ((await fetch(server.url, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const get = async (path: string) =>
      (await fetch(`${start.origin}${prefix}${path}`, { headers: { cookie } })).text();
    const base = `/p/demo/t/DEMO-1/r/${runId}`;
    expect(await get(base)).toMatch(/href="[^"]*\/agents">Agent activity</);
    const html = await get(`${base}/agents`);
    expect(html).toMatch(/<td>author<\/td><td><code>write_file<\/code><\/td>/);
    expect(html).toContain("300 ms");
    expect(html).toContain("denied: PROTECTED_PATH: results/ is written by runners only");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("fictional&lt;");
    expect(html).not.toContain("fictional<");
    expect(html).not.toMatch(/pass(&quot;|")8812/);
    const denied = await get(`${base}/agents?denied=1`);
    expect(denied).toContain("denied: PROTECTED_PATH");
    expect(denied).not.toContain("300 ms");
    expect(denied).toContain("Showing denied calls only");
  }, 300_000);
});
