import {
  versionMatch,
  type ConsoleEnvironments,
  type EnvironmentCheck,
  type TicketChange,
} from "./environments.js";
import type { LocalEnvJob } from "./local-env.js";
import { esc, page } from "./pages.js";

const seg = (s: string): string => encodeURIComponent(s);

/**
 * A project's environments (REQ-WEB-06): each profile with its mode, address, whether runs may reach it, test account
 * aliases (credentials only as `secret://` references, replaced on the Secrets page), login, the last check, and with
 * a csrf token "Check now" and its YAML as an edit previewed before it is saved.
 *
 * @param slug - The project.
 * @param envs - The project's environments.
 * @param options - The csrf token when the console has actions, the masking function, the last checks by profile.
 */
export function environmentsPage(
  slug: string,
  envs: ConsoleEnvironments,
  options: {
    readonly csrf?: string | undefined;
    readonly mask: (text: string) => string;
    readonly checks: ReadonlyMap<string, EnvironmentCheck>;
    /** Environments started locally from the console, with their run's service logs (REQ-WEB-06/AC3+AC4). */
    readonly local?: readonly (LocalEnvJob & { readonly logFiles: readonly string[] })[];
    /** The job a restart was just asked for. */
    readonly restarting?: string | undefined;
    /** Watching (REQ-WEB-06/AC2): offered when the person may check; on, the page re-checks and reloads. */
    readonly watch?: { readonly on: boolean; readonly everyMs: number; readonly until?: string } | undefined;
    /** The ticket whose change the deployed versions are compared with, and that change when it has a run. */
    readonly compare?: { readonly ticket: string; readonly change: TicketChange | undefined } | undefined;
  },
): string {
  const base = `/p/${seg(slug)}/envs`;
  const hooks =
    envs.hooks.setup === undefined && envs.hooks.teardown === undefined
      ? `<p class="muted">No setup or teardown hooks.</p>`
      : `<p>Hooks: ${[
          envs.hooks.setup === undefined ? "" : `setup <code>${esc(envs.hooks.setup)}</code>`,
          envs.hooks.teardown === undefined ? "" : `teardown <code>${esc(envs.hooks.teardown)}</code>`,
        ]
          .filter((x) => x !== "")
          .join(", ")}</p>`;
  const sections = envs.environments
    .map((e) => {
      const check = options.checks.get(e.name);
      const last =
        check === undefined
          ? `<span class="muted">not checked yet</span>`
          : `${check.ok ? "healthy" : "not healthy"}: ${esc(check.detail)}${check.version === undefined ? "" : `, version <code>${esc(check.version)}</code>`} <span class="muted">(checked ${esc(check.at)})</span>${matchText(check, options.compare)}`;
      const rows = [
        ["Mode", `${e.mode}${e.isDefault ? " · default" : ""}${e.production ? " · production" : ""}`],
        ["Address", e.baseUrl ?? ""],
        ["Runs may reach it", e.reachable.ok ? "yes" : `no: ${e.reachable.reason}`],
        ["Test accounts", e.accounts.length === 0 ? "none" : e.accounts.join(", ")],
        ["Login", e.login ?? "none"],
      ]
        .map(([k, v]) => `<tr><th>${esc(k ?? "")}</th><td>${esc(v ?? "")}</td></tr>`)
        .join("");
      const masked = options.mask(e.text) !== e.text;
      const editable = options.csrf !== undefined && !masked;
      const checkNow =
        options.csrf === undefined
          ? ""
          : `<form method="post" action="${base}/${seg(e.name)}/check"><input type="hidden" name="csrf" value="${esc(options.csrf)}"><button type="submit">Check now</button></form>`;
      const edit = editable
        ? `<form method="post" action="${base}/${seg(e.name)}/preview"><input type="hidden" name="csrf" value="${esc(options.csrf ?? "")}"><input type="hidden" name="section" value="${esc(e.name)}"><textarea name="f0" rows="${String(Math.min(30, e.text.split("\n").length + 2))}" cols="90" spellcheck="false">${esc(e.text)}</textarea><br><button type="submit">Preview the change</button></form>`
        : `<pre>${esc(e.text)}</pre>${masked ? `<p class="muted">This profile holds a value that looks like a secret; edit it in the file and use a secret:// reference.</p>` : ""}`;
      return `<section><h2 id="${esc(e.name)}">${esc(e.name)}</h2>${e.problem === undefined ? "" : `<p class="gap">Does not load: ${esc(e.problem)}</p>`}<table>${rows}<tr><th>Last check</th><td>${last}</td></tr></table>${checkNow}<details><summary>Profile (.qa/envs/${esc(e.name)}.yaml)</summary>${edit}</details></section>`;
    })
    .join("");
  const localSection = localBuilds(slug, envs, options);
  const watchForm =
    options.watch === undefined
      ? ""
      : `<form method="get" action="${base}"><label>Compare with the change of <input name="ticket" value="${esc(options.compare?.ticket ?? "")}" placeholder="SHOP-482" size="12"></label> <button type="submit">Compare</button></form><form method="post" action="${base}/watch"><input type="hidden" name="csrf" value="${esc(options.csrf ?? "")}"><input type="hidden" name="action" value="${options.watch.on ? "stop" : "start"}"><button type="submit">${options.watch.on ? "Stop watching" : "Watch"}</button></form>${
          options.watch.on
            ? `<p class="muted">Watching until ${esc(options.watch.until ?? "")}: each environment runs may reach is checked again every ${esc(String(Math.round(options.watch.everyMs / 1000)))} s while this page is open.</p>`
            : `<p class="muted">Watch re-checks every ${esc(String(Math.round(options.watch.everyMs / 1000)))} s for an hour while this page is open.</p>`
        }`;
  return page(
    `${slug} · environments`,
    [
      [slug, `/p/${seg(slug)}`],
      ["environments", `/p/${seg(slug)}/envs`],
    ],
    `${hooks}${watchForm}${localSection}<p class="muted">Credentials appear only as secret:// references; replace their values on the <a href="/p/${seg(slug)}/secrets">Secrets</a> page. Check now asks the health and version paths, only of an environment runs may reach.</p>${
      envs.environments.length === 0 ? `<p class="muted">No profiles in .qa/envs/.</p>` : sections
    }`,
    options.watch?.on === true
      ? `<meta http-equiv="refresh" content="${String(Math.max(5, Math.round(options.watch.everyMs / 1000)))}">`
      : "",
  );
}

