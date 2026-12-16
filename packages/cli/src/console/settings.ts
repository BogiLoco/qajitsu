import { createHash, randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ConfigError,
  listProjects,
  parseProjectConfig,
  qajitsuHome,
  WEB_CHANNELS,
  WEB_ENGINES,
} from "@qajitsu/core";
import { isCollection, isMap, isScalar, parse, parseDocument, type Pair } from "yaml";

/** A field of a settings form: a whole top-level block as YAML, or one value at a path. */
export type SettingsField =
  | { readonly kind: "yaml"; readonly key: string; readonly label: string }
  | {
      readonly kind: "number" | "text" | "checkbox";
      readonly path: readonly string[];
      readonly label: string;
      /** The value in effect when the file does not set it (the schema's default). */
      readonly default?: unknown;
    }
  | {
      readonly kind: "select" | "multi";
      readonly path: readonly string[];
      readonly label: string;
      readonly options: readonly string[];
      readonly default?: unknown;
    };

/** A section of a project's settings (REQ-WEB-13/AC3). */
export interface SettingsSection {
  readonly id: string;
  readonly title: string;
  readonly fields: readonly SettingsField[];
}

/** The sections the console edits; everything else in the file is kept as it is. */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "tickets", title: "Ticket system", fields: [{ kind: "yaml", key: "jira", label: "jira" }] },
  {
    id: "code-hosts",
    title: "Code hosts and repositories",
    fields: [
      { kind: "yaml", key: "code_hosts", label: "code_hosts" },
      { kind: "yaml", key: "repos", label: "repos" },
    ],
  },
  { id: "models", title: "Models and roles", fields: [{ kind: "yaml", key: "models", label: "models" }] },
  {
    id: "budget",
    title: "Budget",
    fields: [
      { kind: "number", path: ["budget", "max_minutes"], label: "Minutes per run" },
      { kind: "number", path: ["budget", "max_cost_usd"], label: "Cost per run (USD)" },
      { kind: "number", path: ["budget", "ticket", "max_cost_usd"], label: "Cost per ticket (USD)" },
      { kind: "number", path: ["budget", "month", "max_cost_usd"], label: "Cost per month (USD)" },
      { kind: "text", path: ["budget", "time_zone"], label: "Time zone of the month", default: "UTC" },
    ],
  },
  {
    id: "test-types",
    title: "Test types",
    fields: [
      {
        kind: "multi",
        path: ["test_types"],
        label: "Test types",
        options: ["api", "web", "mobile"],
        default: ["api"],
      },
    ],
  },
  {
    id: "browsers",
    title: "Browsers",
    fields: [
      {
        kind: "select",
        path: ["web", "browser"],
        label: "Browser",
        options: [...WEB_ENGINES, ...WEB_CHANNELS],
        default: "chromium",
      },
      { kind: "checkbox", path: ["web", "headless"], label: "Headless", default: true },
      {
        kind: "select",
        path: ["web", "video"],
        label: "Video",
        options: ["retain-on-failure", "always", "off"],
        default: "retain-on-failure",
      },
    ],
  },
  { id: "mobile", title: "Mobile", fields: [{ kind: "yaml", key: "mobile", label: "mobile" }] },
];

const topKey = (f: SettingsField): string => (f.kind === "yaml" ? f.key : (f.path[0] ?? ""));

/** Where a top-level key's text is: from its line's start to the end of its value's last line. */
function sectionRange(
  source: string,
  key: string,
): { readonly start: number; readonly end: number } | undefined {
  const doc = parseDocument(source);
  if (!isMap(doc.contents)) return undefined;
  const pair = (doc.contents.items as Pair[]).find((p) => isScalar(p.key) && p.key.value === key);
  const keyRange = isScalar(pair?.key) ? pair.key.range : undefined;
  if (pair === undefined || keyRange == null) return undefined;
  const valueEnd = (pair.value as { range?: [number, number, number] } | null)?.range?.[1] ?? keyRange[1];
  const start = source.lastIndexOf("\n", keyRange[0] - 1) + 1;
  const newline = source.indexOf("\n", Math.max(valueEnd - 1, keyRange[1]));
  return { start, end: newline === -1 ? source.length : newline };
}

/** The text of a top-level key as written in the file (with its comments), or "" when absent. */
export function sectionText(source: string, key: string): string {
  const range = sectionRange(source, key);
  return range === undefined ? "" : source.slice(range.start, range.end);
}

/** The current value at a path, for a form. */
export function fieldValue(source: string, path: readonly string[]): unknown {
  let value: unknown = parse(source) as unknown;
  for (const k of path)
    value = value !== null && typeof value === "object" ? (value as Record<string, unknown>)[k] : undefined;
  return value;
}

/** A form's value of a field as YAML would hold it; undefined removes it. */
function formValue(field: SettingsField, form: URLSearchParams, index: number): unknown {
  const name = `f${String(index)}`;
  const raw = form.get(name) ?? "";
  switch (field.kind) {
    case "number": {
      if (raw.trim() === "") return undefined;
      const n = Number(raw);
      if (!Number.isFinite(n)) invalid(`${field.label}: not a number`);
      return n;
    }
    case "text":
      return raw.trim() === "" ? undefined : raw.trim();
    case "checkbox":
      return form.get(name) === "1";
    case "select":
      if (!field.options.includes(raw)) invalid(`${field.label}: choose one of the options`);
      return raw;
    case "multi":
      return form.getAll(name).filter((v) => field.options.includes(v));
    case "yaml":
      return raw;
  }
}

