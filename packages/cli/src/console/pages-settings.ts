import { esc, page } from "./pages.js";
import {
  fieldValue,
  sectionMasked,
  sectionText,
  SETTINGS_SECTIONS,
  type DiffLine,
  type SettingsField,
} from "./settings.js";

const seg = (s: string): string => encodeURIComponent(s);

/** One field's input, filled with what the file holds (or the default in effect). */
function input(field: SettingsField, index: number, source: string): string {
  const name = `f${String(index)}`;
  if (field.kind === "yaml") {
    const text = sectionText(source, field.key);
    return `<label>${esc(field.label)}<br><textarea name="${name}" rows="${String(Math.min(30, text.split("\n").length + 2))}" cols="90" spellcheck="false">${esc(text)}</textarea></label>`;
  }
  const value = fieldValue(source, field.path) ?? field.default;
  switch (field.kind) {
    case "number":
    case "text":
      return `<label>${esc(field.label)} <input name="${name}"${field.kind === "number" ? ' inputmode="decimal"' : ""} value="${esc(typeof value === "string" || typeof value === "number" ? String(value) : "")}"></label>`;
    case "checkbox":
      return `<label><input type="checkbox" name="${name}" value="1"${value === true ? " checked" : ""}> ${esc(field.label)}</label>`;
    case "select":
      return `<label>${esc(field.label)} <select name="${name}">${field.options
        .map((o) => `<option value="${esc(o)}"${o === value ? " selected" : ""}>${esc(o)}</option>`)
        .join("")}</select></label>`;
    case "multi":
      return `${esc(field.label)}: ${field.options
        .map(
          (o) =>
            `<label><input type="checkbox" name="${name}" value="${esc(o)}"${Array.isArray(value) && value.includes(o) ? " checked" : ""}> ${esc(o)}</label>`,
        )
        .join(" ")}`;
  }
}

/**
 * A project's settings (REQ-WEB-13/AC3): one form per section, filled from `.qa/qa.project.yaml`. A section is
 * previewed as a diff before anything is saved. A section holding a value the console masks is shown read-only, so a
 * masked value can never be written back.
 *
 * @param slug - The project.
 * @param source - The configuration file's text.
 * @param options - The csrf token when the console has actions, the masking function, the section just saved.
 */
export function settingsPage(
  slug: string,
  source: string,
  options: {
    readonly csrf?: string | undefined;
    readonly mask: (text: string) => string;
    readonly saved?: string;
  },
): string {
  const sections = SETTINGS_SECTIONS.map((section) => {
    const fields = section.fields.map((f, i) => `<p>${input(f, i, source)}</p>`).join("");
    const masked = sectionMasked(source, section.id, options.mask);
    const body =
      options.csrf === undefined || masked
        ? `<fieldset disabled>${fields}</fieldset>${masked ? `<p class="muted">This section holds a value that looks like a secret; edit it in the file and use a secret:// reference.</p>` : ""}`
        : `<form method="post" action="/p/${seg(slug)}/settings/preview"><input type="hidden" name="csrf" value="${esc(options.csrf)}"><input type="hidden" name="section" value="${esc(section.id)}">${fields}<button type="submit">Preview the change</button></form>`;
    return `<section><h2 id="${esc(section.id)}">${esc(section.title)}</h2>${body}</section>`;
  }).join("");
  const saved =
    options.saved === undefined
      ? ""
      : `<p class="muted">Saved ${esc(SETTINGS_SECTIONS.find((s) => s.id === options.saved)?.title ?? "")}. Jobs started from now on use it.</p>`;
  return page(
    `${slug} · settings`,
    [
      [slug, `/p/${seg(slug)}`],
      ["settings", `/p/${seg(slug)}/settings`],
    ],
    `${saved}<p class="muted">From .qa/qa.project.yaml. A change is shown as a diff, checked with the schema qj uses, and saved only after you confirm it; the rest of the file and its comments stay as they are.</p>${sections}<section><h2 id="plugins">Plugins</h2><p class="muted">The plugins a project needs follow from these settings (the ticket system, code hosts, models and the rest). Check the project lists the missing ones; Check tools and its Install add them, as <code>qj setup</code> does.</p></section>`,
  );
}

/**
 * The preview of a section's change: the diff, the schema's problems, and with none a confirmation that saves exactly
 * this change if the file has not changed since.
 *
 * @param slug - The project.
 * @param preview - The section, the form's fields, the diff, the problems and the file's hash the diff was made from.
 */
export function settingsPreviewPage(
  slug: string,
  preview: {
    readonly section: string;
    readonly fields: readonly (readonly [string, string])[];
    readonly diff: readonly DiffLine[];
    readonly problems: readonly string[];
    readonly base: string;
    /** SHA-256 of the file this preview shows: a save writes exactly it. */
    readonly next: string;
    readonly notes: readonly string[];
    readonly csrf: string;
    /** Where the page belongs (default: the settings): its path under the project, its title, the file it saves. */
    readonly place?: { readonly path: string; readonly title: string; readonly file: string };
  },
): string {
  const title =
    preview.place?.title ?? SETTINGS_SECTIONS.find((s) => s.id === preview.section)?.title ?? preview.section;
  const path = preview.place?.path ?? "settings";
  const file = preview.place?.file ?? ".qa/qa.project.yaml";
  const diff =
    preview.diff.length === 0
      ? `<p>Nothing changes.</p>`
      : `<pre class="diff">${preview.diff.map((l) => `<span class="d${l.op === "+" ? "a" : l.op === "-" ? "r" : "k"}">${esc(`${l.op} ${l.text}`)}</span>`).join("\n")}</pre>`;
  const problems =
    preview.problems.length === 0
      ? ""
      : `<section class="question"><h2>Not valid</h2><ul>${preview.problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul><p>Nothing was saved. Go back and correct the section.</p></section>`;
  const confirm =
    preview.problems.length > 0 || preview.diff.length === 0
      ? ""
      : `<form method="post" action="/p/${seg(slug)}/${path}/save"><input type="hidden" name="csrf" value="${esc(preview.csrf)}"><input type="hidden" name="section" value="${esc(preview.section)}"><input type="hidden" name="base" value="${esc(preview.base)}"><input type="hidden" name="next" value="${esc(preview.next)}">${preview.fields
          .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
          .join(
            "",
          )}<label><input type="checkbox" name="confirm" value="1" required> Save this change to ${esc(file)}</label> <button type="submit">Save</button></form>`;
  return page(
    `${slug} · ${path.split("/")[0] ?? ""} · ${title}`,
    [
      [slug, `/p/${seg(slug)}`],
      [path.split("/")[0] ?? "", `/p/${seg(slug)}/${path.split("/")[0] ?? ""}`],
    ],
    `${diff}${
      preview.notes.length === 0 || preview.problems.length > 0
        ? ""
        : `<section class="question"><h2>Check before saving</h2><ul>${preview.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></section>`
    }${problems}${confirm}<p><a href="/p/${seg(slug)}/${path.split("/")[0] ?? ""}#${esc(preview.section)}">Back</a></p>`,
  );
}
