import { randomBytes } from "node:crypto";
import { link, lstat, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { JobReplySchema, type JobReply } from "@qajitsu/core";
import { z } from "zod";
import { openPrivateFile } from "../private-file.js";

/** A question a job asks through the console (`ask/<n>.json`, written by job mode, ADR-0020). */
export const JobQuestionSchema = z.strictObject({
  n: z.number().int().nonnegative(),
  prompt: z.string().max(10_000),
  answers: z.array(z.string().max(200)).max(50),
  context: z.string().max(400_000),
});

/** A job's question. */
export type JobQuestion = z.infer<typeof JobQuestionSchema>;

/** How the console offers a question: buttons for the answers the CLI expects, or a text field. */
export type QuestionForm =
  | {
      readonly kind: "choice";
      readonly choices: readonly { readonly answer: string; readonly label: string }[];
      /** The question also takes `l <KEY>`: link the failure to an existing bug. */
      readonly link: boolean;
    }
  | { readonly kind: "text" };

const PUBLISH = /^Publish this to .+\? \[y\/N\] ?$/;
const BUG = /\[c\]reate,( \[l\]ink <KEY>,)? \[s\]kip: ?$/;
const YES_NO = /\[y\/N\] ?$/;
const LINK = /^l(?:ink)? [A-Z][A-Z0-9_]+-\d+$/;

/**
 * The form for a CLI question (REQ-WEB-12/AC6): the publish preview's confirmation is Publish or Do not publish, a bug's
 * is Create, Skip or (with similar open bugs) a link to one; anything else is a text field.
 *
 * @param prompt - The question as the CLI asked it.
 */
export function questionChoices(prompt: string): QuestionForm {
  if (PUBLISH.test(prompt))
    return {
      kind: "choice",
      choices: [
        { answer: "y", label: "Publish" },
        { answer: "n", label: "Do not publish" },
      ],
      link: false,
    };
  if (YES_NO.test(prompt))
    return {
      kind: "choice",
      choices: [
        { answer: "y", label: "Yes" },
        { answer: "n", label: "No" },
      ],
      link: false,
    };
  const bug = BUG.exec(prompt);
  if (bug)
    return {
      kind: "choice",
      choices: [
        { answer: "c", label: "Create the bug" },
        { answer: "s", label: "Skip" },
      ],
      link: bug[1] !== undefined,
    };
  return { kind: "text" };
}

/**
 * Whether an answer may go to the job (REQ-WEB-12/AC6): one of the job's own answers when it listed them, otherwise one
 * the form offers; free text is one line of at most 200 characters without control characters.
 *
 * @param prompt - The question.
 * @param answers - The answers the job listed (may be empty).
 * @param answer - What the person sent.
 */
export function acceptableAnswer(prompt: string, answers: readonly string[], answer: string): boolean {
  if (answers.length > 0) return answers.includes(answer);
  const form = questionChoices(prompt);
  if (form.kind === "choice")
    return form.choices.some((c) => c.answer === answer) || (form.link && LINK.test(answer));
  if (answer.length > 200) return false;
  for (const ch of answer) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Reads question `n` from a job's `ask/` folder, only as a private file of this user that is not a link.
 *
 * @returns The question, or `undefined` when there is none or it cannot be trusted.
 */
export async function readQuestion(askDir: string, n: number): Promise<JobQuestion | undefined> {
  const found = await openPrivateFile(join(askDir, `${String(n)}.json`), 512 * 1024);
  if (typeof found === "string") return undefined;
  try {
    const parsed = JobQuestionSchema.safeParse(JSON.parse(found.text));
    return parsed.success && parsed.data.n === n ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Writes a person's reply as `ask/<n>.reply.json` (ADR-0020), atomically and readable by its owner only, and only into a
 * real `ask` folder of this user that nobody else may write to.
 *
 * The first reply wins: a second one (another tab, a double click) never replaces it.
 *
 * @returns `true` when written, `false` when the folder was refused, `"answered"` when a reply is already there.
 */
export async function writeReply(askDir: string, reply: JobReply): Promise<boolean | "answered"> {
  const valid = JobReplySchema.parse(reply);
  const info = await lstat(askDir).catch(() => undefined);
  const uid = process.getuid?.();
  if (
    info === undefined ||
    !info.isDirectory() ||
    (uid !== undefined && info.uid !== uid) ||
    (info.mode & 0o022) !== 0
  )
    return false;
  const target = join(askDir, `${String(valid.n)}.reply.json`);
  const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, `${JSON.stringify(valid)}\n`, { mode: 0o600, flag: "wx" });
  try {
    // link() never replaces an existing name, so the first answer stays the answer.
    await link(temp, target);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")
      return "answered";
    throw error;
  } finally {
    await rm(temp, { force: true });
  }
}
