import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runConsole } from "../commands/console.js";
import { createProgram } from "../program.js";
import { startConsole } from "./server.js";
import {
  SIGNIN_TTL_MS,
  consumeSigninToken,
  createSigninToken,
  readConsoleInfo,
  signinFile,
  signinUrl,
} from "./signin.js";

const dirs: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const home = async () => {
  const d = await mkdtemp(join(tmpdir(), "qj-signin-"));
  dirs.push(d);
  return d;
};
const T0 = new Date("2026-12-06T21:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
/** The console a link is made for. */
const CONSOLE = {
  schema: 1,
  port: 41234,
  prefix: "/abcdefghijkl",
  pid: 4242,
  startedAt: T0.toISOString(),
} as const;

describe("console discovery and one-time sign-in links (REQ-WEB-01/AC4, ADR-0020)", () => {
  it("REQ-WEB-01/AC4: a sign-in link signs in once and only within 60 seconds", async () => {
    const qj = await home();
    const token = await createSigninToken(qj, T0, CONSOLE);
    expect(await consumeSigninToken(qj, token, later(SIGNIN_TTL_MS), CONSOLE)).toBe(true);
    // Used: the same link signs nobody in again.
    expect(await consumeSigninToken(qj, token, later(1000), CONSOLE)).toBe(false);
    const stale = await createSigninToken(qj, T0, CONSOLE);
    expect(await consumeSigninToken(qj, stale, later(SIGNIN_TTL_MS + 1), CONSOLE)).toBe(false);
    // An expired link is gone too, so it cannot be tried with a turned-back clock.
    expect(await consumeSigninToken(qj, stale, T0, CONSOLE)).toBe(false);
    expect(await consumeSigninToken(qj, "not-a-token", T0, CONSOLE)).toBe(false);
    expect(await consumeSigninToken(qj, "", T0, CONSOLE)).toBe(false);
  });

  it("REQ-WEB-01/AC4: the token is never stored; its file is private and named by its hash", async () => {
    const qj = await home();
    const token = await createSigninToken(qj, T0, CONSOLE);
    const file = signinFile(qj, token);
    expect(file).not.toContain(token);
    expect(await readFile(file, "utf8")).not.toContain(token);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(qj, "console", "signin"))).mode & 0o777).toBe(0o700);
  });

  it("REQ-WEB-01/AC4: a sign-in file that others can read or that is a link is refused and removed", async () => {
    const qj = await home();
    const open = await createSigninToken(qj, T0, CONSOLE);
    await chmod(signinFile(qj, open), 0o644);
    expect(await consumeSigninToken(qj, open, T0, CONSOLE)).toBe(false);
    // A link planted under the hash name pointing at a file the attacker controls.
    const linked = await createSigninToken(qj, T0, CONSOLE);
    const elsewhere = join(qj, "elsewhere.json");
    await writeFile(elsewhere, await readFile(signinFile(qj, linked), "utf8"), { mode: 0o600 });
    await rm(signinFile(qj, linked));
    await symlink(elsewhere, signinFile(qj, linked));
    expect(await consumeSigninToken(qj, linked, T0, CONSOLE)).toBe(false);
  });

  it("REQ-WEB-01/AC4: a link made for one console signs nobody into another", async () => {
    const qj = await home();
    const token = await createSigninToken(qj, T0, CONSOLE);
    expect(
      await consumeSigninToken(qj, token, T0, { ...CONSOLE, startedAt: later(1000).toISOString() }),
    ).toBe(false);
    const other = await createSigninToken(qj, T0, CONSOLE);
    expect(await consumeSigninToken(qj, other, T0, { ...CONSOLE, port: 41235 })).toBe(false);
  });

  it("REQ-WEB-01/AC4: a token file taken over by rename or a hard link signs nobody in", async () => {
    const qj = await home();
    // An attacker with write access to the folder gives a pending file the name of a token they chose.
    const victim = await createSigninToken(qj, T0, CONSOLE);
    const chosen = "attacker-chosen-token-0123456789";
    await rename(signinFile(qj, victim), signinFile(qj, chosen));
    // The renamed file is the victim's own, private and valid: only its content can tell it was made for another token.
    expect(await consumeSigninToken(qj, chosen, T0, CONSOLE)).toBe(false);
    const linked = await createSigninToken(qj, T0, CONSOLE);
    await link(signinFile(qj, linked), signinFile(qj, "hard-linked-token-0123456789ab"));
    expect(await consumeSigninToken(qj, "hard-linked-token-0123456789ab", T0, CONSOLE)).toBe(false);
    // The attempt removed the second name; the victim's own link still works for the victim.
    expect(await consumeSigninToken(qj, linked, T0, CONSOLE)).toBe(true);
  });

  it("REQ-WEB-01/AC4: sign-in folders others can open are closed again; a linked folder is refused", async () => {
    const qj = await home();
    await mkdir(join(qj, "console", "signin"), { recursive: true });
    await chmod(join(qj, "console", "signin"), 0o777);
    await chmod(join(qj, "console"), 0o777);
    const token = await createSigninToken(qj, T0, CONSOLE);
    expect((await stat(join(qj, "console", "signin"))).mode & 0o777).toBe(0o700);
    expect((await stat(join(qj, "console"))).mode & 0o777).toBe(0o700);
    expect(await consumeSigninToken(qj, token, T0, CONSOLE)).toBe(true);

    const linkedHome = await home();
    const theirs = await home();
    await symlink(theirs, join(linkedHome, "console"));
    await expect(createSigninToken(linkedHome, T0, CONSOLE)).rejects.toThrow(/not a private folder/);
    expect(await consumeSigninToken(linkedHome, "some-token-0123456789abcd", T0, CONSOLE)).toBe(false);
  });

  it("REQ-WEB-01/AC4: links nobody opened are cleared when the next one is made", async () => {
    const qj = await home();
    const old = await createSigninToken(qj, T0, CONSOLE);
    await createSigninToken(qj, later(SIGNIN_TTL_MS + 1), CONSOLE);
    await expect(stat(signinFile(qj, old))).rejects.toThrow();
  });

  it("REQ-WEB-01/AC4: a running console announces itself in console.json without its token, and removes it when it stops", async () => {
    const qj = await home();
    const server = await startConsole({ env: { QAJITSU_HOME: qj }, userHome: qj, token: "x".repeat(32) });
    closers.push(server.close);
    const info = await readConsoleInfo(qj);
    const printed = new URL(server.url);
    expect(info).toMatchObject({ port: Number(printed.port), pid: process.pid });
    expect(printed.pathname).toBe(`${info?.prefix ?? ""}/signin`);
    const raw = await readFile(join(qj, "console.json"), "utf8");
    expect(raw).not.toContain("x".repeat(32));
    expect((await stat(join(qj, "console.json"))).mode & 0o777).toBe(0o600);

    // A second browser signs in with a fresh link; the link works once.
    const link = signinUrl(
      info ?? { schema: 1, port: 0, prefix: "/x", pid: 1, startedAt: T0.toISOString() },
      await createSigninToken(
        qj,
        new Date(),
        info ?? { schema: 1, port: 1, prefix: "/abcdefghijkl", pid: 1, startedAt: T0.toISOString() },
      ),
    );
    const first = await fetch(link, { redirect: "manual" });
    expect(first.status).toBe(303);
    expect(first.headers.get("set-cookie")).toMatch(/^qj_console_\d+=/);
    expect((await fetch(link, { redirect: "manual" })).status).toBe(403);

    await server.close();
    closers.splice(0);
    expect(await readConsoleInfo(qj)).toBeUndefined();
  });

  it("REQ-WEB-01/AC4: qj console --signin-url prints a fresh link for the running console, or says none runs", async () => {
    const qj = await home();
    const out: string[] = [];
    const io = {
      write: (t: string) => out.push(t),
      writeError: (t: string) => out.push(t),
      cwd: qj,
    };
    const ports = { env: { QAJITSU_HOME: qj }, home: qj } as unknown as Parameters<typeof runConsole>[2];
    expect(await runConsole({ signinUrl: true }, io, ports)).toBe(3);
    expect(out.join("")).toContain("No QAJitsu console is running");

    const server = await startConsole({ env: { QAJITSU_HOME: qj }, userHome: qj, token: "y".repeat(32) });
    closers.push(server.close);
    out.length = 0;
    expect(await runConsole({ signinUrl: true }, io, ports)).toBe(0);
    const link = out.join("").trim();
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/signin\?token=[\w-]+$/);
    expect((await fetch(link, { redirect: "manual" })).status).toBe(303);
  });

  it("REQ-WEB-01/AC1: the console needs no project selected: a fresh home has none (dogfood C1)", async () => {
    const qj = await home();
    let out = "";
    let code = 0;
    await createProgram("1.0.0", {
      write: (t) => (out += t),
      writeError: (t) => (out += t),
      cwd: qj,
      nodeVersion: "v22.22.0",
      setExitCode: (c) => (code = c),
      ports: {
        env: { QAJITSU_HOME: qj },
        home: qj,
        now: () => T0,
        random: () => 0,
        fetch: globalThis.fetch,
        gitExec: () => Promise.resolve({ stdout: "", stderr: "" }),
      },
    })
      .exitOverride()
      .parseAsync(["node", "qj", "console", "--signin-url"]);
    expect(out).not.toContain("PROJECT_NOT_SELECTED");
    expect(out).toContain("No QAJitsu console is running");
    expect(code).toBe(3);
  });

  it("REQ-WEB-01/AC4: under its path the console answers a health check without sign-in, and tells nothing else", async () => {
    const qj = await home();
    const server = await startConsole({ env: { QAJITSU_HOME: qj }, userHome: qj, token: "z".repeat(32) });
    closers.push(server.close);
    const url = new URL(server.url);
    const prefix = url.pathname.replace(/\/signin$/, "");
    const health = await fetch(`${url.origin}${prefix}/health`);
    expect(health.status).toBe(200);
    expect(await health.text()).toBe("ok\n");
    expect((await fetch(`${url.origin}/health`)).status).toBe(404);
    expect((await fetch(`${url.origin}${prefix}/`)).status).toBe(403);
  });

  it("REQ-WEB-01/AC3: console pages let the browser send their own Origin with a form, and no referrer to other sites (dogfood C4)", async () => {
    const qj = await home();
    const server = await startConsole({ env: { QAJITSU_HOME: qj }, userHome: qj, token: "w".repeat(32) });
    closers.push(server.close);
    const signin = await fetch(server.url, { redirect: "manual" });
    const cookie = (signin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const url = new URL(server.url);
    const page = await fetch(`${url.origin}${url.pathname.replace(/\/signin$/, "")}/`, {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
  });
});
