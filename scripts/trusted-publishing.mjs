#!/usr/bin/env node
// npm trusted publishing (REQ-GEN-15/AC6): every published package accepts a publish only from the Release workflow
// of this repository in its npm-publish environment, which proves itself with its OIDC token; no npm token is needed.
// Run once by a maintainer after `npm login` (an account that may change the packages' settings, npm 11.10 or later):
//   node scripts/trusted-publishing.mjs           sets the trusted publisher where it is missing, then checks all
//   node scripts/trusted-publishing.mjs --check   only checks; exits 1 when a package lacks it or trusts another
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { publishablePackages } from "./release-check.mjs";

/** The one publisher every package trusts. */
export const PUBLISHER = { repository: "BogiLoco/qajitsu", file: "release.yml", environment: "npm-publish" };

/**
 * Arguments of `npm trust github` that make the Release workflow the trusted publisher of a package.
 *
 * @param {string} name - The package.
 */
export const trustArgs = (name) => [
  "trust",
  "github",
  name,
  "--file",
  PUBLISHER.file,
  "--repository",
  PUBLISHER.repository,
  "--environment",
  PUBLISHER.environment,
  "--allow-publish",
  "--yes",
];

/** Every string inside a value, at any depth. */
const strings = (value) =>
  typeof value === "string"
    ? [value]
    : value !== null && typeof value === "object"
      ? Object.values(value).flatMap(strings)
      : [];

/**
 * Reads `npm trust list --json`: the trusted publishers that are the Release workflow, and the others. An entry is the
 * Release workflow when its values name this repository, `release.yml` (alone or as a workflow path) and the
 * npm-publish environment; anything else, another repository, workflow or environment, could publish too.
 *
 * @param {string} output - The command's standard output.
 * @returns {{ ours: number, others: number }}
 */
export function readTrust(output) {
  const text = output.trim();
  if (text === "") return { ours: 0, others: 0 };
  const parsed = JSON.parse(text);
  const list = Array.isArray(parsed)
    ? parsed
    : (Object.values(parsed ?? {}).find((v) => Array.isArray(v)) ?? [parsed]);
  let ours = 0;
  for (const entry of list) {
    const values = strings(entry).map((s) => s.toLowerCase());
    const isOurs =
      values.includes(PUBLISHER.repository.toLowerCase()) &&
      values.some((v) => v === PUBLISHER.file || v.endsWith(`/${PUBLISHER.file}`)) &&
      values.includes(PUBLISHER.environment);
    if (isOurs) ours += 1;
  }
  return { ours, others: list.length - ours };
}

/**
 * The line of npm's error output that says what went wrong, not where its log is.
 *
 * @param {string} stderr
 */
export function npmError(stderr) {
  const lines = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("npm error") && !l.includes("A complete log of this run"));
  return lines.at(-1) ?? (stderr.trim() || "no output");
}

/**
 * Checks, and unless `check` sets, the trusted publisher of every package. npm asks for a second factor on every
 * `npm trust` call, even a listing, so each call is one approval in the browser: setting makes one call per package
 * (and lists only when that call fails, to tell "already set" from a refusal); checking makes one.
 *
 * @param {readonly string[]} names - The published packages.
 * @param {(args: string[]) => Promise<{ status: number | null, stdout: string, stderr: string }>} npm - Runs npm where
 *   the person sees its prompts and can answer them.
 * @param {boolean} check - Only check.
 * @returns {Promise<string[]>} One problem per package that does not trust exactly the Release workflow.
 */
export async function trustAll(names, npm, check) {
  const problems = [];
  for (const name of names) {
    if (!check && (await npm(trustArgs(name))).status === 0) continue;
    const r = await npm(["trust", "list", name, "--json"]);
    const trust = r.status === 0 ? readTrust(r.stdout) : { error: npmError(r.stderr) };
    if ("error" in trust) problems.push(`${name}: npm trust failed: ${trust.error}`);
    else if (trust.ours === 0) problems.push(`${name}: the Release workflow is not its trusted publisher`);
    else if (trust.others > 0)
      problems.push(`${name}: ${String(trust.others)} other trusted publisher(s); revoke them on npmjs.com`);
  }
  return problems;
}

/**
 * Runs npm with the terminal's input and its output shown as it comes, so its "open this URL to authenticate, press
 * ENTER" prompt reaches the person; standard output and error are also kept, to be read afterwards.
 *
 * @param {string[]} args
 */
function runNpm(args) {
  return new Promise((resolve) => {
    const child = spawn("npm", args, { stdio: ["inherit", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
      process.stdout.write(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
      process.stderr.write(d);
    });
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

const main = async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const check = process.argv.includes("--check");
  const names = publishablePackages(root).map((p) => p.manifest.name);
  process.stdout.write(
    `${check ? "Checking" : "Setting"} the trusted publisher of ${String(names.length)} packages. npm asks for a ` +
      "second factor on each: open the link it prints (or press ENTER) and approve in the browser.\n",
  );
  const problems = await trustAll(names, runNpm, check);
  if (problems.length > 0) {
    process.stderr.write(`\n${problems.join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `\nAll ${String(names.length)} packages trust ${PUBLISHER.repository} ${PUBLISHER.file} (${PUBLISHER.environment}).\n` +
      "Next, per docs/releasing.md: set each package to require two-factor authentication and disallow tokens, " +
      "then revoke the npm token and delete the NPM_TOKEN secret.\n",
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
