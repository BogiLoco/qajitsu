import type { StepControl } from "@qajitsu/core";
import { sessionDuration, type ConsoleExploreSession, type ExploreLive } from "./explore.js";
import { esc, page } from "./pages.js";

const seg = (s: string): string => encodeURIComponent(s);

/**
 * A project's exploratory sessions (REQ-WEB-14/AC4): goal, ticket, when, how long, how it ended and how many
 * observations, each linked to its page.
 */
export function exploreSessionsPage(slug: string, sessions: readonly ConsoleExploreSession[]): string {
  const rows = sessions
    .map(
      (s) =>
        `<tr><td><a href="/p/${seg(slug)}/t/${seg(s.ticket)}/r/${seg(s.runId)}/explore/${seg(s.id)}">${esc(s.id)}</a></td><td>${esc(s.ticket)}</td><td>${esc(s.goal)}</td><td>${esc(s.startedAt)}</td><td>${esc(sessionDuration(s))}</td><td>${esc(s.endReason ?? "running")}</td><td>${esc(String(s.observations))}</td></tr>`,
    )
    .join("");
  return page(
    `${slug} · exploratory sessions`,
    [
      [slug, `/p/${seg(slug)}`],
      ["exploratory sessions", `/p/${seg(slug)}/explore`],
    ],
    `<p class="muted">Start a session from a ticket's page (Explore). Observations are for a person to assess; they carry no status.</p>${
      sessions.length === 0
        ? `<p class="muted">No exploratory sessions yet.</p>`
        : `<table><thead><tr><th>Session</th><th>Ticket</th><th>Goal</th><th>Started</th><th>Duration</th><th>Ended</th><th>Observations</th></tr></thead><tbody>${rows}</tbody></table>`
    }`,
  );
}

/**
 * Pause, next action and pace for a running session (REQ-WEB-05/AC7): the same controls as a run of one case, read
 * by the session before every action. A held session's time box waits with it.
 */
function stepControls(base: string, session: string, csrf: string, control: StepControl): string {
  const button = (action: string, label: string, extra = "") =>
    `<form method="post" action="${base}/step"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="session" value="${esc(session)}"><input type="hidden" name="action" value="${action}">${extra}<button type="submit">${esc(label)}</button></form>`;
  return `<section class="question"><h2>Actions</h2><p class="muted">The session holds before its next action, takes one more, or waits between them; while it is held its time box waits too, up to 30 minutes over the whole session. ${
    control.paused ? "Paused." : "Running."
  } Pace: ${esc(String(control.paceMs))} ms.</p>${
    control.paused
      ? `${button("resume", "Resume")}${button("next", "Next action")}`
      : button("pause", "Pause")
  }${button(
    "pace",
    "Set pace",
    `<label>Pace <select name="pace">${[0, 500, 1000, 2000, 5000]
      .map(
        (ms) =>
          `<option value="${String(ms)}"${ms === control.paceMs ? " selected" : ""}>${String(ms)} ms</option>`,
      )
      .join("")}</select></label> `,
  )}</section>`;
}

/**
 * One session (REQ-WEB-14/AC2+AC3): while it runs, the latest screenshot (labelled as such), the agent's current action
 * and each observation as it is recorded, refreshed every 3 s; stop is the job's Cancel. Once ended, each observation
 * links its screenshots and, with a csrf token, is proposed as a draft case of the ticket's next plan version or
 * reported as a bug after the person's confirmation on the job's page. A running session has pause, next action and
 * pace (REQ-WEB-05/AC7).
 */