/** A form that cannot become a configuration: `SETTINGS_INVALID`, with the reason for the person. */
const invalid = (message: string): never => {
  throw new ConfigError("SETTINGS_INVALID", message, {});
};

/**
 * The file after a section's form is applied (REQ-WEB-13/AC3): only the section's top-level keys change, the rest of
 * the file stays byte for byte. A YAML block is taken as written (with its comments) and must be a mapping of that
 * one key; a value field changes that value in its block.
 *
 * @throws {ConfigError} `SETTINGS_INVALID` for an unknown section or a value that is not valid for its field
 */
export function applySection(source: string, sectionId: string, form: URLSearchParams): string {
  const section = SETTINGS_SECTIONS.find((s) => s.id === sectionId);
  if (section === undefined) return invalid("No such section.");
  let text = source;
  section.fields.forEach((field, index) => {
    const key = topKey(field);
    const range = sectionRange(text, key);
    let block: string;
    if (field.kind === "yaml") {
      block = String(formValue(field, form, index))
        .replace(/\r\n/g, "\n")
        .replace(/\s+$/, "");
      if (block !== "") {
        let parsed: unknown;
        try {
          parsed = parse(block) as unknown;
        } catch (error) {
          invalid(
            `${key}: not valid YAML (${error instanceof Error ? (error.message.split("\n")[0] ?? "") : ""})`,
          );
        }
        // At column 0: an indented block would land inside the key before it.
        const first = block.split("\n").find((l) => l.trim() !== "" && !l.trimStart().startsWith("#")) ?? "";
        if (
          parsed === null ||
          typeof parsed !== "object" ||
          Object.keys(parsed).join() !== key ||
          !first.startsWith(`${key}:`)
        )
          invalid(`${key}: write it as one block starting with "${key}:" at the start of the line`);
      }
    } else {
      const value = formValue(field, form, index);
      // A value already in effect (as written, or the default of an unset one) changes nothing in the file.
      const current = fieldValue(text, field.path);
      const same = (x: unknown) => JSON.stringify(x) === JSON.stringify(value);
      if (same(current) || (current === undefined && (value === undefined || same(field.default)))) return;
      const doc = parseDocument(range === undefined ? "" : text.slice(range.start, range.end));
      if (value === undefined) {
        if (doc.hasIn([...field.path])) doc.deleteIn([...field.path]);
        // A block the removal left empty goes too.
        for (let n = field.path.length - 1; n > 0; n -= 1) {
          const parent = doc.getIn(field.path.slice(0, n), true);
          if (isMap(parent) && parent.items.length === 0) doc.deleteIn(field.path.slice(0, n));
        }
      } else {
        // A list or mapping written in flow style (`[api, web]`) stays in flow style.
        const old = doc.getIn([...field.path], true);
        const node = doc.createNode(value);
        // A scalar keeps its comment and quoting: only its value changes.
        if (isScalar(old) && isScalar(node)) old.value = node.value;
        else {
          if (isCollection(old) && old.flow === true && isCollection(node)) node.flow = true;
          doc.setIn([...field.path], node);
        }
      }
      block =
        doc.contents === null || (isMap(doc.contents) && doc.contents.items.length === 0)
          ? ""
          : doc.toString({ lineWidth: 0, flowCollectionPadding: false }).replace(/\s+$/, "");
    }
    if (range !== undefined) {
      const after = block === "" ? text.slice(range.end).replace(/^\n/, "") : text.slice(range.end);
      text = text.slice(0, range.start) + block + after;
    } else if (block !== "") text = `${text.replace(/\n*$/, "\n")}${block}\n`;
  });
  // Whatever was typed, every key outside the section is exactly as it was.
  const keys = new Set(section.fields.map(topKey));
  const top = (t: string): Record<string, unknown> => {
    try {
      const v = parse(t) as unknown;
      return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return invalid("The change does not leave a valid YAML file.");
    }
  };
  const before = top(source);
  const after = top(text);
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)]))
    if (!keys.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      invalid(`The change would alter ${k}, outside this section.`);
  return text;
}

/** Every string in a parsed YAML value. */
const strings = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === "string") out.push(value);
  else if (value !== null && typeof value === "object") for (const v of Object.values(value)) strings(v, out);
  return out;
};

/**
 * Values a change adds that look like a secret (REQ-WEB-13/AC3, invariant 8): every new string of the section's keys,
 * as parsed (so a value split over lines is whole), that the project's masker changes or that holds its placeholder.
 * A secret belongs in the configuration only as a `secret://` reference.
 *
 * @returns how many such values there are; never the values
 */