/** Whether a checked environment runs the compared ticket's change (REQ-WEB-06/AC2, REQ-ENV-02). */
function matchText(
  check: EnvironmentCheck,
  compare: { readonly ticket: string; readonly change: TicketChange | undefined } | undefined,
): string {
  if (compare === undefined) return "";
  if (compare.change === undefined)
    return `<br><span class="muted">${esc(compare.ticket)} has no run to compare with.</span>`;
  const result = versionMatch(check.version, compare.change);
  const change = compare.change.shas.map((s) => s.slice(0, 12)).join(", ");
  return result === "match"
    ? `<br>runs the change of ${esc(compare.ticket)} (<code>${esc(change)}</code>, run ${esc(compare.change.runId)})`
    : result === "mismatch"
      ? `<br><strong>does not run the change of ${esc(compare.ticket)}</strong> (<code>${esc(change)}</code>, run ${esc(compare.change.runId)})`
      : `<br><span class="muted">whether it runs the change of ${esc(compare.ticket)} is unknown: no deployed version (version_path) to compare.</span>`;
}

/** What a local environment job shows as its state. */
const stateOf = (j: LocalEnvJob): string => {
  if (j.liveness === "running" || j.liveness === "waiting")
    return j.baseUrl === undefined ? "starting" : "up";
  if (j.liveness === "not-responding") return "not responding";
  if (j.liveness === "interrupted") return "interrupted";
  if (j.code === 2) return "BLOCKED: the environment did not start";
  return j.code === 0 ? "stopped" : `ended (exit ${String(j.code ?? "?")})`;
};

