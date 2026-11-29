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

/**
 * Sets, or with `check` lists, the trusted publisher of every package. npm asks for a second factor on every
 * `npm trust` call, even a listing, and shows its browser approval only when it runs on the terminal itself, so each
 * call runs there and only its exit status is read: one approval per package. A listing is for the person to read.
 *
 * @param {readonly string[]} names - The published packages.
 * @param {(args: string[]) => Promise<number | null>} npm - Runs npm on the terminal and gives its exit status.
 * @param {boolean} check - Only list.
 * @returns {Promise<string[]>} The packages whose call did not succeed, with what to do.
 */
export async function trustAll(names, npm, check) {
  const problems = [];
  for (const name of names) {
    const status = await npm(check ? ["trust", "list", name] : trustArgs(name));
    if (status !== 0)
      problems.push(
        check
          ? `${name}: not listed (npm said why above)`
          : `${name}: not set by this run (npm said why above; one that already had it ends here too)`,
      );
  }
  return problems;
}

/**
 * Runs npm on the terminal itself, input and output, so it can ask for and wait on the browser approval.
 *
 * @param {string[]} args
 * @returns {Promise<number | null>} The exit status.
 */
function runNpm(args) {
  return new Promise((resolve) => {
    spawn("npm", args, { stdio: "inherit" }).on("close", resolve);
  });
}

const main = async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const check = process.argv.includes("--check");
  const names = publishablePackages(root).map((p) => p.manifest.name);
  process.stdout.write(
    `${check ? "Listing" : "Setting"} the trusted publisher of ${String(names.length)} packages. npm asks for a ` +
      "second factor on each: press ENTER when it says so and approve in the browser.\n",
  );
  const problems = await trustAll(names, runNpm, check);
  if (problems.length > 0) {
    process.stderr.write(`\n${problems.join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write(
    check
      ? `\nListed all ${String(names.length)}: each should name ${PUBLISHER.repository}, ${PUBLISHER.file} and ${PUBLISHER.environment}, and nothing else.\n`
      : `\nAll ${String(names.length)} packages trust ${PUBLISHER.repository} ${PUBLISHER.file} (${PUBLISHER.environment}).\n` +
          "Next, per docs/releasing.md: set each package to require two-factor authentication and disallow tokens, " +
          "then revoke the npm token and delete the NPM_TOKEN secret.\n",
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
