import { moneyText, type CostPeriod, type CostReport, type CostRow, type TicketCost } from "./cost.js";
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

/**
 * The project's cost view (REQ-WEB-11): this month against its budget, the period's totals, the tickets and cases from
 * the most to the least expensive, and the cost per model, role and stage. Only describes: nothing here changes a
 * status, a plan or a budget.
 *
 * @param slug - The project.
 * @param report - The computed report.
 * @param options - The period and model shown, and every model of the ledger.
 */
export function costPage(
  slug: string,
  report: CostReport,
  options: {
    readonly period: CostPeriod;
    readonly model?: string | undefined;
    readonly models: readonly string[];
  },
): string {
  const q = (period: CostPeriod, model = options.model): string =>
    `?period=${period}${model === undefined ? "" : `&model=${seg(model)}`}`;
  const periods = (["week", "month", "all"] as const)
    .map((p) =>
      p === options.period
        ? `<strong>${esc(p)}</strong>`
        : `<a href="/p/${seg(slug)}/cost${q(p)}">${esc(p)}</a>`,
    )
    .join(" · ");
  const models = [
    options.model === undefined
      ? "<strong>all models</strong>"
      : `<a href="/p/${seg(slug)}/cost?period=${options.period}">all models</a>`,
    ...options.models.map((m) =>
      m === options.model
        ? `<strong>${esc(m)}</strong>`
        : `<a href="/p/${seg(slug)}/cost${q(options.period, m)}">${esc(m)}</a>`,
    ),
  ].join(" · ");
  const budget =
    report.month.limitUsd === undefined
      ? `<p>This month (${esc(report.month.name)}): ${esc(moneyText(report.month))}; the project has no monthly cost limit (budget.month.max_cost_usd).</p>`
      : `<p>This month (${esc(report.month.name)}): ${esc(moneyText(report.month))} of $${esc(report.month.limitUsd.toFixed(2))}${
          report.month.unpricedCalls === 0 && report.month.limitUsd > 0
            ? ` (${esc(String(Math.round((report.month.costUsd / report.month.limitUsd) * 100)))}%)`
            : ""
        }.</p>`;
  const totals = `<p>${esc(report.period.label)}: ${esc(moneyText(report.total))}, ${esc(String(report.total.tokens))} tokens, ${esc(String(report.total.calls))} model calls, ${esc(String(Math.round(report.total.activeMs / 60000)))} active minutes.</p>`;
  const exports = `<p>Export: <a href="/p/${seg(slug)}/cost.csv${q(options.period)}">CSV</a> · <a href="/p/${seg(slug)}/cost.xlsx${q(options.period)}">XLSX</a></p>`;
  return page(
    `${slug} · cost`,
    [[slug, `/p/${seg(slug)}`]],
    `<p class="muted">Computed from the project's spend ledger; a paid call without a price makes a cost unknown, never zero. Changing a budget is a settings change.</p>${budget}<p>Period: ${periods}</p><p>Model: ${models}</p>${totals}${exports}${table(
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
