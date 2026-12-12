import { readFileSync } from "node:fs";
import { PlanSchema } from "@qajitsu/core";
import { describe, expect, it } from "vitest";
import { createMasker } from "./masking.js";
import { createCaseRuntime, type LiveCall } from "./runtime.js";

const plan = PlanSchema.parse({
  schema: 1,
  ticket: "DEMO-1",
  version: 1,
  ...JSON.parse(readFileSync(new URL("../../../fixtures/plans/demo-1-draft.json", import.meta.url), "utf8")),
});
const TOKEN = "session-token-123456";

describe("API calls reported live (REQ-WEB-05/AC2, INV-8)", () => {
  it("REQ-WEB-05/AC2: each call is reported as it returns: step, method, masked URL, status and time; never headers or body", async () => {
    const calls: LiveCall[] = [];
    let t = 0;
    const runtime = createCaseRuntime({
      plan,
      caseId: "TC-01",
      attempt: 1,
      baseUrl: "http://127.0.0.1:3000",
      transport: () =>
        Promise.resolve({ status: 200, headers: {}, text: JSON.stringify({ total: 1.01, token: TOKEN }) }),
      masker: createMasker({ secrets: [TOKEN] }),
      allowedOrigins: ["http://127.0.0.1:3000"],
      accounts: { "user:standard": { authorization: `Bearer ${TOKEN}` } },
      now: () => (t += 7),
      onCall: (c) => calls.push(c),
    });
    runtime.beginStep("S1");
    await runtime.context.api.as("user:standard").get(`/cart?session=${TOKEN}`);
    expect(calls).toEqual([
      {
        stepId: "S1",
        method: "GET",
        url: expect.stringContaining("/cart?session=") as string,
        status: 200,
        durationMs: 7,
      },
    ]);
    expect(JSON.stringify(calls)).not.toContain(TOKEN);
  });
});
