/**
 * The console's frame (REQ-WEB-18): a sidebar with the projects and the current project's sections, a top bar with the
 * path, and the styles every page shares. Pure HTML and CSS: no page runs a script (REQ-WEB-01/AC4).
 */

/**
 * Text for HTML: every character that could open markup is escaped.
 *
 * @param text - Any text, from files or people.
 * @returns The text, safe inside elements and quoted attributes.
 */
export const esc = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

/** Where the server puts the project list in the sidebar: only the server knows who may see which project. */
export const PROJECTS_SLOT = "<!--projects-->";

// Icon outlines, 24×24 strokes (drawn for this console).
const ICONS = {
  home: "M3 11 12 4l9 7M5 10v10h5v-6h4v6h5V10",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  ticket: "M4 6h16M4 12h16M4 18h10",
  explore: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm3.5 5.5-2 5-5 2 2-5Z",
  envs: "M4 5h16v5H4zM4 14h16v5H4zM8 7.5h.01M8 16.5h.01",
  settings:
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM19 12l2-1-1-3-2 .2-1.3-1.3.2-2-3-1-1 2h-1.8l-1-2-3 1 .2 2L6 7.2 4 7l-1 3 2 1v1.8l-2 1 1 3 2-.2 1.3 1.3-.2 2 3 1 1-2h1.8l1 2 3-1-.2-2 1.3-1.3 2 .2 1-3-2-1Z",
  cost: "M12 3v18M16.5 7.5C16 6 14.3 5 12 5 9.2 5 7.5 6.4 7.5 8.3c0 4.4 9 2.3 9 7 0 2-1.9 3.7-4.5 3.7-2.4 0-4.2-1.1-4.7-2.8",
  secrets: "M14 10a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM13 12l8 8M17 16l2-2M19 18l2-2",
} as const;

const icon = (name: keyof typeof ICONS): string =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

/**
 * A path segment for a link.
 *
 * @param s - One segment (a slug, ticket or run id).
 * @returns The segment, URL-encoded.
 */
export const seg = (s: string): string => encodeURIComponent(s);

/** The project a page belongs to: the first link of its path when it is `/p/<slug>`. */
const projectOf = (crumbs: readonly (readonly [string, string])[]): string | undefined => {
  const first = crumbs[0];
  if (first === undefined) return undefined;
  const m = /^\/p\/([^/]+)$/.exec(first[1]);
  return m?.[1] === undefined ? undefined : decodeURIComponent(m[1]);
};

/**
 * A run's views as tabs, the open one marked: shown on every page of a run (REQ-WEB-18/AC3).
 *
 * @param crumbs - The page's path; its third link names the run, its fourth (if any) the open view.
 * @param report - The run's report, when it has one: a tab of its own.
 * @returns The tabs, or nothing when the path has no run.
 */
export function runTabs(crumbs: readonly (readonly [string, string])[], report?: string): string {
  const base = crumbs[2]?.[1];
  if (base === undefined || !/^\/p\/[^/]+\/t\/[^/]+\/r\/[^/]+$/.test(base)) return "";
  const here = crumbs[3]?.[1] ?? base;
  const tabs = [
    ["Overview", base],
    ["Live view", `${base}/live`],
    ["Logs", `${base}/logs`],
    ["Agent activity", `${base}/agents`],
    ["Visual baselines", `${base}/baselines`],
    ["Review the plan", `${base}/review`],
    ...(report === undefined ? [] : [["Full report", report] as const]),
  ] as const;
  return `<nav class="tabs">${tabs
    .map(
      ([label, href]) =>
        `<a href="${esc(href)}"${href === here ? ' class="on" aria-current="page"' : ""}>${label}</a>`,
    )
    .join("")}</nav>`;
}

