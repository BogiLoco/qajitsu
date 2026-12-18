import type { BaselineCandidate } from "../commands/baseline.js";
import { esc, page } from "./pages.js";

const seg = (s: string): string => encodeURIComponent(s);
const path = (p: string): string => p.split("/").map(seg).join("/");

/**
 * A run's visual baselines to review (REQ-WEB-15/AC3): every new or changed screenshot next to its current baseline and
 * the difference, each with its own Accept button. Accepting starts `qj baseline accept --key` for that one image,
 * which still asks for a confirmation on its job's page; nothing here accepts more than one image.
 *
 * @param slug - The project.
 * @param ticket - The ticket.
 * @param runId - The run.
 * @param candidates - The run's screenshots that can become baselines.
 * @param csrf - The session's form token; undefined when the console starts no jobs.
 */
export function baselinesPage(
  slug: string,
  ticket: string,
  runId: string,
  candidates: readonly BaselineCandidate[],
  csrf: string | undefined,
): string {
  const base = `/p/${seg(slug)}/t/${seg(ticket)}/r/${seg(runId)}`;
  const img = (src: string, alt: string) =>
    `<a href="${src}"><img src="${src}" alt="${esc(alt)}" style="max-width:100%;border:1px solid #ccc"></a>`;
  const items = candidates
    .map((c) => {
      const current =
        c.reason === "no baseline"
          ? `<p class="muted">No baseline yet.</p>`
          : img(`${base}/baselines/image/${path(c.key)}`, `current baseline ${c.key}`);
      const accept =
        csrf === undefined
          ? `<p><code>qj baseline accept ${esc(ticket)} --run ${esc(runId)} --key ${esc(c.key)}${c.reason === "no baseline" ? "" : " --include-failed"}</code></p>`
          : `<form method="post" action="/p/${seg(slug)}/t/${seg(ticket)}/jobs"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="command" value="baseline"><input type="hidden" name="run" value="${esc(runId)}"><input type="hidden" name="baselineKey" value="${esc(c.key)}"><input type="hidden" name="variant" value="${c.reason === "no baseline" ? "new" : "changed"}"><button type="submit">Accept this image as the baseline…</button></form>`;
      return `<section><h2>${esc(c.key)}</h2><p>${esc(c.caseId)} ${esc(c.stepId)}: ${esc(c.reason)}</p><table><tr><th>This run</th><th>Current baseline</th>${c.diff === undefined ? "" : "<th>Difference</th>"}</tr><tr><td>${img(`${base}/files/evidence/${path(c.evidence)}`, `screenshot ${c.key}`)}</td><td>${current}</td>${c.diff === undefined ? "" : `<td>${img(`${base}/files/evidence/${path(c.diff)}`, `difference ${c.key}`)}</td>`}</tr></table>${accept}</section>`;
    })
    .join("");
  return page(
    `${ticket} · ${runId} · visual baselines`,
    [
      [slug, `/p/${seg(slug)}`],
      [ticket, `/p/${seg(slug)}/t/${seg(ticket)}`],
      [runId, base],
      ["visual baselines", `${base}/baselines`],
    ],
    `<p class="muted">Screenshots of this run without a baseline or different from theirs. Each is accepted on its own, after a confirmation; accepting changes <code>.qa/baselines/</code>, never this run's results.</p>${
      items === "" ? `<p class="muted">No screenshot of this run waits for a baseline decision.</p>` : items
    }`,
  );
}
