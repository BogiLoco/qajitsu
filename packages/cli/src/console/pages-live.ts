import type { LiveProgress } from "./live.js";
import { esc, page } from "./pages.js";

const seg = (s: string): string => encodeURIComponent(s);

/**
 * A run's live view (REQ-WEB-05/AC1+AC4+AC5, REQ-OBS-09, ADR-0020): every case with its state, the step running now,
 * its outcome (labelled preliminary until the run computed its statuses) and the latest screenshot; a details panel,
 * closed by default. The console's script follows the run's event stream and changes the page as text; without it the
 * page refreshes itself. Watching changes nothing in the run.
 *
 * @param slug - The project.
 * @param ticket - The ticket key.
 * @param runId - The run.
 * @param p - The progress, computed by code from the run's journal and verdict.
 */
export function livePage(slug: string, ticket: string, runId: string, p: LiveProgress): string {
  const base = `/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(runId)}`;
  const outcome = (c: LiveProgress["cases"][number]): string =>
    c.status ?? (c.preliminary === undefined ? "" : `preliminary: ${c.preliminary}`);
  const rows = p.cases
    .map(
      (c) =>
        `<tr data-case="${esc(c.id)}"><td>${esc(c.id)}</td><td>${esc(c.title)}</td><td data-col="state">${esc(
          c.state + (c.attempt === undefined ? "" : ` (attempt ${String(c.attempt)})`),
        )}</td><td data-col="step">${esc(c.step ? `${c.step.id}: ${c.step.action}` : "")}</td><td data-col="outcome">${esc(
          outcome(c),
        )}</td><td>${
          c.type === "api"
            ? ""
            : `<img alt="screen of ${esc(c.id)}" width="240" data-src="${base}/live/${seg(c.id)}.png" data-frame="${base}/live/${seg(c.id)}.frame.png" src="${base}/live/${seg(c.id)}${c.live ? ".frame" : ""}.png"${c.live || c.screenshot ? "" : " hidden"}><br><span class="muted" data-col="screen">${c.live ? "live" : c.screenshot ? "latest screenshot" : ""}</span>`
        }</td></tr>`,
    )
    .join("");
  const moving = p.state === "running" || p.state === "not started";
  const body = `<section id="live" data-events="${base}/live/events">
<p>Run <strong data-live="state">${esc(p.state)}</strong> · <span data-live="elapsed">${esc(String(Math.round(p.elapsedMs / 1000)))} s</span> <span class="muted" data-live="quiet"></span></p>
<p class="muted">Outcomes are preliminary while the run runs; statuses appear when the run has computed them. Watching changes nothing in the run.</p>
<table><tr><th>Case</th><th>Title</th><th>State</th><th>Step</th><th>Outcome</th><th>Screen</th></tr>${rows}</table>
<details><summary>Details</summary><p>Last event: <span data-live="last">${esc(
    p.lastEvent ? `${p.lastEvent.event} at ${p.lastEvent.at}` : "–",
  )}</span></p><p><a href="${base}">The run's files and results</a></p></details>
</section>`;
  return page(
    `${ticket} · ${runId} · live`,
    [
      [slug, `/p/${seg(slug)}`],
      [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
      [runId, base],
    ],
    body,
    moving
      ? `<noscript><meta http-equiv="refresh" content="3"></noscript><script src="/assets/live.js" defer></script>`
      : "",
  );
}
