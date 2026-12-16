import type { ConsoleEnvironments, EnvironmentCheck } from "./environments.js";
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
          : `${check.ok ? "healthy" : "not healthy"}: ${esc(check.detail)}${check.version === undefined ? "" : `, version <code>${esc(check.version)}</code>`} <span class="muted">(${esc(check.at)})</span>`;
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
  return page(
    `${slug} · environments`,
    [[slug, `/p/${seg(slug)}`]],
    `${hooks}<p class="muted">Credentials appear only as secret:// references; replace their values on the <a href="/p/${seg(slug)}/secrets">Secrets</a> page. Check now asks the health and version paths, only of an environment runs may reach.</p>${
      envs.environments.length === 0 ? `<p class="muted">No profiles in .qa/envs/.</p>` : sections
    }`,
  );
}
