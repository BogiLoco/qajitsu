import {
  moneyText,
  type CostCompare,
  type CostPeriod,
  type CostReport,
  type CostRow,
  type TicketCost,
} from "./cost.js";
import { esc, page } from "./pages.js";

const seg = (s: string): string => encodeURIComponent(s);

const runLinks = (slug: string, runs: readonly string[]): string =>
  runs
    .slice(0, 5)
    .map((r) => {
      const [ticket = "", run = ""] = r.split("/");
      return `<a href="/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(run)}">${esc(run)}</a>`;
    })
    .join(" ") + (runs.length > 5 ? ` <span class="muted">+${String(runs.length - 5)}</span>` : "");

const table = (
  slug: string,
  title: string,
  rows: readonly CostRow[],
  keyCell: (r: CostRow) => string = (r) => esc(r.key),
): string =>
  `<h2>${esc(title)}</h2>${
    rows.length === 0
      ? `<p class="muted">Nothing in this period.</p>`
      : `<table><thead><tr><th></th><th>Cost</th><th>Tokens</th><th>Calls</th><th>Runs</th></tr></thead><tbody>${rows
          .map(
            (r) =>
              `<tr><td>${keyCell(r)}</td><td>${esc(moneyText(r))}</td><td>${esc(String(r.tokens))}</td><td>${esc(String(Math.round(r.calls * 100) / 100))}</td><td>${runLinks(slug, r.runs)}</td></tr>`,
          )
          .join("")}</tbody></table>`
  }`;

/** The filters of the cost view (REQ-WEB-11/AC4). */
export interface CostFilters {
  readonly model?: string | undefined;
  readonly label?: string | undefined;
  readonly component?: string | undefined;
  readonly release?: string | undefined;
}

type CostState = { readonly period: CostPeriod; readonly by: CostCompare } & CostFilters;

/** The query of a cost view address: the current state with a change. */
const costQuery = (state: CostState, change: Partial<CostState>): string => {
  const next: Record<string, string | undefined> = { ...state, ...change };
  return `?${Object.entries(next)
    .flatMap(([k, v]) => (v === undefined ? [] : [`${k}=${seg(v)}`]))
    .join("&")}`;
};

/**
 * The project's cost view (REQ-WEB-11): this month against its budget, the period's totals, the tickets and cases from
 * the most to the least expensive, the cost per model, role and stage, and the same spending compared over the last
 * weeks, months or releases; filtered by model, label, component and release, and exported with the same filters.
 * Only describes: nothing here changes a status, a plan or a budget.
 *
 * @param slug - The project.
 * @param report - The computed report.
 * @param options - The period, comparison and filters shown, and the values each filter offers.
 */
