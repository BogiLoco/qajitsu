import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acceptableAnswer, questionChoices, readQuestion, writeReply } from "./questions.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
const tmp = async (): Promise<string> => {
  const d = await mkdtemp(join(tmpdir(), "qj-questions-"));
  dirs.push(d);
  return d;
};

describe("console questions (REQ-WEB-12/AC6)", () => {
  it("REQ-WEB-12/AC6: the publish preview's question is a confirm button and a refusal", () => {
    expect(questionChoices("Publish this to DEMO-1? [y/N] ")).toEqual({
      kind: "choice",
      choices: [
        { answer: "y", label: "Publish" },
        { answer: "n", label: "Do not publish" },
      ],
      link: false,
    });
  });

  it("REQ-WEB-12/AC6: a bug's question offers create, skip and, with similar bugs, a link", () => {
    expect(questionChoices("Create this bug? [c]reate, [s]kip: ")).toMatchObject({
      kind: "choice",
      choices: [{ answer: "c" }, { answer: "s" }],
      link: false,
    });
    expect(
      questionChoices("Create a new bug, or link to an existing one? [c]reate, [l]ink <KEY>, [s]kip: "),
    ).toMatchObject({ kind: "choice", link: true });
  });

  it("REQ-WEB-12/AC6: any other question is a text field", () => {
    expect(questionChoices("Ticket key: ")).toEqual({ kind: "text" });
  });

  it("REQ-WEB-12/AC6: only an answer the question offers is taken", () => {
    const publish = "Publish this to DEMO-1? [y/N] ";
    expect(acceptableAnswer(publish, [], "y")).toBe(true);
    expect(acceptableAnswer(publish, [], "n")).toBe(true);
    expect(acceptableAnswer(publish, [], "yes please")).toBe(false);
    const bug = "Create a new bug, or link to an existing one? [c]reate, [l]ink <KEY>, [s]kip: ";
    expect(acceptableAnswer(bug, [], "l SHOP-12")).toBe(true);
    expect(acceptableAnswer(bug, [], "l shop; rm")).toBe(false);
    expect(acceptableAnswer("Create this bug? [c]reate, [s]kip: ", [], "l SHOP-12")).toBe(false);
    // The job's own list of answers wins.
    expect(acceptableAnswer("Ticket key: ", ["a", "b"], "c")).toBe(false);
    expect(acceptableAnswer("Ticket key: ", [], "line\nbreak")).toBe(false);
    expect(acceptableAnswer("Ticket key: ", [], "x".repeat(201))).toBe(false);
  });

  it("REQ-WEB-12/AC6: the question is read from the job's private file; a reply is written privately", async () => {
    const ask = join(await tmp(), "ask");
    await mkdir(ask, { mode: 0o700 });
    await writeFile(
      join(ask, "0.json"),
      JSON.stringify({ n: 0, prompt: "Publish this to DEMO-1? [y/N] ", answers: [], context: "preview" }),
      { mode: 0o600 },
    );
    expect(await readQuestion(ask, 0)).toMatchObject({ n: 0, context: "preview" });
    expect(await readQuestion(ask, 1)).toBeUndefined();
    expect(await writeReply(ask, { n: 0, answer: "y", by: "tester" })).toBe(true);
    expect(JSON.parse(await readFile(join(ask, "0.reply.json"), "utf8"))).toEqual({
      n: 0,
      answer: "y",
      by: "tester",
    });
  });

  it("REQ-WEB-12/AC6: an ask folder that is a link is never written through", async () => {
    const root = await tmp();
    await mkdir(join(root, "elsewhere"), { mode: 0o700 });
    await symlink(join(root, "elsewhere"), join(root, "ask"));
    expect(await writeReply(join(root, "ask"), { n: 0, answer: "y", by: "tester" })).toBe(false);
    await expect(readFile(join(root, "elsewhere", "0.reply.json"))).rejects.toThrow();
  });

  it("REQ-WEB-12/AC6: the first answer counts; a second one never replaces it", async () => {
    const ask = join(await tmp(), "ask");
    await mkdir(ask, { mode: 0o700 });
    expect(await writeReply(ask, { n: 0, answer: "n", by: "tester" })).toBe(true);
    expect(await writeReply(ask, { n: 0, answer: "y", by: "tester" })).toBe("answered");
    expect(JSON.parse(await readFile(join(ask, "0.reply.json"), "utf8"))).toMatchObject({ answer: "n" });
  });

  it("REQ-WEB-12/AC6: any other yes/no question is Yes and No", () => {
    expect(questionChoices("Test anyway? [y/N] ")).toMatchObject({
      kind: "choice",
      choices: [
        { answer: "y", label: "Yes" },
        { answer: "n", label: "No" },
      ],
    });
  });
});
