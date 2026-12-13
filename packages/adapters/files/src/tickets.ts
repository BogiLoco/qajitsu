import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { AdapterError, TicketKeySchema, type Ticket, type TicketKey, type TicketSource } from "@qajitsu/core";
import { z } from "zod";

const FileTicketSchema = z.object({
  key: z.string(),
  type: z.string().default("Story"),
  status: z.string().default("Unknown"),
  summary: z.string(),
  description: z.string().default(""),
  acceptanceCriteria: z.array(z.string()).default([]),
  labels: z.array(z.string()).default([]),
  components: z.array(z.string()).default([]),
  links: z
    .object({
      issues: z.array(z.string()).default([]),
      pullRequests: z
        .array(
          z.object({
            url: z.string().optional(),
            host: z.string(),
            repo: z.string(),
            number: z.number().int().positive(),
            title: z.string().optional(),
            sourceBranch: z.string().optional(),
            targetBranch: z.string().optional(),
          }),
        )
        .default([]),
    })
    .default({ issues: [], pullRequests: [] }),
  attachments: z.array(z.object({ name: z.string(), mimeType: z.string(), url: z.string() })).default([]),
  comments: z.array(z.object({ author: z.string(), created: z.string(), body: z.string() })).default([]),
  /** Release fields for `qj release` (REQ-PUB-09). */
  fixVersions: z.array(z.string()).default([]),
  sprint: z.string().optional(),
});

/** A front matter value: a plain string, or a list written `[a, b]`. */
const frontValue = (raw: string): string | string[] => {
  const v = raw.trim();
  if (v.startsWith("[") && v.endsWith("]"))
    return v
      .slice(1, -1)
      .split(",")
      .map((x) => x.trim().replace(/^["']|["']$/g, ""))
      .filter((x) => x !== "");
  return v.replace(/^["']|["']$/g, "");
};

/**
 * Reads a Markdown ticket (REQ-CTX-21/AC1): a front matter between `---` lines (`key`, `summary`, optional `status`,
 * `type`, `labels`, `components`), then `## Description` and `## Acceptance criteria`, whose list items (`-`, `*` or
 * `1.`) are the criteria in order. Returns the same shape as a JSON ticket file.
 *
 * @throws {AdapterError} `JIRA_MALFORMED` naming the file when the key, the summary or every criterion is missing.
 */
export function parseMarkdownTicket(text: string, file: string): unknown {
  const bad = (what: string): never => {
    throw new AdapterError("JIRA_MALFORMED", `Ticket file ${file}: ${what}.`, { file });
  };
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") bad("it starts with a front matter between --- lines (key, summary)");
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) bad("its front matter has no closing --- line");
  const front: Record<string, string | string[]> = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([A-Za-z_]+)\s*:\s*(.*)$/.exec(line);
    if (m?.[1] !== undefined) front[m[1].toLowerCase()] = frontValue(m[2] ?? "");
  }
  const sections = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of lines.slice(end + 1)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading?.[1] !== undefined) {
      current = [];
      sections.set(heading[1].toLowerCase(), current);
    } else current?.push(line);
  }
  const description = (sections.get("description") ?? []).join("\n").trim();
  const criteria = (sections.get("acceptance criteria") ?? [])
    .map((l) => /^\s*(?:[-*]|\d+[.)])\s+(.+?)\s*$/.exec(l)?.[1])
    .filter((c): c is string => c !== undefined);
  const str = (k: string): string | undefined => (typeof front[k] === "string" ? front[k] : undefined);
  const list = (k: string): string[] => {
    const v = front[k];
    return Array.isArray(v) ? v : typeof v === "string" && v !== "" ? [v] : [];
  };
  if (!str("key")) bad("its front matter has no key");
  if (!str("summary")) bad("its front matter has no summary");
  if (criteria.length === 0) bad("it has no criterion: list them under ## Acceptance criteria");
  return {
    key: str("key"),
    summary: str("summary"),
    ...(str("status") ? { status: str("status") } : {}),
    ...(str("type") ? { type: str("type") } : {}),
    description,
    acceptanceCriteria: criteria,
    labels: list("labels"),
    components: list("components"),
  };
}