export function costPage(
  slug: string,
  report: CostReport,
  options: {
    readonly period: CostPeriod;
    readonly compare: CostCompare;
    readonly trend: readonly CostRow[];
    /** True when labels and components were read for the newest runs only. */
    readonly truncated?: boolean;
    readonly filters: CostFilters;
    readonly models: readonly string[];
    readonly labels: readonly string[];
    readonly components: readonly string[];
    readonly releases: readonly string[];
  },
): string {
  const state: CostState = { period: options.period, by: options.compare, ...options.filters };
  const href = (change: Partial<CostState>, path = "cost"): string =>
    `/p/${seg(slug)}/${path}${esc(costQuery(state, change))}`;
  const choice = (key: keyof CostState, values: readonly string[], all?: string): string =>
    [
      ...(all === undefined
        ? []
        : [
            state[key] === undefined
              ? `<strong>${esc(all)}</strong>`
              : `<a href="${href({ [key]: undefined })}">${esc(all)}</a>`,
          ]),
      ...values.map((v) =>
        v === state[key] ? `<strong>${esc(v)}</strong>` : `<a href="${href({ [key]: v })}">${esc(v)}</a>`,
      ),
    ].join(" · ");
  const filterLine = (
    name: string,
    key: keyof CostFilters,
    values: readonly string[],
    all: string,
  ): string => (values.length === 0 ? "" : `<p>${esc(name)}: ${choice(key, values, all)}</p>`);
  const budget =
    report.month.limitUsd === undefined
      ? `<p>This month (${esc(report.month.name)}): ${esc(moneyText(report.month))}; the project has no monthly cost limit (budget.month.max_cost_usd).</p>`
      : `<p>This month (${esc(report.month.name)}): ${esc(moneyText(report.month))} of $${esc(report.month.limitUsd.toFixed(2))}${
          report.month.unpricedCalls === 0 && report.month.limitUsd > 0
            ? ` (${esc(String(Math.round((report.month.costUsd / report.month.limitUsd) * 100)))}%)`
            : ""
        }.</p>`;
  const totals = `<p>${esc(report.period.label)}: ${esc(moneyText(report.total))}, ${esc(String(report.total.tokens))} tokens, ${esc(String(report.total.calls))} model calls, ${esc(String(Math.round(report.total.activeMs / 60000)))} active minutes.</p>`;
  const exports = `<p>Export: <a href="${href({}, "cost.csv")}">CSV</a> · <a href="${href({}, "cost.xlsx")}">XLSX</a></p>`;
  const compareTitle =
    options.compare === "week" ? "Last weeks" : options.compare === "month" ? "Last months" : "Releases";
  const compare = `<p>Compare: ${choice("by", ["week", "month", "release"])}</p>${
    options.compare === "release" && options.trend.length === 0
      ? `<h2>Releases</h2><p class="muted">No release recorded yet: qj release &lt;fixVersion&gt; records its tickets.</p>`
      : table(slug, compareTitle, options.trend)
  }`;
  return page(
    `${slug} · cost`,
    [
      [slug, `/p/${seg(slug)}`],
      ["cost", `/p/${seg(slug)}/cost`],
    ],
    `<p class="muted">Computed from the project's spend ledger; a paid call without a price makes a cost unknown, never zero. Labels and components are the ticket's as each run saw it; a release's tickets are those qj release found. This month against the budget counts the whole project. Changing a budget is a settings change.</p>${budget}<p>Period: ${choice("period", ["week", "month", "all"])}</p>${filterLine("Model", "model", options.models, "all models")}${filterLine("Label", "label", options.labels, "all labels")}${filterLine("Component", "component", options.components, "all components")}${filterLine("Release", "release", options.releases, "all releases")}${
      options.truncated === true
        ? `<p class="muted">Labels and components were read for the newest runs only; a filter by label or component leaves older runs out.</p>`
        : ""
    }${totals}${exports}${compare}${table(
      slug,
      "Tickets",
      report.tickets,
      (r) => `<a href="/p/${seg(slug)}/cost/t/${seg(r.key)}">${esc(r.key)}</a>`,
    )}${table(slug, "Test cases", report.cases)}${table(slug, "Models", report.models)}${table(slug, "Roles", report.roles)}${table(slug, "Stages", report.stages)}`,
  );
}

/**
 * What made a ticket cost what it did (REQ-WEB-11/AC2).
 *
 * @param slug - The project.
 * @param cost - The ticket's computed breakdown.
 */
export function ticketCostPage(slug: string, cost: TicketCost): string {
  const parts = cost.parts
    .map(
      (p) =>
        `<tr><td>${esc(p.stage)}</td><td>${esc(p.role)}</td><td>${esc(p.models.join(", "))}</td><td>${esc(moneyText(p))}</td><td>${esc(String(p.tokens))}</td><td>${esc(String(p.calls))}</td><td>${runLinks(slug, p.runs)}</td></tr>`,
    )
    .join("");
  return page(
    `${slug} · ${cost.ticket} · cost`,
    [
      [slug, `/p/${seg(slug)}`],
      ["cost", `/p/${seg(slug)}/cost`],
    ],
    `<p>${esc(moneyText(cost.total))}, ${esc(String(cost.total.tokens))} tokens, ${esc(String(cost.runs.length))} run${cost.runs.length === 1 ? "" : "s"} (${runLinks(slug, cost.runs)}), ${esc(String(cost.healingCalls))} healing call${cost.healingCalls === 1 ? "" : "s"}.</p><h2>By stage and role</h2><table><thead><tr><th>Stage</th><th>Role</th><th>Models</th><th>Cost</th><th>Tokens</th><th>Calls</th><th>Runs</th></tr></thead><tbody>${parts}</tbody></table>${table(slug, "By case", cost.cases)}<p class="muted">Work shared by the ticket (analysis, plan) belongs to no case; an auditor's review is split equally between the cases it reviewed.</p>`,
  );
}
