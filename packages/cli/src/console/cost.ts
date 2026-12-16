import { monthOf, type SpendEntry } from "@qajitsu/core";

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

const rows = (groups: Map<string, Acc>): CostRow[] =>
  [...groups.entries()]
    .map(([key, g]) => ({
      key,
      costUsd: round(g.costUsd),
      unpricedCalls: g.unpricedCalls,
      tokens: Math.round(g.tokens),
      calls: round(g.calls),
      runs: [...g.runs].sort(),
    }))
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
  },
): CostReport {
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
    if (e.kind === "model" && options.model !== undefined && e.model !== options.model) continue;
    if (e.kind === "model" && monthOf(new Date(e.ts), options.timeZone) === thisMonth) add(month, e);
    if (!inPeriod(e)) continue;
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
  const text = typeof v === "number" ? String(v) : /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${text.replace(/"/g, '""')}"`;
};

/**
 * The report as rows (REQ-WEB-11/AC4): a header, then one row per row of every breakdown, the same numbers as the page;
 * an unknown cost is `unknown`.
 */
export function costTable(report: CostReport): (string | number)[][] {
  const out: (string | number)[][] = [
    ["breakdown", "key", "cost_usd", "unpriced_calls", "tokens", "calls", "runs"],
  ];
  for (const [name, list] of [
    ["ticket", report.tickets],
    ["case", report.cases],
    ["model", report.models],
    ["role", report.roles],
    ["stage", report.stages],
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
export function costCsv(report: CostReport): string {
  return `${costTable(report)
    .map((row) => row.map(cell).join(","))
    .join("\r\n")}\r\n`;
}

/** Money as text: `$1.23`, or `unknown (at least $1.23, 2 calls without a price)`. */
export const moneyText = (m: Money): string =>
  m.unpricedCalls > 0
    ? `unknown (at least $${m.costUsd.toFixed(2)}, ${String(m.unpricedCalls)} call${m.unpricedCalls === 1 ? "" : "s"} without a price)`
    : `$${m.costUsd.toFixed(m.costUsd > 0 && m.costUsd < 0.01 ? 4 : 2)}`;
