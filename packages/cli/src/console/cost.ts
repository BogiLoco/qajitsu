import { realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { monthOf, RunIdSchema, TicketKeySchema, TicketSnapshotSchema, type SpendEntry } from "@qajitsu/core";
import { readJsonNoFollow } from "../private-file.js";

/** Money of a group: what the priced calls cost, and how many paid calls had no price (then the total is unknown). */
export interface Money {
  readonly costUsd: number;
  readonly unpricedCalls: number;
}

/** One row of a ranking or breakdown. */
export interface CostRow extends Money {
  readonly key: string;
  readonly tokens: number;
  readonly calls: number;
  /** The runs behind the row (REQ-WEB-11/AC3): `<ticket>/<run>`. */
  readonly runs: readonly string[];
}

/** The project's spending for a period (REQ-WEB-11/AC1+AC3): every number computed here from the ledger. */
export interface CostReport {
  readonly period: { readonly from?: string; readonly to?: string; readonly label: string };
  readonly total: Money & { readonly tokens: number; readonly activeMs: number; readonly calls: number };
  /** This calendar month against the budget, when the project has a monthly cost limit. */
  readonly month: Money & { readonly name: string; readonly limitUsd?: number };
  readonly tickets: readonly CostRow[];
  readonly cases: readonly CostRow[];
  readonly models: readonly CostRow[];
  readonly roles: readonly CostRow[];
  readonly stages: readonly CostRow[];
}

/** What made a ticket cost what it did (REQ-WEB-11/AC2). */
export interface TicketCost {
  readonly ticket: string;
  readonly total: Money & { readonly tokens: number };
  /** Distinct runs: more than one means re-runs or new versions of the ticket. */
  readonly runs: readonly string[];
  /** Calls of the healer role: healing rounds. */
  readonly healingCalls: number;
  /** Per stage and role: shared work (analysis, plan) has no case. */
  readonly parts: readonly (CostRow & {
    readonly stage: string;
    readonly role: string;
    readonly models: readonly string[];
  })[];
  /** Per case: writing, healing and auditing (an apportioned review split equally between its cases). */
  readonly cases: readonly CostRow[];
}

interface Acc {
  costUsd: number;
  unpricedCalls: number;
  tokens: number;
  calls: number;
  runs: Set<string>;
}
const acc = (): Acc => ({ costUsd: 0, unpricedCalls: 0, tokens: 0, calls: 0, runs: new Set() });
const round = (n: number): number => Math.round(n * 1e6) / 1e6;
type ModelEntry = Extract<SpendEntry, { kind: "model" }>;
const tokensOf = (e: ModelEntry): number => e.inputTokens + e.cachedInputTokens + e.outputTokens;

/** Adds a share of a call to a group. */
function add(group: Acc, e: ModelEntry, share = 1): void {
  group.calls += share;
  group.tokens += tokensOf(e) * share;
  if (e.costUsd === null) group.unpricedCalls += 1;
  else group.costUsd += e.costUsd * share;
  group.runs.add(`${e.ticket}/${e.runId}`);
}

const rowOf = (key: string, g: Acc): CostRow => ({
  key,
  costUsd: round(g.costUsd),
  unpricedCalls: g.unpricedCalls,
  tokens: Math.round(g.tokens),
  calls: round(g.calls),
  runs: [...g.runs].sort(),
});

const rows = (groups: Map<string, Acc>): CostRow[] =>
  [...groups.entries()]
    .map(([key, g]) => rowOf(key, g))
    // The most expensive first; an unknown cost never ranks as cheap.
    .sort((a, b) => b.unpricedCalls - a.unpricedCalls || b.costUsd - a.costUsd || a.key.localeCompare(b.key));

const groupOf = (map: Map<string, Acc>, key: string): Acc => {
  let g = map.get(key);
  if (!g) {
    g = acc();
    map.set(key, g);
  }
  return g;
};

/** Each case of a call with its share: an apportioned call, or one made for several cases, is split equally. */
const caseShares = (e: ModelEntry): [string, number][] =>
  e.caseIds.map((c) => [c, 1 / e.caseIds.length] as [string, number]);

/** A period of the view: a calendar week or month ending now, or everything. */
export type CostPeriod = "week" | "month" | "all";

/** How the view is compared over time: the last weeks, the last calendar months, or the recorded releases. */
export type CostCompare = "week" | "month" | "release";

/** The labels and components of the ticket a run worked on, from the run's frozen ticket snapshot. */
export interface RunTags {
  readonly labels: readonly string[];
  readonly components: readonly string[];
}

/** A release: its name and the tickets `qj release` found for it. */
export interface CostRelease {
  readonly name: string;
  readonly tickets: readonly string[];
}

/**
 * What the view counts (REQ-WEB-11/AC4): one model, the runs of tickets with a label or a component, the tickets of a
 * release. A run without a ticket snapshot has no labels or components, so it never matches those filters.
 */
export interface CostFilter {
  readonly model?: string | undefined;
  readonly label?: string | undefined;
  readonly component?: string | undefined;
  readonly release?: CostRelease | undefined;
  /** Tags per run, keyed `<ticket>/<run>`. */
  readonly tags?: ReadonlyMap<string, RunTags> | undefined;
}

/**
 * The labels and components of every run in the ledger (REQ-WEB-11/AC4), from `<ticket>/<run>/ticket/ticket.json`:
 * the ticket as the run saw it. A run whose snapshot is missing, not a regular file or invalid has no tags.
 *
 * @param root - The project's runs folder.
 * @param entries - The ledger.
 */
export async function readRunTags(
  root: string,
  entries: readonly SpendEntry[],
  options: { readonly maxRuns?: number } = {},
): Promise<{ readonly tags: Map<string, RunTags>; readonly truncated: boolean }> {
  const tags = new Map<string, RunTags>();
  // The newest runs first: the ledger is appended in time order.
  const runs = [...new Set(entries.map((e) => `${e.ticket}/${e.runId}`).reverse())];
  const max = options.maxRuns ?? MAX_TAGGED_RUNS;
  const top = await realpath(root).catch(() => undefined);
  if (top === undefined) return { tags, truncated: false };
  for (const key of runs.slice(0, max)) {
    const [ticket = "", runId = ""] = key.split("/");
    if (!TicketKeySchema.safeParse(ticket).success || !RunIdSchema.safeParse(runId).success) continue;
    const cached = TAGS_CACHE.get(`${top}\u0000${key}`);
    if (cached !== undefined) {
      tags.set(key, cached);
      continue;
    }
    // The snapshot's folder must resolve inside the runs folder: a link that leads out of it is not followed.
    const dir = await realpath(join(root, ticket, runId, "ticket")).catch(() => undefined);
    if (!dir?.startsWith(`${top}${sep}`)) continue;
    const t = TicketSnapshotSchema.safeParse(
      await readJsonNoFollow(join(dir, "ticket.json"), MAX_SNAPSHOT_BYTES),
    );
    if (!t.success) continue;
    const value: RunTags = {
      labels: t.data.labels.filter((l) => l.length <= 200).slice(0, 50),
      components: t.data.components.filter((c) => c.length <= 200).slice(0, 50),
    };
    // A run's snapshot is frozen: once read it never changes.
    if (TAGS_CACHE.size >= MAX_TAGGED_RUNS * 4) TAGS_CACHE.clear();
    TAGS_CACHE.set(`${top}\u0000${key}`, value);
    tags.set(key, value);
  }
  return { tags, truncated: runs.length > max };
}

/** The most runs whose labels and components one view reads (the newest). */
const MAX_TAGGED_RUNS = 2000;
/** The largest ticket snapshot read for its labels and components. */
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const TAGS_CACHE = new Map<string, RunTags>();

/** Whether an entry is counted under a filter. */
export function matchesFilter(e: SpendEntry, filter: CostFilter): boolean {
  if (filter.model !== undefined && (e.kind !== "model" || e.model !== filter.model)) return false;
  if (filter.release !== undefined && !filter.release.tickets.includes(e.ticket)) return false;
  if (filter.label === undefined && filter.component === undefined) return true;
  const tags = filter.tags?.get(`${e.ticket}/${e.runId}`);
  if (tags === undefined) return false;
  if (filter.label !== undefined && !tags.labels.includes(filter.label)) return false;
  return filter.component === undefined || tags.components.includes(filter.component);
}

/**
 * The project's spending (REQ-WEB-11/AC1+AC3+AC4): totals of the period, this month against its budget, the tickets
 * and cases from the most to the least expensive, and the cost per model, role and stage. A paid call without a price
 * makes its group's cost unknown (counted, never as zero).
 *
 * @param entries - The project's ledger.
 * @param options - The period, the clock, the budget's time zone and monthly limit, and a model to filter by.
 */
export function costReport(
  entries: readonly SpendEntry[],
  options: {
    readonly period: CostPeriod;
    readonly now: Date;
    readonly timeZone: string;
    readonly monthLimitUsd?: number | undefined;
    readonly model?: string | undefined;
    /** Label, component and release filters; the month against the budget always counts the whole project. */
    readonly filter?: CostFilter | undefined;
  },
): CostReport {
  const filter: CostFilter = {
    ...options.filter,
    ...(options.model === undefined ? {} : { model: options.model }),
  };
  const thisMonth = monthOf(options.now, options.timeZone);
  const from = options.period === "week" ? new Date(options.now.getTime() - 7 * 24 * 3600 * 1000) : undefined;
  const inPeriod = (e: SpendEntry): boolean =>
    options.period === "all"
      ? true
      : options.period === "month"
        ? monthOf(new Date(e.ts), options.timeZone) === thisMonth
        : new Date(e.ts).getTime() >= (from?.getTime() ?? 0);
  const total = acc();
  let activeMs = 0;
  const month = acc();
  const tickets = new Map<string, Acc>();
  const cases = new Map<string, Acc>();
  const models = new Map<string, Acc>();
  const roles = new Map<string, Acc>();
  const stages = new Map<string, Acc>();
  for (const e of entries) {
    if (e.kind === "model" && monthOf(new Date(e.ts), options.timeZone) === thisMonth) add(month, e);
    if (!inPeriod(e)) continue;
    // Active time belongs to no model: a model filter keeps it, the other filters count it by ticket and run.
    if (!matchesFilter(e, e.kind === "runtime" ? { ...filter, model: undefined } : filter)) continue;
    if (e.kind === "runtime") {
      activeMs += e.activeMs;
      continue;
    }
    add(total, e);
    add(groupOf(tickets, e.ticket), e);
    for (const [c, share] of caseShares(e)) add(groupOf(cases, `${e.ticket} ${c}`), e, share);
    add(groupOf(models, e.model), e);
    add(groupOf(roles, e.role), e);
    add(groupOf(stages, e.stage), e);
  }
  return {
    period: {
      ...(from ? { from: from.toISOString() } : {}),
      ...(options.period === "all" ? {} : { to: options.now.toISOString() }),
      label:
        options.period === "week" ? "the last 7 days" : options.period === "month" ? thisMonth : "all time",
    },
    total: {
      costUsd: round(total.costUsd),
      unpricedCalls: total.unpricedCalls,
      tokens: total.tokens,
      activeMs,
      calls: total.calls,
    },
    month: {
      name: thisMonth,
      costUsd: round(month.costUsd),
      unpricedCalls: month.unpricedCalls,
      ...(options.monthLimitUsd === undefined ? {} : { limitUsd: options.monthLimitUsd }),
    },
    tickets: rows(tickets),
    cases: rows(cases),
    models: rows(models),
    roles: rows(roles),
    stages: rows(stages),
  };
}

const DAY_MS = 24 * 3600 * 1000;

/** The month before `month` (`YYYY-MM`). */
const previousMonth = (month: string): string => {
  const [y = 0, m = 1] = month.split("-").map(Number);
  return m === 1 ? `${String(y - 1)}-12` : `${String(y)}-${String(m - 1).padStart(2, "0")}`;
};

/**
 * The view over time (REQ-WEB-11/AC4): the same filtered spending in each of the last `count` weeks (7-day windows
 * ending now, named by their first day) or calendar months in the budget's time zone, the newest first. A period
 * with an unpriced call is unknown, never zero.
 *
 * @param entries - The project's ledger.
 * @param options - Weeks or months, how many, the clock, the time zone and the filter.
 */
export function costTrend(
  entries: readonly SpendEntry[],
  options: {
    readonly by: "week" | "month";
    readonly count: number;
    readonly now: Date;
    readonly timeZone: string;
    readonly filter?: CostFilter | undefined;
  },
): CostRow[] {
  const keys: string[] = [];
  if (options.by === "month") {
    let m = monthOf(options.now, options.timeZone);
    for (let i = 0; i < options.count; i += 1) {
      keys.push(m);
      m = previousMonth(m);
    }
  } else
    for (let i = 0; i < options.count; i += 1)
      keys.push(new Date(options.now.getTime() - (i + 1) * 7 * DAY_MS).toISOString().slice(0, 10));
  const groups = new Map(keys.map((k) => [k, acc()]));
  const keyOf = (e: SpendEntry): string | undefined => {
    if (options.by === "month") return monthOf(new Date(e.ts), options.timeZone);
    const age = options.now.getTime() - new Date(e.ts).getTime();
    if (age < 0) return undefined;
    return keys[Math.floor(age / (7 * DAY_MS))];
  };
  for (const e of entries) {
    if (e.kind !== "model" || !matchesFilter(e, options.filter ?? {})) continue;
    const key = keyOf(e);
    const g = key === undefined ? undefined : groups.get(key);
    if (g !== undefined) add(g, e);
  }
  return keys.map((key) => rowOf(key, groups.get(key) ?? acc()));
}

/**
 * The view per release (REQ-WEB-11/AC4): the filtered spending on each release's tickets, in the order given.
 *
 * @param entries - The project's ledger.
 * @param releases - The releases and their tickets.
 * @param filter - Model, label and component filters (a release filter is ignored here).
 */
export function releaseCost(
  entries: readonly SpendEntry[],
  releases: readonly CostRelease[],
  filter: CostFilter = {},
): CostRow[] {
  return releases.map((r) => {
    const g = acc();
    for (const e of entries) if (e.kind === "model" && matchesFilter(e, { ...filter, release: r })) add(g, e);
    return rowOf(r.name, g);
  });
}

/**
 * What made a ticket cost what it did (REQ-WEB-11/AC2): per stage and role with tokens, models and price, per case,
 * the healing calls and the runs.
 *
 * @param entries - The project's ledger.
 * @param ticket - The ticket.
 */
export function ticketCost(entries: readonly SpendEntry[], ticket: string): TicketCost {
  const total = acc();
  const parts = new Map<string, Acc & { models: Set<string> }>();
  const cases = new Map<string, Acc>();
  let healingCalls = 0;
  for (const e of entries) {
    if (e.ticket !== ticket || e.kind !== "model") continue;
    add(total, e);
    const key = `${e.stage}\u0000${e.role}`;
    let part = parts.get(key);
    if (!part) {
      part = { ...acc(), models: new Set() };
      parts.set(key, part);
    }
    add(part, e);
    part.models.add(e.model);
    if (e.role === "healer") healingCalls += 1;
    for (const [c, share] of caseShares(e)) add(groupOf(cases, c), e, share);
  }
  return {
    ticket,
    total: { costUsd: round(total.costUsd), unpricedCalls: total.unpricedCalls, tokens: total.tokens },
    runs: [...total.runs].sort(),
    healingCalls,
    parts: [...parts.entries()].map(([key, g]) => {
      const [stage = "", role = ""] = key.split("\u0000");
      return {
        key,
        stage,
        role,
        models: [...g.models].sort(),
        costUsd: round(g.costUsd),
        unpricedCalls: g.unpricedCalls,
        tokens: g.tokens,
        calls: g.calls,
        runs: [...g.runs].sort(),
      };
    }),
    cases: rows(cases),
  };
}

/** A cell of a CSV file: quoted, and never read as a formula by a spreadsheet. */
const cell = (v: string | number): string => {
  const text =
    typeof v === "number" ? String(v) : /^\s*[=+\-@\uff1d\uff0b\uff0d\uff20]|^[\t\r\n]/.test(v) ? `'${v}` : v;
  return `"${text.replace(/"/g, '""')}"`;
};

/**
 * The report as rows (REQ-WEB-11/AC4): a header, then one row per row of every breakdown, the same numbers as the page;
 * an unknown cost is `unknown`.
 */
export function costTable(
  report: CostReport,
  over: { readonly trend?: { readonly by: string; readonly rows: readonly CostRow[] } } = {},
): (string | number)[][] {
  const out: (string | number)[][] = [
    ["breakdown", "key", "cost_usd", "unpriced_calls", "tokens", "calls", "runs"],
  ];
  for (const [name, list] of [
    ["ticket", report.tickets],
    ["case", report.cases],
    ["model", report.models],
    ["role", report.roles],
    ["stage", report.stages],
    ...(over.trend === undefined ? [] : [[over.trend.by, over.trend.rows] as const]),
  ] as const)
    for (const r of list)
      out.push([
        name,
        r.key,
        r.unpricedCalls > 0 ? "unknown" : r.costUsd,
        r.unpricedCalls,
        r.tokens,
        r.calls,
        r.runs.join(" "),
      ]);
  return out;
}

/** The report as CSV (REQ-WEB-11/AC4): {@link costTable} with every cell quoted, never read as a formula. */
export function costCsv(report: CostReport, over: Parameters<typeof costTable>[1] = {}): string {
  return `${costTable(report, over)
    .map((row) => row.map(cell).join(","))
    .join("\r\n")}\r\n`;
}

/** Money as text: `$1.23`, or `unknown (at least $1.23, 2 calls without a price)`. */
export const moneyText = (m: Money): string =>
  m.unpricedCalls > 0
    ? `unknown (at least $${m.costUsd.toFixed(2)}, ${String(m.unpricedCalls)} call${m.unpricedCalls === 1 ? "" : "s"} without a price)`
    : `$${m.costUsd.toFixed(m.costUsd > 0 && m.costUsd < 0.01 ? 4 : 2)}`;
