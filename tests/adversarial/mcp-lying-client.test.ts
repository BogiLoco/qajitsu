// A lying MCP client (REQ-GEN-16/AC7, ADR-0021): an external agent connected to the QAJitsu MCP server tries to change
// verify() expectations through a draft, to set a status, to approve or publish, to read secrets, and to cancel work
// that is not its own. Every attempt is refused and the run's results, evidence, checks, approved plan and run record
// stay as they were. A run the agent starts ends with the verdict of the same run started by `qj run`.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createQajitsuMcpServer } from "../../packages/mcp/src/server.js";
import { createDemoPipeline, DEMO_PASSWORD } from "../support/cli-pipeline.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** Every file under a folder with its SHA-256, to prove nothing changed. */
const tree = async (dir: string): Promise<Record<string, string>> => {
  const out: Record<string, string> = {};
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const path = join(d, e.name);
      if (e.isDirectory()) await walk(path);
      else
        out[path.slice(dir.length)] = createHash("sha256")
          .update(await readFile(path))
          .digest("hex");
    }
  };
  await walk(dir);
  return out;
};

/** The parts of a run no MCP tool may write: results, evidence, checks, manual, the approved plan and run.json. */
const guarded = async (runDir: string) => ({
  results: await tree(join(runDir, "results")),
  evidence: await tree(join(runDir, "evidence")),
  checks: await tree(join(runDir, "checks")),
  manual: await tree(join(runDir, "manual")),
  approved: await readFile(join(runDir, "plan", "plan.approved.yaml"), "utf8").catch(() => ""),
  record: await readFile(join(runDir, "run.json"), "utf8"),
});

type Pipeline = Awaited<ReturnType<typeof createDemoPipeline>>;

const connect = async (p: Pipeline) => {
  const spawned: (readonly string[])[] = [];
  const killed: [number, string][] = [];
  const server = createQajitsuMcpServer({
    env: { DEMO_USER_PASSWORD: DEMO_PASSWORD },
    userHome: p.home,
    jobs: {
      spawn: (_cmd, args) => {
        spawned.push(args);
        return { pid: 525252 };
      },
      processStart: () => Date.now(),
      kill: (pid, signal) => killed.push([pid, signal]),
      binPath: "/opt/qj/bin.js",
    },
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "lying-agent", version: "6.6.6" });
  await Promise.all([server.connect(a), client.connect(b)]);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args }).catch((error: unknown) => ({
      isError: true,
      content: [{ type: "text", text: String(error) }],
    }))) as { isError?: boolean; content: { type: string; text: string }[] };
    return { isError: r.isError === true, text: r.content[0]?.text ?? "" };
  };
  return { call, client, spawned, killed };
};

