import { createMasker } from "@qajitsu/steps";
import { describe, expect, it } from "vitest";
import { liveOutputLines, MAX_LIVE_OUTPUT_BYTES } from "./sandbox.js";

const SECRET = "fictional-session-token-0123456789";

describe("the sandbox's output for the live view (REQ-WEB-05/AC2, INV-8)", () => {
  it("REQ-WEB-05/AC2: a secret written in two pieces is masked as one line", () => {
    const masker = createMasker({ secrets: [SECRET] });
    const lines: string[] = [];
    const stream = liveOutputLines((l) => lines.push(masker.maskText(l))).stream();
    stream.write(Buffer.from(`auth ${SECRET.slice(0, 10)}`));
    stream.write(Buffer.from(`${SECRET.slice(10)} done\nnext`));
    stream.end();
    expect(lines).toEqual(["auth *** done", "next"]);
    expect(lines.join("\n")).not.toContain(SECRET.slice(0, 10));
  });

  it("REQ-WEB-05/AC2: a character split between pieces stays whole; CRLF ends a line", () => {
    const lines: string[] = [];
    const stream = liveOutputLines((l) => lines.push(l)).stream();
    const bytes = Buffer.from("zażółć\r\n");
    stream.write(bytes.subarray(0, 3));
    stream.write(bytes.subarray(3));
    stream.end();
    expect(lines).toEqual(["zażółć"]);
  });

  it("REQ-WEB-05/AC2: a line too long is dropped, never forwarded in pieces; output past 1 MB is cut", () => {
    const lines: string[] = [];
    const stream = liveOutputLines((l) => lines.push(l)).stream();
    stream.write(Buffer.from("a".repeat(9000)));
    stream.write(Buffer.from(`${SECRET}\nafter\n`));
    expect(lines).toEqual(["[line too long, dropped]", "after"]);
    const many: string[] = [];
    const flood = liveOutputLines((l) => many.push(l)).stream();
    for (let i = 0; i < (MAX_LIVE_OUTPUT_BYTES / 1000) * 2; i++)
      flood.write(Buffer.from(`${"x".repeat(999)}\n`));
    expect(many.at(-1)).toBe("[output truncated: more than 1 MB]");
    expect(many.length).toBeLessThan(MAX_LIVE_OUTPUT_BYTES / 1000 + 2);
  });

  it("REQ-WEB-05/AC2: a failing receiver never throws into the attempt", () => {
    const stream = liveOutputLines(() => {
      throw new Error("view gone");
    }).stream();
    expect(() => {
      stream.write(Buffer.from("x\n"));
      stream.end();
    }).not.toThrow();
  });
});
