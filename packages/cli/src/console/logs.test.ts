import { describe, expect, it } from "vitest";
import { filterLog } from "./logs.js";

const LOG = [
  JSON.stringify({ level: 30, time: 0, msg: "case started", caseId: "TC-01" }),
  JSON.stringify({ level: 40, time: 0, msg: "slow response", caseId: "TC-02" }),
  JSON.stringify({ level: 50, time: 0, msg: "login failed", caseId: "TC-01" }),
  "shop | GET /cart 200",
  "shop | Error: database gone",
].join("\n");

describe("a run's logs, filtered (REQ-WEB-05/AC3)", () => {
  it("REQ-WEB-05/AC3: filters by the lowest level, by case and by text, any case", () => {
    expect(filterLog(LOG, {}).length).toBe(5);
    expect(filterLog(LOG, { level: "warn" }).map((l) => l.level)).toEqual(["warn", "error", "error"]);
    expect(filterLog(LOG, { level: "error" }).map((l) => l.text)).toEqual([
      expect.stringContaining("login failed") as string,
      "shop | Error: database gone",
    ]);
    expect(filterLog(LOG, { caseId: "TC-01" }).length).toBe(2);
    expect(filterLog(LOG, { q: "CART" }).map((l) => l.text)).toEqual(["shop | GET /cart 200"]);
  });
});
