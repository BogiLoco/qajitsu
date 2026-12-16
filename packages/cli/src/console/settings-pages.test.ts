import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const TOKEN = "fictional-console-token-0123456789abcd";
const unesc = (s: string) =>
  s.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e] ?? "",
  );
/** The hidden fields of the first form posting to `action` in a page. */
const hiddenOf = (html: string, action: string): [string, string][] => {
  const form =
    new RegExp(`<form method="post" action="[^"]*${action}">(.*?)</form>`, "s").exec(html)?.[1] ?? "";
  return [...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [
    m[1] ?? "",
    unesc(m[2] ?? ""),
  ]);
};

const setup = async (options: { readonly jobs?: boolean; readonly env?: Record<string, string> } = {}) => {
  const p = await createDemoPipeline();
  cleanups.push(p.cleanup);
  const file = join(p.project, ".qa", "qa.project.yaml");
  const server = await startConsole({
    env: options.env ?? {},
    userHome: p.home,
    token: TOKEN,
    ...(options.jobs === false ? {} : { jobs: { user: "qa-lead", spawn: () => ({ pid: 1 }) } }),
  });
  cleanups.push(server.close);
  const start = new URL(server.url);
  const prefix = start.pathname.replace(/\/signin$/, "");
  const signin = await fetch(server.url, { redirect: "manual" });
  const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const get = async (path: string) =>
    (await fetch(`${start.origin}${prefix}${path}`, { headers: { cookie }, redirect: "manual" })).text();
  const post = (path: string, form: [string, string][]) =>
    fetch(`${start.origin}${prefix}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: start.origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  const csrf = /name="csrf" value="([^"]+)"/.exec(await get("/p/demo/settings"))?.[1] ?? "";
  return { p, file, get, post, csrf };
};

describe("console settings pages (REQ-WEB-13/AC3)", () => {
  it("REQ-WEB-13/AC3: settings are forms; a change is previewed as a diff and saved only after a confirmation", async () => {
    const s = await setup();
    expect(await s.get("/p/demo")).toMatch(/href="[^"]*\/p\/demo\/settings"/);
    const page = await s.get("/p/demo/settings");
    for (const title of [
      "Ticket system",
      "Code hosts and repositories",
      "Models and roles",
      "Budget",
      "Test types",
      "Browsers",
      "Mobile",
      "Plugins",
    ])
      expect(page).toContain(`>${title}</h2>`);
    expect(page).toContain('<textarea name="f0"');
    expect(page).toContain("jira:");
    const before = await readFile(s.file, "utf8");
    const mode = (await stat(s.file)).mode & 0o777;

    const preview = await s.post("/p/demo/settings/preview", [
      ["csrf", s.csrf],
      ["section", "budget"],
      ["f0", "30"],
      ["f3", "120"],
    ]);
    expect(preview.status).toBe(200);
    const html = await preview.text();
    expect(html).toContain("+   max_minutes: 30");
    expect(html).toContain("+     max_cost_usd: 120");
    expect(html).toMatch(/name="confirm" value="1" required/);
    // A preview writes nothing.
    expect(await readFile(s.file, "utf8")).toBe(before);

    const fields = hiddenOf(html, "/settings/save");
    expect((await s.post("/p/demo/settings/save", fields)).status).toBe(400);
    const saved = await s.post("/p/demo/settings/save", [...fields, ["confirm", "1"]]);
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toMatch(/\/p\/demo\/settings\?saved=budget$/);
    const after = await readFile(s.file, "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toBe(
      `${before.endsWith("\n") ? "" : "\n"}budget:\n  max_minutes: 30\n  month:\n    max_cost_usd: 120\n`,
    );
    expect((await stat(s.file)).mode & 0o777).toBe(mode);
    expect(await s.get("/p/demo/settings?saved=budget")).toContain("Saved Budget.");
  });

  it("REQ-WEB-13/AC3: an invalid change, a file changed since the preview or a secret-like value is never saved", async () => {
    const s = await setup({ env: { DEMO_USER_PASSWORD: "fictional-pass-8812" } });
    const before = await readFile(s.file, "utf8");
    // The schema qj uses rejects it: the preview says why and offers no Save.
    const invalid = await (
      await s.post("/p/demo/settings/preview", [
        ["csrf", s.csrf],
        ["section", "test-types"],
      ])
    ).text();
    expect(invalid).toContain("Not valid");
    expect(invalid).toMatch(/test_types/);
    expect(invalid).not.toContain('name="confirm"');
    const forced = await s.post("/p/demo/settings/save", [
      ["csrf", s.csrf],
      ["section", "test-types"],
      ["confirm", "1"],
      ["base", (/name="base" value="([^"]+)"/.exec(invalid) ?? [])[1] ?? ""],
    ]);
    expect(forced.status).toBe(409);

    // The file changed after the preview: the save is refused, nothing is overwritten.
    const html = await (
      await s.post("/p/demo/settings/preview", [
        ["csrf", s.csrf],
        ["section", "budget"],
        ["f0", "45"],
      ])
    ).text();
    await writeFile(s.file, `${before}\n# edited by hand\n`);
    const stale = await s.post("/p/demo/settings/save", [
      ...hiddenOf(html, "/settings/save"),
      ["confirm", "1"],
    ]);
    expect(stale.status).toBe(409);
    expect(await readFile(s.file, "utf8")).toBe(`${before}\n# edited by hand\n`);

    // A save writes exactly the change previewed: altered fields are refused.
    await writeFile(s.file, before);
    const shown = await (
      await s.post("/p/demo/settings/preview", [
        ["csrf", s.csrf],
        ["section", "budget"],
        ["f0", "45"],
      ])
    ).text();
    const tampered = hiddenOf(shown, "/settings/save").map(([k, v]): [string, string] => [
      k,
      k === "f0" ? "900" : v,
    ]);
    const refused = await s.post("/p/demo/settings/save", [...tampered, ["confirm", "1"]]);
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("not the change previewed");
    expect(await readFile(s.file, "utf8")).toBe(before);

    // A change that sends requests to another host is named before saving.
    const models = await (
      await s.post("/p/demo/settings/preview", [
        ["csrf", s.csrf],
        ["section", "models"],
        [
          "f0",
          "models:\n  providers:\n    local:\n      type: ollama\n      base_url: http://127.0.0.1:11434\n      models:\n        m: { tools: true }\n  roles:\n    default: local/m",
        ],
      ])
    ).text();
    expect(models).toContain("Check before saving");
    expect(models).toContain("to a new or changed host");

    // A value that looks like a secret (the project's own, or a credential pattern) must be a secret:// reference.
    for (const value of ["fictional-pass-8812", "sk-fictional0123456789abcdefgh"]) {
      const leaked = await (
        await s.post("/p/demo/settings/preview", [
          ["csrf", s.csrf],
          ["section", "budget"],
          ["f4", value],
        ])
      ).text();
      expect(leaked).toContain("looks like a secret");
      expect(leaked).not.toContain(value);
      expect(leaked).not.toContain('name="confirm"');
    }
    expect(
      (
        await s.post("/p/demo/settings/preview", [
          ["csrf", "wrong"],
          ["section", "budget"],
        ])
      ).status,
    ).toBe(403);
    expect(
      (
        await s.post("/p/demo/settings/preview", [
          ["csrf", s.csrf],
          ["section", "nope"],
        ])
      ).status,
    ).toBe(400);
  });

  it("REQ-WEB-13/AC3: a console without buttons shows the settings and changes nothing", async () => {
    const s = await setup({ jobs: false });
    const page = await s.get("/p/demo/settings");
    expect(page).toContain("<fieldset disabled>");
    expect(page).not.toContain("/settings/preview");
  });
});
