import { esc } from "./pages.js";
import type { NextStep, StageView } from "./stages.js";

const seg = (s: string): string => encodeURIComponent(s);

/**
 * The ticket page's pipeline (REQ-WEB-12/AC5): every stage with its state from the run's records, and the one next step
 * to take. Starting work is a form of the same job start as the Start section; a review, a job and the publish preview
 * are links or a command, so nothing is approved or published from here.
 *
 * @param slug - The project.
 * @param ticket - The ticket key.
 * @param runId - The latest run, if any; starts other than fetch apply to it.
 * @param view - From {@link ticketStages}.
 * @param csrf - The form token; without it (no jobs in this console) a start is shown as its command.
 */
export function stagesSection(
  slug: string,
  ticket: string,
  runId: string | undefined,
  view: { readonly stages: readonly StageView[]; readonly next: NextStep },
  csrf: string | undefined,
): string {
  const cells = view.stages
    .map(
      (s) =>
        `<li class="stage stage-${s.state.replace(/ /g, "-")}"><span class="stage-name">${esc(s.stage)}</span> <span class="stage-state">${esc(s.state)}</span>${s.detail === undefined ? "" : ` <span class="muted">${esc(s.detail)}</span>`}</li>`,
    )
    .join("");
  const base = `/p/${seg(slug)}/t/${seg(ticket)}`;
  const next = view.next;
  const action = ((): string => {
    switch (next.kind) {
      case "start": {
        const run = next.command === "fetch" || runId === undefined ? "" : runId;
        if (csrf === undefined)
          return `<code>qj ${next.command} ${esc(ticket)}${run === "" ? "" : ` --run ${esc(run)}`}</code>`;
        return `<form method="post" action="${base}/jobs"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="command" value="${next.command}"><input type="hidden" name="run" value="${esc(run)}"><button type="submit" class="primary">${esc(next.label)}</button></form>`;
      }
      case "review":
        return runId === undefined ? "" : `<a href="${base}/r/${seg(runId)}/review">${esc(next.label)}</a>`;
      case "job":
        return `<a href="/jobs/${seg(slug)}/${seg(next.id)}">${esc(next.label)}</a>`;
      case "done":
        return esc(next.label);
    }
  })();
  const live =
    runId === undefined
      ? ""
      : `<p><a href="${base}/r/${seg(runId)}/live">Live view of the latest run</a></p>`;
  return `<section><h2>Pipeline</h2><ol class="stages">${cells}</ol><div class="next"><strong>Next:</strong> ${action}</div>${live}</section>`;
}