/** The sidebar: home, the project list slot, and the current project's sections with the open one marked. */
function sidebar(crumbs: readonly (readonly [string, string])[]): string {
  const slug = projectOf(crumbs);
  const here = crumbs.at(-1)?.[1] ?? "/";
  const link = (href: string, name: keyof typeof ICONS, label: string, on: boolean): string =>
    `<a href="${esc(href)}"${on ? ' class="on" aria-current="page"' : ""}>${icon(name)}<span>${esc(label)}</span></a>`;
  let project = "";
  if (slug !== undefined) {
    const base = `/p/${seg(slug)}`;
    const sections = [
      ["explore", "explore", "Exploratory sessions"],
      ["envs", "envs", "Environments"],
      ["settings", "settings", "Settings"],
      ["cost", "cost", "Cost"],
      ["secrets", "secrets", "Secrets"],
    ] as const;
    const inSection = sections.some(([path]) => here.startsWith(`${base}/${path}`));
    project =
      `<p class="group">${esc(slug)}</p>` +
      link(base, "ticket", "Tickets", !inSection) +
      sections
        .map(([path, name, label]) =>
          link(`${base}/${path}`, name, label, here.startsWith(`${base}/${path}`)),
        )
        .join("");
  }
  return `<aside class="side"><a class="brand" href="/"><span class="mark">QJ</span><span>QAJitsu</span></a><nav class="side-nav">${link("/", "home", "Overview", crumbs.length === 0)}${project}<p class="group">Projects</p>${PROJECTS_SLOT}</nav></aside>`;
}

/**
 * A console page: sidebar, top bar with the path, the title and the content. No scripts, so nothing in a page runs
 * code (REQ-WEB-01).
 *
 * @param title - Page title (escaped here).
 * @param crumbs - Links of the path, `[label, href]` (escaped here); a first link `/p/<slug>` opens that project's
 *   sections in the sidebar.
 * @param body - Content, already escaped HTML.
 * @param head - Extra head elements, already escaped (a refresh while a job runs).
 * @param tabsFirst - On a run's page, its tabs come right under the title; false when the page places them itself.
 * @returns The whole HTML document.
 */