export function secretLikeValues(
  before: string,
  after: string,
  sectionId: string,
  mask: (text: string) => string,
): number {
  const section = SETTINGS_SECTIONS.find((s) => s.id === sectionId);
  if (section === undefined) return 0;
  const of = (text: string): string[] => {
    const v = parse(text) as Record<string, unknown> | null;
    return section.fields.flatMap((f) => strings(v?.[topKey(f)]));
  };
  const old = new Set(of(before));
  return of(after).filter((v) => !old.has(v) && (mask(v) !== v || v.includes("***"))).length;
}

/** Whether a section as written holds a value the masker changes: such a section is edited in the file only. */
export function sectionMasked(source: string, sectionId: string, mask: (text: string) => string): boolean {
  const section = SETTINGS_SECTIONS.find((s) => s.id === sectionId);
  return (
    section?.fields.some((f) => {
      const text =
        f.kind === "yaml" ? sectionText(source, f.key) : JSON.stringify(fieldValue(source, f.path) ?? "");
      return mask(text) !== text;
    }) ?? false
  );
}

/**
 * Changed lines that widen what QAJitsu reaches or runs (REQ-WEB-13/AC3): a new host, a new command, another
 * credential reference. The preview names them so a person sees the widening, not just a diff line.
 */
export function wideningNotes(diff: readonly DiffLine[]): string[] {
  const added = diff.filter((l) => l.op === "+").map((l) => l.text);
  const notes: string[] = [];
  if (added.some((l) => /\b(base_url|url|host|endpoint)\s*:/.test(l)))
    notes.push("Sends requests (with credentials, ticket text or code) to a new or changed host.");
  if (added.some((l) => /\binsecure_http\s*:\s*true\b/.test(l)))
    notes.push(
      "Allows plain http to another machine (insecure_http): its key, tickets and code travel unencrypted.",
    );
  if (added.some((l) => /\b(command|script|run)\s*:/.test(l))) notes.push("Runs a new or changed command.");
  if (added.some((l) => /\b(api_key|token|password|private_key|email)\s*:/.test(l)))
    notes.push("Uses another credential reference.");
  return notes;
}

/**
 * Checks a configuration with the CLI's own schema.
 *
 * @returns the problems, none when it loads as `qj` would load it
 */
export function validateSettings(text: string, file: string): string[] {
  try {
    parseProjectConfig(parse(text) as unknown, file);
    return [];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return message.split("\n").filter((l) => l.trim() !== "");
  }
}

/** One line of a diff: kept, added or removed. */
export interface DiffLine {
  readonly op: " " | "+" | "-";
  readonly text: string;
}

/**
 * The lines that change between two texts, with up to three lines around each change; `…` stands for the rest.
 *
 * @returns no lines when the texts are the same
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  // Common prefix and suffix first: a section's edit leaves the rest of the file the same.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail += 1;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  if (midA.length === 0 && midB.length === 0) return [];
  // LCS of the changed middle, in one flat table.
  const width = midB.length + 1;
  const lcs = new Array<number>((midA.length + 1) * width).fill(0);
  const at = (i: number, j: number): number => lcs[i * width + j] ?? 0;
  for (let i = midA.length - 1; i >= 0; i -= 1)
    for (let j = midB.length - 1; j >= 0; j -= 1)
      lcs[i * width + j] = midA[i] === midB[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < midA.length || j < midB.length) {
    if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
      middle.push({ op: " ", text: midA[i] ?? "" });
      i += 1;
      j += 1;
    } else if (i < midA.length && (j >= midB.length || at(i + 1, j) >= at(i, j + 1))) {
      middle.push({ op: "-", text: midA[i] ?? "" });
      i += 1;
    } else {
      middle.push({ op: "+", text: midB[j] ?? "" });
      j += 1;
    }
  }
  const lead = a.slice(Math.max(0, head - 3), head).map((text) => ({ op: " " as const, text }));
  const trail = a.slice(a.length - tail, a.length - tail + 3).map((text) => ({ op: " " as const, text }));
  return [
    ...(head > 3 ? [{ op: " " as const, text: "…" }] : []),
    ...lead,
    ...middle,
    ...trail,
    ...(tail > 3 ? [{ op: " " as const, text: "…" }] : []),
  ];
}

/** SHA-256 of a file's text: a save names the version it was previewed from. */
export const textHash = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The project's configuration file, or undefined for an unknown project. */
export async function settingsFile(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  slug: string,
): Promise<string | undefined> {
  const record = (await listProjects(qajitsuHome(env, userHome))).find((p) => p.slug === slug);
  return record === undefined ? undefined : join(record.qa_dir, "qa.project.yaml");
}

/**
 * Reads the configuration without following a link.
 *
 * @returns its text and mode, or undefined when it is missing or not a regular file
 */
export async function readSettings(
  file: string,
): Promise<{ readonly text: string; readonly mode: number } | undefined> {
  const handle = await open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const info = await handle.stat();
    return info.isFile() ? { text: await handle.readFile("utf8"), mode: info.mode & 0o777 } : undefined;
  } finally {
    await handle.close();
  }
}

/** Writes the configuration atomically with its mode. */
export async function writeSettings(file: string, text: string, mode: number): Promise<void> {
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, text, { mode, flag: "wx" });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
