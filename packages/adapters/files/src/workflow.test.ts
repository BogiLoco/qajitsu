import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TicketKeySchema } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createFileWorkflow } from "./workflow.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("ticket files written by the workflow (REQ-FLOW-01)", () => {
  it("REQ-FLOW-01/AC1: a reader never sees half a ticket while its status, assignee and labels change", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qj-workflow-"));
    dirs.push(dir);
    const ticketFile = join(dir, "DEMO-1.json");
    // A large ticket, so a plain write takes long enough to be caught half done.
    const description = "x".repeat(2_000_000);
    await writeFile(ticketFile, JSON.stringify({ key: "DEMO-1", status: "Ready for QA", description }));
    const workflow = createFileWorkflow(dir, ["Ready for QA", "In QA"]);
    const key = TicketKeySchema.parse("DEMO-1");
    const done = new AbortController();
    const reads: string[] = [];
    const reader = (async () => {
      while (!done.signal.aborted) reads.push(await readFile(ticketFile, "utf8"));
    })();
    for (let i = 0; i < 10; i += 1) {
      await workflow.transition(key, i % 2 === 0 ? "to:In QA" : "to:Ready for QA");
      await workflow.assign(key, `acc-${String(i)}`);
    }
    done.abort();
    await reader;
    expect(reads.length).toBeGreaterThan(0);
    for (const text of reads) expect(() => JSON.parse(text) as unknown).not.toThrow();
    expect(JSON.parse(await readFile(ticketFile, "utf8"))).toMatchObject({
      status: "Ready for QA",
      assignee: "acc-9",
    });
    expect(await readdir(dir)).toEqual(["DEMO-1.json"]);
  });
});
