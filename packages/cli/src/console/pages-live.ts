import type { LiveView } from "./live.js";
import type { StepControl } from "@qajitsu/core";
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
export function livePage(
  slug: string,
  ticket: string,
  runId: string,
  p: LiveView,
  controls?: { readonly csrf: string; readonly control: StepControl },
): string {
  const base = `/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(runId)}`;
  const outcome = (c: LiveView["cases"][number]): string =>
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
  // REQ-WEB-05/AC7: step controls while the run runs; a run of one case reads them before every step.
  const button = (action: string, label: string, extra = "") =>
    `<form method="post" action="${base}/step"><input type="hidden" name="csrf" value="${esc(controls?.csrf ?? "")}"><input type="hidden" name="action" value="${action}">${extra}<button type="submit">${esc(label)}</button></form>`;
  const stepControls =
    controls === undefined || !moving
      ? ""
      : `<section class="question"><h2>Steps</h2><p class="muted">The run holds before its next step (a run of one case) or its next case (several cases), takes one more, or waits between them. ${
          controls.control.paused ? "Paused." : "Running."
        } Pace: ${esc(String(controls.control.paceMs))} ms.</p>${
          controls.control.paused
            ? `${button("resume", "Resume")}${button("next", "Next step")}`
            : button("pause", "Pause")
        }${button(
          "pace",
          "Set pace",
          `<label>Pace <select name="pace">${[0, 500, 1000, 2000, 5000]
            .map(
              (ms) =>
                `<option value="${String(ms)}"${ms === controls.control.paceMs ? " selected" : ""}>${String(ms)} ms</option>`,
            )
            .join("")}</select></label> `,
        )}</section>`;
  const body = `<section id="live" data-events="${base}/live/events">
<p>Run <strong data-live="state">${esc(p.state)}</strong> · <span data-live="elapsed">${esc(String(Math.round(p.elapsedMs / 1000)))} s</span> <span class="muted" data-live="quiet"></span> <span class="muted" data-live="link">${moving ? "refreshes every 3 s" : ""}</span></p>
<p class="muted">Outcomes are preliminary while the run runs; statuses appear when the run has computed them. Watching changes nothing in the run.</p>
${stepControls}<table><tr><th>Case</th><th>Title</th><th>State</th><th>Step</th><th>Outcome</th><th>Screen</th></tr>${rows}</table>
<details><summary>Details</summary><h3>Network calls</h3><p class="muted">API calls of the cases and the requests of their pages (marked page), as they happen.</p><table><thead><tr><th>Case</th><th>Step</th><th>Method</th><th>URL</th><th>Status</th><th>Time</th></tr></thead><tbody data-live="calls">${p.calls
    .map(
      (c) =>
        `<tr><td>${esc(c.caseId)}</td><td>${esc(c.stepId)}</td><td>${esc(c.method)}${c.kind === "page" ? " (page)" : ""}</td><td>${esc(c.url)}</td><td>${c.status === 0 ? "failed" : esc(String(c.status))}</td><td>${esc(String(Math.round(c.durationMs)))} ms</td></tr>`,
    )
    .join(
      "",
    )}</tbody></table><h3>Spec output</h3><p class="muted">What each case's test code printed: untrusted text, masked, never a status.</p><div data-live="output">${p.output
    .map((o) => `<div><h4>${esc(o.caseId)}</h4><pre>${esc(o.lines.join("\n"))}</pre></div>`)
    .join("")}</div><p>Last event: <span data-live="last">${esc(
    p.lastEvent ? `${p.lastEvent.event} at ${p.lastEvent.at}` : "–",
  )}</span></p><p><a href="${base}">The run's files and results</a> · <a href="${base}/logs">Logs</a></p></details>
</section>`;
  return page(
    `${ticket} · ${runId} · live`,
    [
      [slug, `/p/${seg(slug)}`],
      [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
      [runId, base],
      ["live", `${base}/live`],
    ],
    body,
    `${moving ? `<noscript><meta http-equiv="refresh" content="3"></noscript>` : ""}<script src="/assets/live.js" defer></script>`,
  );
}