/**
 * The environments built locally (REQ-WEB-06/AC3+AC4): start a run's environment (`qj env up` held up by its job),
 * stop it (the job's Cancel, as Ctrl+C) or restart it; each shows its state, its address once up, the reason of a
 * start that failed with the logs it named, the job's start-up output and the run's service logs (masked). Provided and
 * preview environments offer only Check now.
 */
function localBuilds(
  slug: string,
  envs: ConsoleEnvironments,
  options: {
    readonly csrf?: string | undefined;
    readonly local?: readonly (LocalEnvJob & { readonly logFiles: readonly string[] })[];
    readonly restarting?: string | undefined;
  },
): string {
  if (!envs.environments.some((e) => e.mode === "built locally")) return "";
  const csrf = options.csrf;
  const start =
    csrf === undefined
      ? ""
      : `<form method="post" action="/p/${seg(slug)}/local-env"><input type="hidden" name="csrf" value="${esc(csrf)}"><label>Ticket <input name="ticket" required placeholder="SHOP-482" pattern="[A-Z][A-Z0-9_]*-[0-9]+" size="12"></label> <label>Run <input name="run" placeholder="latest" pattern="[0-9]{8}-[0-9]{4}-[a-z0-9]{4}" size="20"></label> <button type="submit">Start</button></form>`;
  const rows = (options.local ?? [])
    .map((j) => {
      const alive = j.liveness === "running" || j.liveness === "waiting";
      const job = `/jobs/${seg(slug)}/${seg(j.id)}`;
      const controls =
        csrf === undefined || !alive
          ? ""
          : `<form method="post" action="${job}/cancel"><input type="hidden" name="csrf" value="${esc(csrf)}"><button type="submit">Stop</button></form><form method="post" action="${job}/restart"><input type="hidden" name="csrf" value="${esc(csrf)}"><button type="submit">Restart</button></form>`;
      const blocked =
        j.blocked === undefined
          ? ""
          : `<p class="gap">Did not start: ${esc(j.blocked.reason)}</p>${
              j.blocked.logs.length === 0
                ? ""
                : `<ul>${j.blocked.logs.map((l) => `<li><code>${esc(l)}</code></li>`).join("")}</ul>`
            }`;
      const logs =
        j.ticket === undefined || j.runId === undefined || j.logFiles.length === 0
          ? ""
          : `<p>Service logs: ${j.logFiles
              .map(
                (f) =>
                  `<a href="/p/${seg(slug)}/t/${seg(j.ticket ?? "")}/r/${seg(j.runId ?? "")}/logs?file=${seg(f)}">${esc(f)}</a>`,
              )
              .join(" · ")}</p>`;
      return `<section><h3>${esc(j.ticket ?? "?")}${j.runId === undefined ? "" : ` · ${esc(j.runId)}`}</h3><p>${esc(stateOf(j))}${
        j.baseUrl === undefined || !alive ? "" : ` at <code>${esc(j.baseUrl)}</code>`
      }${options.restarting === j.id ? " · restarting" : ""} <span class="muted">(started ${esc(j.startedAt)} by ${esc(j.startedBy)})</span></p>${blocked}<p><a href="${job}">Start-up output</a></p>${logs}${controls}</section>`;
    })
    .join("");
  return `<h2>Built locally</h2><p class="muted">A run's environment from its worktree, as <code>qj env up</code> starts it: it stays up while its job runs; Stop stops it like Ctrl+C. Provided environments below are only checked.</p>${start}${
    rows === "" ? `<p class="muted">No environment started from the console yet.</p>` : rows
  }`;
}
