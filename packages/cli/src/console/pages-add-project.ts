import type { DetectedProject } from "../commands/init.js";
import { esc, page } from "./pages.js";

const hidden = (name: string, value: string): string =>
  `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`;

/**
 * Adding a project, step one (REQ-WEB-13/AC2): its name and the repository folder on this machine.
 *
 * @param csrf - The console's csrf token.
 * @param values - Values to show again after a refusal.
 */
export function newProjectPage(
  csrf: string,
  values: { readonly slug?: string; readonly folder?: string } = {},
): string {
  return page(
    "Add a project",
    [["projects", "/"]],
    `<p class="muted">As <code>qj init</code>: QAJitsu looks at the repository first and shows what it found, then asks what it cannot tell.</p><form method="post" action="/projects/detect">${hidden("csrf", csrf)}<p><label>Project name <input name="slug" required pattern="[a-z][a-z0-9-]*" value="${esc(values.slug ?? "")}" placeholder="shop-web"></label></p><p><label>Repository folder <input name="folder" required size="60" value="${esc(values.folder ?? "")}" placeholder="/home/me/git/shop"></label></p><button type="submit">Look at the repository</button></form>`,
  );
}

/**
 * Step two: what `qj init` found in the folder and its questions as a form. A folder that has a `.qa/` already is
 * linked as it is; no question is asked.
 *
 * @param csrf - The console's csrf token.
 * @param input - The checked name and folder, whether `.qa/` exists, and what was detected.
 */
export function detectedProjectPage(
  csrf: string,
  input: {
    readonly slug: string;
    readonly folder: string;
    readonly hasConfig: boolean;
    readonly detected: DetectedProject;
  },
): string {
  const d = input.detected;
  const host =
    d.codeHost.type === "local"
      ? `a local repository (${d.codeHost.path}), no GitHub or GitLab remote`
      : `${d.codeHost.type} ${d.codeHost.path}${d.codeHost.type === "gitlab" && d.codeHost.baseUrl ? ` at ${d.codeHost.baseUrl}` : ""}`;
  const found = [
    ["Code host", host],
    ["Test types", d.testTypes.join(", ")],
    [
      "Services (Compose)",
      d.composeServices.length === 0
        ? "none"
        : d.composeServices
            .map((s) => (s.port === undefined ? s.name : `${s.name}:${String(s.port)}`))
            .join(", "),
    ],
    ["OpenAPI", d.openapi ?? "none found"],
  ]
    .map(([k, v]) => `<tr><th>${esc(k ?? "")}</th><td>${esc(v ?? "")}</td></tr>`)
    .join("");
  const questions = input.hasConfig
    ? `<p>The folder has a <code>.qa/qa.project.yaml</code>: it is linked as it is.</p>`
    : `<p><label>Jira address <input name="jiraUrl" size="50" placeholder="https://your-company.atlassian.net"></label> <span class="muted">empty: tickets from files in the repository</span></p><p><label>Jira project key <input name="projectKey" pattern="[A-Z][A-Z0-9_]{1,19}" placeholder="SHOP"></label></p><p><label>Test environment address <input name="envUrl" size="50" placeholder="http://localhost:3000"></label></p>`;
  return page(
    `Add ${input.slug}`,
    [["projects", "/"]],
    `<p>In <code>${esc(input.folder)}</code> QAJitsu found:</p><table>${found}</table><form method="post" action="/projects/add">${hidden("csrf", csrf)}${hidden("slug", input.slug)}${hidden("folder", input.folder)}${questions}<button type="submit">Add the project</button></form><p class="muted">This runs <code>qj init ${esc(input.slug)} --yes --no-use</code> in that folder as a job (your terminal's active project stays as it is); plugins it needs come from this machine's registry settings, never the repository's. When it ends, its page offers the project's checks: doctor, its recommendations with what to install, and the tools.</p>`,
  );
}
