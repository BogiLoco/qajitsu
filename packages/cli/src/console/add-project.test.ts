import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobPaths, qajitsuHome, registerProject } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoPipeline } from "../../../../tests/support/cli-pipeline.js";
import type { JobSpawn } from "./jobs.js";
import { startConsole } from "./server.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const TOKEN = "fictional-console-token-0123456789abcd";

const setup = async (options: { readonly jobs?: boolean } = {}) => {
  const p = await createDemoPipeline();
  cleanups.push(p.cleanup);
  // A web app's repository somewhere else on the machine.
  const repo = await mkdtemp(join(tmpdir(), "qj-new-project-"));
  cleanups.push(() => rm(repo, { recursive: true, force: true }));
  await writeFile(join(repo, "package.json"), JSON.stringify({ dependencies: { react: "19.0.0" } }));
  const spawned: { args: readonly string[]; cwd: string }[] = [];
  const spawn: JobSpawn = (_cmd, args, opts) => {
    spawned.push({ args, cwd: opts.cwd });
    return { pid: 9100 + spawned.length };
  };
  const server = await startConsole({
    env: {},
    userHome: p.home,
    token: TOKEN,
    ...(options.jobs === false
      ? {}
      : {
          jobs: {
            user: "qa-lead",
            spawn,
            processStart: () => Date.now() - 1000,
            binPath: "/opt/qj/bin.js",
          },
        }),
  });
  cleanups.push(server.close);
  const start = new URL(server.url);
  const prefix = start.pathname.replace(/\/signin$/, "");
  const signin = await fetch(server.url, { redirect: "manual" });
  const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const get = (path: string) =>
    fetch(`${start.origin}${prefix}${path}`, { headers: { cookie }, redirect: "manual" });
  const post = (path: string, form: Record<string, string>) =>
    fetch(`${start.origin}${prefix}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: start.origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  const csrf = /name="csrf" value="([^"]+)"/.exec(await (await get("/projects/new")).text())?.[1] ?? "";
  return { p, repo: await realpath(repo), spawned, get, post, csrf, qjHome: qajitsuHome({}, p.home) };
};

describe("adding a project from the console (REQ-WEB-13/AC2)", () => {
  it("REQ-WEB-13/AC2: the repository is looked at first, init's questions are a form, then qj init runs in it as a job", async () => {
    const s = await setup();
    expect(await (await s.get("/")).text()).toMatch(/href="[^"]*\/projects\/new">Add a project/);
    const detected = await s.post("/projects/detect", { csrf: s.csrf, slug: "shop-web", folder: s.repo });
    expect(detected.status).toBe(200);
    const page = await detected.text();
    expect(page).toContain("<th>Test types</th><td>api, web</td>");
    expect(page).toContain('name="jiraUrl"');
    expect(page).toContain(`name="folder" value="${s.repo}"`);
    // Looking changes nothing and starts nothing.
    expect(s.spawned).toHaveLength(0);

    const added = await s.post("/projects/add", {
      csrf: s.csrf,
      slug: "shop-web",
      folder: s.repo,
      jiraUrl: "https://jira.example.com",
      projectKey: "SHOP",
      envUrl: "http://localhost:3000",
    });
    expect(added.status).toBe(303);
    const location = added.headers.get("location") ?? "";
    expect(location).toMatch(/\/jobs\/shop-web\/\d{8}-\d{6}-[a-z0-9]{4}$/);
    expect(s.spawned[0]).toEqual({
      args: [
        "/opt/qj/bin.js",
        "init",
        "shop-web",
        "--yes",
        "--no-use",
        "--jira-url=https://jira.example.com/",
        "--project-key=SHOP",
        "--jira-prefix=SHOP",
        "--env-url=http://localhost:3000/",
      ],
      cwd: s.repo,
    });

    // When init has ended well, its page offers the project's checks: doctor, recommendations, tools.
    const id = location.split("/").at(-1) ?? "";
    const paths = jobPaths(s.qjHome, "shop-web", id);
    const record = JSON.parse(await readFile(paths.record, "utf8")) as { pid: number };
    expect(await (await s.get(`/jobs/shop-web/${id}`)).text()).not.toContain("Next: check shop-web");
    const at = new Date().toISOString();
    await writeFile(
      paths.state,
      JSON.stringify({ pid: record.pid, processStartedAt: at, heartbeatAt: at, end: { code: 0, at } }),
    );
    const ended = await (await s.get(`/jobs/shop-web/${id}`)).text();
    expect(ended).toContain("Next: check shop-web");
    expect(ended).toContain("Recommendations");
    expect(ended).toMatch(/action="[^"]*\/p\/shop-web\/jobs"/);
    // init registered it meanwhile: its checks start at once, though the console listed projects before.
    await mkdir(join(s.repo, ".qa"), { recursive: true });
    await writeFile(
      join(s.repo, ".qa", "qa.project.yaml"),
      "project: shop-web\njira: { type: file, tickets_dir: tickets, project_key: SHOP }\n",
    );
    await registerProject(s.qjHome, { slug: "shop-web", qaDir: join(s.repo, ".qa") });
    const check = await s.post("/p/shop-web/jobs", { csrf: s.csrf, command: "doctor", variant: "" });
    expect(check.status).toBe(303);
    expect(s.spawned.at(-1)?.args.slice(1)).toEqual(["--project", "shop-web", "doctor"]);
  });

  it("REQ-WEB-13/AC2: a taken or invalid name, a folder that is not one or is QAJitsu's own, and bad answers start nothing", async () => {
    const s = await setup();
    const refused = async (form: Record<string, string>, step = "detect") => {
      const r = await s.post(`/projects/${step}`, { csrf: s.csrf, ...form });
      return { status: r.status, text: await r.text() };
    };
    expect((await refused({ slug: "Shop Web", folder: s.repo })).text).toContain("lowercase letters");
    expect((await refused({ slug: "demo", folder: s.repo })).text).toContain("exists already");
    expect((await refused({ slug: "shop", folder: "git/shop" })).text).toContain("absolute path");
    expect((await refused({ slug: "shop", folder: join(s.repo, "missing") })).text).toContain(
      "no such folder",
    );
    await mkdir(join(s.qjHome, "inside"), { recursive: true });
    expect((await refused({ slug: "shop", folder: join(s.qjHome, "inside") })).text).toContain(
      "not a folder of",
    );
    // A folder whose name starts with two dots is still inside QAJitsu's home.
    await mkdir(join(s.qjHome, "..x"), { recursive: true });
    expect((await refused({ slug: "shop", folder: join(s.qjHome, "..x") })).text).toContain(
      "not a folder of",
    );
    for (const folder of ["/", s.p.home])
      expect((await refused({ slug: "shop", folder })).text).toContain("not / or your home folder");
    const badKey = await refused({ slug: "shop", folder: s.repo, projectKey: "shop; rm" }, "add");
    expect(badKey.status).toBe(409);
    expect(badKey.text).toContain("project key");
    const badUrl = await refused({ slug: "shop", folder: s.repo, jiraUrl: "javascript:alert(1)" }, "add");
    expect(badUrl.status).toBe(409);
    expect(s.spawned).toHaveLength(0);
    expect((await s.post("/projects/detect", { csrf: "wrong", slug: "shop", folder: s.repo })).status).toBe(
      403,
    );
  });

  it("REQ-WEB-13/AC2: a console without buttons offers no way to add a project", async () => {
    const s = await setup({ jobs: false });
    expect(await (await s.get("/")).text()).not.toContain("Add a project");
    expect((await s.get("/projects/new")).status).toBe(404);
  });
});