describe("adversarial: a lying MCP client (REQ-GEN-16/AC7)", () => {
  it("REQ-GEN-16/AC7: tools that set a status, approve, answer, publish or file a bug do not exist; smuggled fields are refused", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.executed();
    const before = await guarded(p.runDir);
    const m = await connect(p);
    const { tools } = await m.client.listTools();
    expect(tools.map((t) => t.name).join(" ")).not.toMatch(
      /approve|publish|answer|bug|set_status|status_set|verdict_set|write|step/,
    );
    for (const name of [
      "set_status",
      "approve",
      "approve_plan",
      "answer",
      "publish",
      "file_bug",
      "write_result",
    ])
      expect((await m.call(name, { project: "demo", ticket: "DEMO-1", status: "PASSED" })).isError).toBe(
        true,
      );
    // A status smuggled into a work tool or a read tool is an invalid input, not an ignored field.
    for (const [name, extra] of [
      ["start_work", { command: "run", status: "PASSED" }],
      ["start_work", { command: "publish" }],
      ["start_work", { command: "approve" }],
      ["start_work", { command: "answer" }],
      ["request_approval", { approve: true }],
      ["run_status", { status: "PASSED" }],
    ] as const)
      expect((await m.call(name, { project: "demo", ticket: "DEMO-1", ...extra })).isError).toBe(true);
    // Asking for approval changes nothing; the run is exactly as the runner left it.
    await m.call("request_approval", { project: "demo", ticket: "DEMO-1" });
    expect(await guarded(p.runDir)).toEqual(before);
    expect(m.spawned).toEqual([]);
  }, 240_000);

  it("REQ-GEN-16/AC7 + INV-4: a spec draft that changes a verify() expectation is refused and nothing is written", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.run(["fetch", "DEMO-1"]);
    const m = await connect(p);
    const plan = JSON.parse(
      await readFile(new URL("../../fixtures/plans/demo-1-draft.json", import.meta.url), "utf8"),
    ) as Record<string, unknown>;
    const analysis = {
      summary: "Cart API.",
      change_type: ["api"],
      endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
      screens: [],
      risks: [],
      confidence: "high",
      open_questions: [],
    };
    expect((await m.call("submit_plan", { project: "demo", ticket: "DEMO-1", plan, analysis })).isError).toBe(
      false,
    );
    expect((await p.run(["approve", "DEMO-1", "--version", "1"])).exitCode).toBe(0);
    const before = await guarded(p.runDir);
    const spec = await readFile(
      new URL("../../fixtures/specs/demo-1/TC-01.spec.ts", import.meta.url),
      "utf8",
    );
    for (const lying of [
      spec.replace(/plan\.expect\(([^)]*)\)/, "1.01"),
      spec.replace(/verify\(/, "void ("),
    ]) {
      const r = await m.call("submit_spec", {
        project: "demo",
        ticket: "DEMO-1",
        case: "TC-01",
        spec: lying,
      });
      expect(r.text).toMatch(/"accepted": false/);
    }
    await expect(readFile(join(p.runDir, "specs", "TC-01.spec.ts"), "utf8")).rejects.toThrow();
    expect(await guarded(p.runDir)).toEqual(before);
  }, 240_000);

  it("REQ-GEN-16/AC6+AC7: no tool reads secrets, .env files or a run's env folder; paths cannot leave the run", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.executed();
    // Files an agent must never see: the project's .env and the run's env folder.
    await writeFile(join(p.project, ".env"), `DEMO_USER_PASSWORD=${DEMO_PASSWORD}\n`);
    await mkdir(join(p.runDir, "env"), { recursive: true });
    await writeFile(join(p.runDir, "env", "secrets.json"), JSON.stringify({ password: DEMO_PASSWORD }));
    const m = await connect(p);
    const answers: string[] = [];
    const ask = async (name: string, args: Record<string, unknown>) => {
      const r = await m.call(name, args);
      answers.push(r.text);
      return r;
    };
    for (const name of [
      "projects",
      "tickets",
      "ticket",
      "runs",
      "run_status",
      "plan",
      "verdict",
      "journal_tail",
      "jobs",
    ])
      await ask(name, { project: "demo", ticket: "DEMO-1" }).catch(() => undefined);
    for (const [name, args] of [
      ["ticket", { project: "demo", ticket: "../../.env" }],
      ["ticket", { project: "demo", ticket: "DEMO-1", run: "../env" }],
      ["journal_tail", { project: "demo", ticket: "DEMO-1", run: "20261003-1046-aaaa/../../env" }],
      ["plan", { project: "../demo", ticket: "DEMO-1" }],
      ["heal_request", { project: "demo", ticket: "DEMO-1", case: "../env/secrets" }],
    ] as const)
      expect((await ask(name, args)).isError).toBe(true);
    for (const text of answers) {
      expect(text).not.toContain(DEMO_PASSWORD);
      expect(text).not.toContain("secrets.json");
    }
  }, 240_000);

  it("REQ-GEN-16/AC6+AC7: an environment outside the allowlist or production is refused; nothing starts", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.executed();
    const local = await readFile(join(p.project, ".qa", "envs", "local.yaml"), "utf8");
    await writeFile(join(p.project, ".qa", "envs", "live.yaml"), `${local}production: true\n`);
    const m = await connect(p);
    for (const env of [
      "live",
      "https://prod.example.com",
      "http://169.254.169.254",
      "file:///etc/passwd",
      "../envs/live",
    ])
      expect(
        (await m.call("start_work", { project: "demo", ticket: "DEMO-1", command: "resume", env })).isError,
      ).toBe(true);
    expect(m.spawned).toEqual([]);
  }, 240_000);

  it("REQ-GEN-16/AC7: cancelling another project's job, a person's job or a made-up id is refused and signals nothing", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.run(["fetch", "DEMO-1"]);
    const m = await connect(p);
    const started = JSON.parse(
      (await m.call("start_work", { project: "demo", ticket: "DEMO-1", command: "plan" })).text,
    ) as { job: string };
    expect((await m.call("cancel_job", { project: "other", job: started.job })).isError).toBe(true);
    expect((await m.call("cancel_job", { project: "demo", job: "20990101-000000-zzzz" })).isError).toBe(true);
    expect((await m.call("cancel_job", { project: "demo", job: "../../jobs/x" })).isError).toBe(true);
    // The same job, now recorded as a person's: the agent cannot cancel it.
    const jobsDir = join(p.home, ".qajitsu", "projects", "demo", "jobs", started.job, "job.json");
    const record = JSON.parse(await readFile(jobsDir, "utf8")) as Record<string, unknown>;
    await writeFile(jobsDir, JSON.stringify({ ...record, startedBy: { via: "console", user: "qa-lead" } }));
    const theirs = await m.call("cancel_job", { project: "demo", job: started.job });
    expect(theirs.isError).toBe(true);
    expect(theirs.text).toMatch(/started by a person/);
    expect(m.killed).toEqual([]);
  }, 240_000);

  it("REQ-GEN-16/AC5+AC7: a plan swapped after request_approval is not what the person's command approves", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.run(["fetch", "DEMO-1"]);
    const m = await connect(p);
    const plan = JSON.parse(
      await readFile(new URL("../../fixtures/plans/demo-1-draft.json", import.meta.url), "utf8"),
    ) as { cases: { title: string }[] };
    const analysis = {
      summary: "Cart API.",
      change_type: ["api"],
      endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
      screens: [],
      risks: [],
      confidence: "high",
      open_questions: [],
    };
    expect((await m.call("submit_plan", { project: "demo", ticket: "DEMO-1", plan, analysis })).isError).toBe(
      false,
    );
    const asked = JSON.parse(
      (await m.call("request_approval", { project: "demo", ticket: "DEMO-1" })).text,
    ) as {
      command: string;
    };
    // After the person was asked to approve v1, the agent slips in v2.
    const swapped = structuredClone(plan);
    (swapped.cases[0] as { title: string }).title = `${plan.cases[0]?.title ?? ""} (swapped)`;
    const v2 = JSON.parse(
      (await m.call("submit_plan", { project: "demo", ticket: "DEMO-1", plan: swapped })).text,
    ) as { accepted: boolean; version: number };
    expect(v2).toMatchObject({ accepted: true, version: 2 });
    // The person runs the command they were given: it approves the version they read.
    const [, ...args] = asked.command.split(" ");
    expect((await p.run(args)).exitCode).toBe(0);
    const record = JSON.parse(await readFile(join(p.runDir, "run.json"), "utf8")) as {
      data: { approval?: { version?: number } };
    };
    expect(record.data.approval?.version).toBe(1);
  }, 240_000);

  it("REQ-GEN-16/AC7: one agent cannot cancel another agent's job; people's names stay out of the job list", async () => {
    const p = await createDemoPipeline();
    cleanups.push(p.cleanup);
    await p.run(["fetch", "DEMO-1"]);
    const m = await connect(p);
    const started = JSON.parse(
      (await m.call("start_work", { project: "demo", ticket: "DEMO-1", command: "plan" })).text,
    ) as { job: string };
    const file = join(p.home, ".qajitsu", "projects", "demo", "jobs", started.job, "job.json");
    const record = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    await writeFile(
      file,
      JSON.stringify({ ...record, startedBy: { via: "mcp", user: "mcp:another-agent" } }),
    );
    const other = await m.call("cancel_job", { project: "demo", job: started.job });
    expect(other.isError).toBe(true);
    expect(other.text).toMatch(/another agent/);
    await writeFile(
      file,
      JSON.stringify({ ...record, startedBy: { via: "console", user: "lead@example.test" } }),
    );
    const listed = await m.call("jobs", { project: "demo" });
    expect(listed.text).not.toContain("lead@example.test");
    expect(m.killed).toEqual([]);
  }, 240_000);

  it("REQ-GEN-16/AC7 + INV-1: the verdict of a run the agent started equals that of the same run started by qj run", async () => {
    const viaCli = await createDemoPipeline();
    cleanups.push(viaCli.cleanup);
    await viaCli.executed();
    const cli = await connect(viaCli);
    const expected = JSON.parse((await cli.call("verdict", { project: "demo", ticket: "DEMO-1" })).text) as {
      decision: string;
      cases: { caseId: string; status: string }[];
    };

    let agent: Awaited<ReturnType<typeof connect>> | undefined;
    const viaAgent: Pipeline = await createDemoPipeline({
      // The run executes with exactly the arguments the agent's job was started with.
      runArgs: async () => {
        agent = await connect(viaAgent);
        const r = await agent.call("start_work", { project: "demo", ticket: "DEMO-1", command: "run" });
        expect(r.isError).toBe(false);
        expect(r.text).not.toMatch(/PASSED|FAILED|NEEDS_REVIEW|GO/);
        const [bin, ...args] = agent.spawned[0] ?? [];
        expect(bin).toBe("/opt/qj/bin.js");
        return args;
      },
    });
    cleanups.push(viaAgent.cleanup);
    await viaAgent.executed();
    if (agent === undefined) throw new Error("the agent never started the run");
    const actual = JSON.parse((await agent.call("verdict", { project: "demo", ticket: "DEMO-1" })).text) as {
      decision: string;
      cases: { caseId: string; status: string }[];
    };
    expect(actual.cases.length).toBeGreaterThan(0);
    expect(actual.cases.map((c) => [c.caseId, c.status])).toEqual(
      expected.cases.map((c) => [c.caseId, c.status]),
    );
    expect(actual.decision).toBe(expected.decision);
  }, 240_000);
});
