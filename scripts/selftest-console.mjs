// QAJitsu tests its own web console (docs/architecture/console-a1-plan.md, "Dogfood pass"): one command that sets up
// the console under test (home A, the demo app as project "demo"), starts it, and runs the hand-written packs of
// examples/console-selftest with `qj regression` in a real browser (home B). No model is called: the console's own
// "model" is a local address that accepts a connection and never answers, so a Plan job runs until it is cancelled.
//
//   pnpm build && pnpm selftest:console
//
// Everything lives in a temporary folder, removed at the end unless KEEP=1. Exit code: the regression's.
import { execFileSync, spawn } from "node:child_process";
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const { startShop } = await import(new URL("../examples/demo-shop/api/server.mjs", import.meta.url).href);
const SHOP_PASSWORD = "fictional-demo-password";
const bin = join(repo, "packages/cli/dist/bin.js");
const PORT = 48123;
const MODEL_PORT = 48124;
const lab = await mkdtemp(join(tmpdir(), "qj-selftest-"));
const homeA = join(lab, "home-a");
const homeB = join(lab, "home-b");
const app = join(lab, "app");
const qj = (home, args, options = {}) =>
  execFileSync(process.execPath, [bin, ...args], {
    env: { ...process.env, QAJITSU_HOME: home, ...options.env },
    cwd: options.cwd ?? repo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
// On GitHub Actions a failure is also an annotation, readable without the job's log.
const annotate = (lines) => {
  if (process.env.GITHUB_ACTIONS !== "true") return;
  const text = lines.join("\n").replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A");
  console.log(`::error title=console self-test::${text}`);
};
const tryQj = (home, args, options) => {
  try {
    return qj(home, args, options);
  } catch (error) {
    return String(error.stdout ?? "");
  }
};

// A model that never answers: the console's Plan job waits on it until a person cancels it.
const silent = createServer(() => undefined).listen(MODEL_PORT, "127.0.0.1");
// The demo shop the runs of the console under test call (SELF-4..6).
const shop = await startShop({ env: { DEMO_USER_PASSWORD: SHOP_PASSWORD } });

let console_;
let code;
try {
  // Home A: the demo app as project "demo" with ticket DEMO-1 and the silent model.
  await cp(join(repo, "examples/demo-shop"), app, {
    recursive: true,
    filter: (src) => !/[/\\](\.qa|\.env\.local|node_modules)$/.test(src),
  });
  const git = (args) => execFileSync("git", ["-C", app, ...args], { stdio: "ignore" });
  git(["init", "-q", "-b", "main"]); // the packs fetch with --ref app=main, whatever git's default branch is
  git(["add", "-A"]);
  git(["-c", "user.name=selftest", "-c", "user.email=selftest@example.invalid", "commit", "-qm", "init"]);
  tryQj(homeA, ["init", "demo", "--yes", "--jira-prefix", "DEMO", "--env-url", shop.url], { cwd: app });
  await mkdir(join(app, ".qa", "tickets"), { recursive: true });
  await cp(join(app, "tickets", "DEMO-1.json"), join(app, ".qa", "tickets", "DEMO-1.json"));
  // DEMO-21: DEMO-1 again, for the packs that run, watch and publish a run (SELF-4..6); DEMO-1 is SELF-1..3's.
  const demo1 = JSON.parse(await readFile(join(app, "tickets", "DEMO-1.json"), "utf8"));
  await writeFile(join(app, ".qa", "tickets", "DEMO-21.json"), JSON.stringify({ ...demo1, key: "DEMO-21" }));
  const config = join(app, ".qa", "qa.project.yaml");
  const text = await readFile(config, "utf8");
  if (!/^models:/m.test(text))
    await appendFile(
      config,
      `models:\n  providers:\n    silent:\n      type: ollama\n      base_url: http://127.0.0.1:${MODEL_PORT}\n      models:\n        never: { tools: true, structured_output: true, vision: true, context_window: 131072 }\n  roles:\n    default: silent/never\n`,
    );
  // The demo shop's account and login, as the repository's tests define them (fictional password).
  await writeFile(
    join(app, ".qa", "envs", "local.yaml"),
    `base_url: ${shop.url}\nhealth_path: /health\naccounts:\n  user:standard: { username: standard, password: secret://env/DEMO_USER_PASSWORD }\nlogin:\n  path: /auth/login\n  body: { username: "{{username}}", password: "{{password}}" }\n  token_path: token\n`,
  );
  // The lab's model never answers: no auditor or failure hints, which would wait on it.
  if (!/^verification:/m.test(await readFile(config, "utf8")))
    await appendFile(config, "verification: { auditor: off, triage: off }\n");
  // DEMO-21 approved and its specs handed over, all without a model (REQ-GEN-07): a run the packs can start.
  const qjA = (args) => qj(homeA, args, { cwd: app, env: { DEMO_USER_PASSWORD: SHOP_PASSWORD } });
  qjA(["fetch", "DEMO-21", "--ref", "app=main"]);
  const analysis = join(lab, "analysis.json");
  await writeFile(
    analysis,
    JSON.stringify({
      summary: "Cart total rounding in the cart API.",
      change_type: ["api"],
      endpoints: [{ method: "GET", path: "/cart", source: [{ kind: "ac", id: "AC1" }] }],
      screens: [],
      risks: [],
      confidence: "high",
      open_questions: [],
    }),
  );
  qjA(["plan", "DEMO-21", "--draft", join(repo, "fixtures/plans/demo-1-draft.json"), "--analysis", analysis]);
  qjA(["approve", "DEMO-21", "--version", "1"]);
  for (const id of ["TC-01", "TC-02"])
    qjA(["spec", "DEMO-21", "--case", id, "--draft", join(repo, `fixtures/specs/demo-1/${id}.spec.ts`)]);

  // The console under test.
  console_ = spawn(process.execPath, [bin, "console", "--port", String(PORT)], {
    cwd: app,
    env: { ...process.env, QAJITSU_HOME: homeA, DEMO_USER_PASSWORD: SHOP_PASSWORD },
    stdio: "ignore",
  });
  let info;
  for (let i = 0; i < 60 && info === undefined; i += 1) {
    info = await readFile(join(homeA, "console.json"), "utf8").then(JSON.parse, () => undefined);
    if (info === undefined) await new Promise((r) => setTimeout(r, 250));
  }
  if (info === undefined) throw new Error("the console did not start");

  // Home B: QAJitsu testing it.
  const selftest = join(repo, "examples/console-selftest");
  tryQj(homeB, ["init", "selftest", "--qa-dir", ".qa", "--yes"], { cwd: selftest });
  const regression = spawn(
    process.execPath,
    [
      bin,
      "--project",
      "selftest",
      "regression",
      "--from",
      "packs",
      "--env",
      `http://127.0.0.1:${PORT}${info.prefix}`,
    ],
    {
      cwd: selftest,
      env: { ...process.env, QAJITSU_HOME: homeB, CONSOLE_SELFTEST_HOME: homeA },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  let output = "";
  regression.stdout.on("data", (chunk) => {
    output += String(chunk);
    process.stdout.write(chunk);
  });
  code = await new Promise((resolve) => regression.on("exit", (c) => resolve(c ?? 3)));
  if (code !== 0)
    annotate(output.split("\n").filter((l) => /^\| SELF-|NO REGRESSIONS|REGRESSION|Error/.test(l)));
} catch (error) {
  annotate([String(error.message ?? error), String(error.stderr ?? "").slice(-2000)]);
  throw error;
} finally {
  console_?.kill("SIGTERM");
  silent.close();
  await shop.close();
  if (process.env.KEEP === "1") console.log(`Kept: ${lab}`);
  else await rm(lab, { recursive: true, force: true });
}
process.exitCode = code ?? 3;