export function page(
  title: string,
  crumbs: readonly (readonly [string, string])[],
  body: string,
  head = "",
  tabsFirst = true,
): string {
  const path = [
    `<a href="/">QAJitsu</a>`,
    ...crumbs.map(([label, href]) => `<a href="${esc(href)}">${esc(label)}</a>`),
  ].join(`<span class="sep">/</span>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${head}<title>${esc(title)} · QAJitsu</title><style>${STYLE}</style></head><body>${sidebar(crumbs)}<header class="top"><nav class="crumbs">${path}</nav></header><h1>${esc(title)}</h1>${tabsFirst ? runTabs(crumbs) : ""}${body}</body></html>`;
}

/**
 * The list of projects for the sidebar, the open one marked (REQ-WEB-13/AC1).
 *
 * @param slugs - The projects the person may see.
 * @param current - The open project, if any.
 * @returns The list, or nothing without projects.
 */
export function projectSwitcher(slugs: readonly string[], current?: string): string {
  if (slugs.length === 0) return "";
  return `<nav class="switcher">${slugs
    .map(
      (s) =>
        `<a href="/p/${seg(s)}"${s === current ? ' class="on" aria-current="page"' : ""}>${icon("folder")}<span>${esc(s)}</span></a>`,
    )
    .join("")}</nav>`;
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--soft:#f9fafb;--fg:#111827;--muted:#6b7280;--line:#e5e7eb;--accent:#4f46e5;--accent-fg:#fff;--accent-soft:#eef2ff;
--pass:#15803d;--pass-bg:#dcfce7;--fail:#b91c1c;--fail-bg:#fee2e2;--warn:#a16207;--warn-bg:#fef3c7;--info:#1d4ed8;--info-bg:#dbeafe;--none:#4b5563;--none-bg:#f3f4f6}
@media (prefers-color-scheme:dark){:root{--bg:#0b0d12;--card:#12151c;--soft:#161a22;--fg:#e5e7eb;--muted:#9ca3af;--line:#232833;--accent:#818cf8;--accent-fg:#0b0d12;--accent-soft:#1e1b4b;
--pass:#4ade80;--pass-bg:#052e16;--fail:#f87171;--fail-bg:#450a0a;--warn:#fbbf24;--warn-bg:#422006;--info:#60a5fa;--info-bg:#172554;--none:#d1d5db;--none-bg:#1f2937}}
*{box-sizing:border-box}
body{font:14px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:0 0 64px 248px;color:var(--fg);background:var(--bg)}
body>:not(.side):not(header){margin-left:32px;margin-right:32px;max-width:1240px}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.side{position:fixed;inset:0 auto 0 0;width:248px;overflow:auto;background:var(--card);border-right:1px solid var(--line);padding:16px 12px}
.brand{display:flex;align-items:center;gap:10px;color:var(--fg);font-weight:700;font-size:16px;padding:4px 8px 16px}.brand:hover{text-decoration:none}
.mark{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:8px;background:linear-gradient(135deg,#6366f1,#a855f7);color:#fff;font-size:12px;letter-spacing:.5px}
.side-nav a,.switcher a{display:flex;align-items:center;gap:10px;padding:6px 10px;border-radius:8px;color:var(--fg);margin:1px 0}
.side-nav a:hover,.switcher a:hover{background:var(--soft);text-decoration:none}
.side-nav a.on,.switcher a.on{background:var(--accent-soft);color:var(--accent);font-weight:600}
.side svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;opacity:.85}
.group{margin:18px 10px 6px;font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
header.top{position:sticky;top:0;z-index:5;display:flex;align-items:center;height:56px;padding:0 32px;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.crumbs{display:flex;flex-wrap:wrap;align-items:center;gap:8px;color:var(--muted)}.crumbs a{color:var(--muted)}.crumbs a:last-child{color:var(--fg);font-weight:600}.sep{opacity:.5}
h1{font-size:22px;line-height:1.3;margin-top:28px;margin-bottom:4px;letter-spacing:-.01em}
h2{font-size:15px;margin:0 0 12px}h3{font-size:13px;margin:16px 0 8px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
.sub{color:var(--muted);margin:0 0 20px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}
section,aside.jobs{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin-top:16px;margin-bottom:16px}
section section{border:0;padding:0;background:none}
table{width:100%;border-collapse:separate;border-spacing:0;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
section table{border-radius:8px}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child>td,tr:last-child>th{border-bottom:0}
td:first-child{white-space:nowrap}
th{color:var(--muted);font-weight:500;font-size:12px;background:var(--soft)}
tbody tr:hover td,table tr:hover>td{background:color-mix(in srgb,var(--soft) 60%,transparent)}
table.facts th{width:40%;background:none}table.facts{border:0}
code,pre{font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}pre{background:var(--soft);border:1px solid var(--line);padding:12px;overflow:auto;border-radius:8px}
.diff .da{color:var(--pass)}.diff .dr{color:var(--fail)}.diff .dk{color:var(--muted)}
.s{display:inline-flex;align-items:center;gap:5px;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600;background:var(--none-bg);color:var(--none);white-space:nowrap}
.s::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.s.PASSED,.s.run-completed{background:var(--pass-bg);color:var(--pass)}.s.FAILED,.s.run-failed{background:var(--fail-bg);color:var(--fail)}
.s.FLAKY,.s.NEEDS_REVIEW,.s.run-waiting{background:var(--warn-bg);color:var(--warn)}.s.run-running{background:var(--info-bg);color:var(--info)}
.s.BLOCKED,.s.NOT_RUN{background:var(--none-bg);color:var(--none)}
.PASSED{color:var(--pass)}.FAILED{color:var(--fail)}.FLAKY,.NEEDS_REVIEW{color:var(--warn)}.BLOCKED,.NOT_RUN{color:var(--muted)}
.muted{color:var(--muted)}
.decision{display:flex;align-items:center;gap:12px;border-radius:12px;padding:14px 18px;font-size:15px;font-weight:600;border:1px solid}
.decision.go{background:var(--pass-bg);color:var(--pass);border-color:color-mix(in srgb,var(--pass) 30%,transparent)}
.decision.nogo{background:var(--fail-bg);color:var(--fail);border-color:color-mix(in srgb,var(--fail) 30%,transparent)}
.decision .cause{font-weight:400;font-size:14px;opacity:.9}p.decision{margin:10px 0 0;font-size:14px}
.decision.other{background:var(--warn-bg);color:var(--warn);border-color:color-mix(in srgb,var(--warn) 30%,transparent)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-top:16px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 16px;display:flex;flex-direction:column}
.tile span{font-size:12px;color:var(--muted)}.tile strong{font-size:26px;line-height:1.2}
.tile.PASSED strong{color:var(--pass)}.tile.FAILED strong{color:var(--fail)}.tile.warn strong{color:var(--warn)}
nav.tabs{display:flex;flex-wrap:wrap;gap:4px;margin-top:20px;border-bottom:1px solid var(--line)}
nav.tabs a{padding:8px 12px;color:var(--muted);border-bottom:2px solid transparent;margin-bottom:-1px}
nav.tabs a:hover{color:var(--fg);text-decoration:none}nav.tabs a.on{color:var(--fg);border-color:var(--accent);font-weight:600}
.cols{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:16px;align-items:start}.cols>div>section:first-child{margin-top:16px}
input,select,textarea{font:inherit;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:8px;padding:6px 10px;max-width:100%}
input:focus,select:focus,textarea:focus{outline:2px solid color-mix(in srgb,var(--accent) 40%,transparent);border-color:var(--accent)}
input[type=checkbox]{accent-color:var(--accent)}
button{font:inherit;font-weight:600;cursor:pointer;border-radius:8px;padding:6px 14px;border:1px solid var(--line);background:var(--card);color:var(--fg)}
button:hover{border-color:var(--accent);color:var(--accent)}
button.primary,.next button{background:var(--accent);color:var(--accent-fg);border-color:var(--accent)}button.primary:hover,.next button:hover{filter:brightness(1.08);color:var(--accent-fg)}
form{margin:6px 0}
.actions{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;margin:8px 0}
.actions form{display:flex;flex-direction:column;gap:8px;margin:0;padding:14px;border:1px solid var(--line);border-radius:10px;background:var(--soft)}
.actions form>button{margin-top:auto;align-self:flex-start}
.actions h4{margin:0;font-size:14px}.actions .what{font-size:12px;color:var(--muted);margin:-4px 0 2px}
.actions label{display:flex;flex-direction:column;gap:3px;font-size:12px;color:var(--muted)}
.actions label:has(>input[type=checkbox]){flex-direction:row;align-items:center;gap:6px;font-size:13px;color:var(--fg)}
details{border-top:1px solid var(--line);margin-top:14px;padding-top:10px}
summary{cursor:pointer;font-weight:600;padding:4px 0;list-style-position:inside}summary:hover{color:var(--accent)}
aside.jobs ul{margin:4px 0;padding-left:18px}
ol.stages{display:flex;flex-wrap:wrap;gap:0;list-style:none;padding:0;margin:4px 0 14px;counter-reset:st}
.stage{position:relative;flex:1 1 120px;padding:10px 12px 10px 40px;border:1px solid var(--line);margin-left:-1px;background:var(--card);counter-increment:st}
.stage:first-child{border-radius:10px 0 0 10px;margin-left:0}.stage:last-child{border-radius:0 10px 10px 0}
.stage::before{content:counter(st);position:absolute;left:12px;top:12px;width:20px;height:20px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:700;background:var(--none-bg);color:var(--none)}
.stage-done::before{content:"✓";background:var(--pass-bg);color:var(--pass)}
.stage-waiting::before,.stage-running::before{background:var(--warn-bg);color:var(--warn)}
.stage-interrupted::before,.stage-failed::before,.stage-cancelled::before,.stage-not-allowed::before{content:"!";background:var(--fail-bg);color:var(--fail)}
.stage-name{display:block;font-weight:600;text-transform:capitalize}.stage-state{font-size:12px;color:var(--muted)}
.stage-done .stage-state{color:var(--pass)}.stage-waiting,.stage-running{border-color:var(--warn)}
.stage-interrupted .stage-state,.stage-failed .stage-state,.stage-cancelled .stage-state,.stage-not-allowed .stage-state{color:var(--fail)}
.next{display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-size:15px;background:var(--accent-soft);border-radius:10px;padding:12px 16px}.next form{display:inline;margin:0}
@media (max-width:860px){.side{position:static;width:auto;border-right:0;border-bottom:1px solid var(--line)}
body{padding-left:0}body>:not(.side):not(header){margin-left:16px;margin-right:16px}header.top{padding:0 16px}.cols{grid-template-columns:1fr}}`;