export function exploreSessionPage(
  slug: string,
  ticket: string,
  runId: string,
  live: ExploreLive,
  csrf?: string,
  control?: StepControl,
): string {
  const base = `/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(runId)}`;
  const own = `${base}/explore/${seg(live.id)}`;
  const shot = (path: string): string => `${own}/shot/${seg(path)}`;
  const latest = [...live.actions].reverse().find((a) => a.screenshot !== undefined);
  const current = live.actions.at(-1);
  const actions = live.actions
    .map(
      (a) =>
        `<tr><td>${esc(a.id)}</td><td>${esc(a.action)}</td><td><code>${esc(a.target)}</code></td><td>${a.ok ? "ok" : `failed: ${esc(a.error ?? "")}`}</td><td>${esc(a.url)}</td><td>${a.screenshot === undefined ? "" : `<a href="${shot(a.screenshot)}">screenshot</a>`}</td></tr>`,
    )
    .join("");
  const screenshots = new Map(
    live.actions.flatMap((a) => (a.screenshot === undefined ? [] : [[a.id, a.screenshot] as const])),
  );
  const observations = live.observations
    .map((o) => {
      const links = o.steps
        .flatMap((s) => {
          const path = screenshots.get(s);
          return path === undefined ? [] : [`<a href="${shot(path)}">${esc(s)}</a>`];
        })
        .join(" ");
      const promote =
        csrf === undefined || live.running
          ? ""
          : `<form method="post" action="/p/${seg(slug)}/t/${seg(ticket)}/jobs"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="command" value="explore"><input type="hidden" name="variant" value="promote"><input type="hidden" name="run" value="${esc(runId)}"><input type="hidden" name="session" value="${esc(live.id)}"><input type="hidden" name="observation" value="${esc(o.id)}"><button type="submit">Propose as a case</button></form><form method="post" action="/p/${seg(slug)}/t/${seg(ticket)}/jobs"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="command" value="explore"><input type="hidden" name="variant" value="bug"><input type="hidden" name="run" value="${esc(runId)}"><input type="hidden" name="session" value="${esc(live.id)}"><input type="hidden" name="observation" value="${esc(o.id)}"><button type="submit">Report as a bug…</button></form><p class="muted">Report as a bug shows the report and similar open bugs on its job's page; nothing is filed until you choose create or link there.</p>`;
      return `<section><h3>${esc(o.id)} · ${esc(o.title)}</h3><p class="muted">${esc(o.kind)}, ${esc(o.severity)}; an observation, not a status.</p>${
        o.description === undefined ? "" : `<p>${esc(o.description)}</p>`
      }${o.expected ? `<p>Expected: ${esc(o.expected)}</p>` : ""}${o.actual ? `<p>Actual: ${esc(o.actual)}</p>` : ""}<p>Steps: ${esc(o.steps.join(", "))}${links === "" ? "" : ` · screenshots ${links}`}</p>${promote}</section>`;
    })
    .join("");
  const state = live.running
    ? `<p>Running · current action: <strong>${current === undefined ? "starting" : esc(`${current.id} ${current.action} ${current.target}`)}</strong></p><p class="muted">Stop it with Cancel on its job's page; the session then ends with its report.</p>${
        csrf === undefined || control === undefined ? "" : stepControls(base, live.id, csrf, control)
      }`
    : `<p>Ended: ${esc(live.endReason ?? "")} · <a href="${base}">the run</a></p>`;
  return page(
    `${ticket} · ${runId} · ${live.id}`,
    [
      [slug, `/p/${seg(slug)}`],
      [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
      [runId, base],
    ],
    `<p>Goal: ${esc(live.goal)}</p>${state}${
      latest?.screenshot === undefined
        ? ""
        : `<figure><img src="${shot(latest.screenshot)}" alt="latest screenshot" width="960"><figcaption class="muted">Latest screenshot (after ${esc(latest.id)})</figcaption></figure>`
    }<h2>Observations</h2>${observations === "" ? `<p class="muted">None yet.</p>` : observations}<details><summary>Actions (${String(live.actions.length)})</summary><table><thead><tr><th>Action</th><th>Kind</th><th>Target</th><th>Outcome</th><th>Page</th><th></th></tr></thead><tbody>${actions}</tbody></table></details>`,
    live.running ? `<meta http-equiv="refresh" content="3">` : "",
  );
}