/**
 * TicketSource that reads `<dir>/<KEY>.json` (demo-shop format) or `<dir>/<KEY>.md` (REQ-CTX-21). Used for offline demos,
 * contract and e2e tests; behaves like Jira for everything downstream.
 *
 * @param dir - Directory holding ticket files.
 * @example
 * const source = createFileTicketSource("examples/demo-shop/tickets");
 */
export function createFileTicketSource(dir: string): TicketSource {
  return {
    async check() {
      const ok = await stat(dir).then(
        (st) => st.isDirectory(),
        () => false,
      );
      return { ok, detail: ok ? `ticket files in ${dir}` : `${dir} not found` };
    },
    async findTickets(query) {
      const out: { key: string; summary: string; status: string }[] = [];
      for (const name of (await readdir(dir).catch(() => [] as string[]))
        .filter((n) => n.endsWith(".json") || n.endsWith(".md"))
        .sort()) {
        const text = await readFile(join(dir, name), "utf8");
        let raw: unknown;
        try {
          raw = name.endsWith(".md") ? parseMarkdownTicket(text, name) : (JSON.parse(text) as unknown);
        } catch {
          continue;
        }
        const parsed = FileTicketSchema.safeParse(raw);
        if (!parsed.success) continue;
        const t = parsed.data;
        const match =
          (query.fixVersion !== undefined && t.fixVersions.includes(query.fixVersion)) ||
          (query.sprint !== undefined && t.sprint === query.sprint);
        if (match) out.push({ key: t.key, summary: t.summary, status: t.status });
      }
      return out;
    },
    async getTicket(key: TicketKey, signal?: AbortSignal): Promise<Ticket> {
      const safeKey = TicketKeySchema.parse(key);
      signal?.throwIfAborted();
      const json = await readFile(join(dir, `${safeKey}.json`), "utf8").catch(() => undefined);
      const md = await readFile(join(dir, `${safeKey}.md`), "utf8").catch(() => undefined);
      if (json !== undefined && md !== undefined)
        throw new AdapterError(
          "JIRA_MALFORMED",
          `Ticket ${safeKey} has both ${safeKey}.json and ${safeKey}.md in ${dir}; keep one.`,
          { key: safeKey },
        );
      if (json === undefined && md === undefined)
        throw new AdapterError("JIRA_NOT_FOUND", `Ticket ${safeKey} was not found in ${dir}.`, {
          key: safeKey,
        });
      let raw: unknown;
      if (md !== undefined) raw = parseMarkdownTicket(md, `${safeKey}.md`);
      else
        try {
          raw = JSON.parse(json ?? "") as unknown;
        } catch {
          throw new AdapterError("JIRA_MALFORMED", `Ticket file for ${safeKey} is not valid JSON.`, {
            key: safeKey,
          });
        }
      const parsed = FileTicketSchema.safeParse(raw);
      if (!parsed.success)
        throw new AdapterError("JIRA_MALFORMED", `Ticket file for ${safeKey} is invalid.`, { key: safeKey });
      if (parsed.data.key !== safeKey)
        throw new AdapterError(
          "JIRA_MALFORMED",
          `Ticket file ${safeKey}${md !== undefined ? ".md" : ".json"}: its key ${parsed.data.key} is not the file's name.`,
          { key: safeKey },
        );
      const t = parsed.data;
      return {
        key: safeKey,
        summary: t.summary,
        description: t.description,
        issueType: t.type,
        status: t.status,
        labels: t.labels,
        components: t.components,
        acceptanceCriteria: t.acceptanceCriteria,
        comments: t.comments,
        linkedKeys: t.links.issues,
        attachments: t.attachments,
        developmentLinks: t.links.pullRequests.map((pr) => ({
          url: pr.url ?? `https://${pr.host}.com/${pr.repo}/pull/${String(pr.number)}`,
          kind: "pr" as const,
          ...(pr.title ? { title: pr.title } : {}),
          ...(pr.sourceBranch ? { sourceBranch: pr.sourceBranch } : {}),
          ...(pr.targetBranch ? { targetBranch: pr.targetBranch } : {}),
        })),
      };
    },
  };
}
