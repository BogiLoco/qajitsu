<p align="center">
  <img src="docs/assets/qajitsu-logo.jpg" alt="QAJitsu: a robot in a white gi with a black belt pins a grumpy software bug to the mat" width="300">
</p>

<h3 align="center">The Ancient Art of Agentic QA</h3>

<p align="center">
  <em>AI that tests your tickets, and cannot lie about the result.</em><br>
  Ticket in → a test plan you approve → API, web and mobile tests → evidence and a verified result back on the ticket.
</p>

<p align="center">
  <a href="#2-installation-and-first-setup">Install</a> ·
  <a href="#3-the-flow-step-by-step">The flow</a> ·
  <a href="#6-command-reference">Commands</a> ·
  <a href="#12-try-it-on-the-demo-shop">Try the demo</a> ·
  <a href="docs/guides/ci-cd.md">CI/CD</a>
</p>

<p align="center">
  <img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-1f2a5c">
  <img alt="Node.js 22+" src="https://img.shields.io/badge/node-22%2B-22c55e">
  <img alt="Tests: API, web, Android" src="https://img.shields.io/badge/tests-API%20%C2%B7%20web%20%C2%B7%20Android-1f2a5c">
  <img alt="Models: Claude, GPT, Gemini, LiteLLM, OpenRouter, Ollama" src="https://img.shields.io/badge/models-Claude%20%C2%B7%20GPT%20%C2%B7%20Gemini%20%C2%B7%20LiteLLM%20%C2%B7%20OpenRouter%20%C2%B7%20Ollama-22c55e">
  <a href="https://www.npmjs.com/package/@qajitsu/cli"><img alt="npm: @qajitsu/cli" src="https://img.shields.io/npm/v/@qajitsu/cli?label=npm"></a>
  <a href="https://github.com/BogiLoco/qajitsu/pkgs/container/qajitsu"><img alt="Image: ghcr.io/bogiloco/qajitsu" src="https://img.shields.io/badge/image-ghcr.io%2Fbogiloco%2Fqajitsu-1f2a5c"></a>
</p>

---

**Give QAJitsu a ticket.** It reads the ticket and the code that changed (GitHub, GitLab or a local repository),
proposes a test plan for you to approve, runs API, web and mobile tests, collects evidence (requests and responses,
screenshots, videos, logs) and posts a computed test matrix back to the ticket.

|                                | Why it is different                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🥋 **AI plans, code judges**   | Agents analyse the change and write the tests; a deterministic runner decides PASSED or FAILED. No model can mark a test as passed.                                 |
| ✅ **You stay in charge**      | Nothing runs before the plan is approved (by you, or by a model step your project chose, always marked), and nothing reaches the ticket before you see the preview. |
| 🔍 **Evidence for every step** | Requests and responses, screenshots, videos, traces and logs, hashed in a manifest and linked from the report.                                                      |
| 🐞 **Proven on seeded bugs**   | A demo shop with eight hidden bugs: each one must end FAILED, and PASSED without it.                                                                                |

```sh
qj fetch SHOP-482          # ticket + the code change, at its exact commit
qj plan SHOP-482           # agents write a plan with a source for every case; you accept it
qj run SHOP-482 --build    # tests run against the app built from that commit
qj publish SHOP-482        # after your preview: the matrix and evidence go to the ticket
```

> Status: all ten roadmap stages are implemented ([docs/STATUS.md](docs/STATUS.md)). Released on npm
> (`@qajitsu/cli`) and as a signed image (`ghcr.io/bogiloco/qajitsu`), from CI with provenance
> ([docs/releasing.md](docs/releasing.md)).

The one idea behind everything: **agents plan and write tests; deterministic code executes and judges.** An AI model
never decides whether a test passed. A FAILED test stays FAILED, missing evidence is never PASSED, and the extra
checks (auditor, canary) can only make a result worse, never better.

---

## Contents

1. [How it works](#1-how-it-works)
2. [Installation and first setup](#2-installation-and-first-setup)
3. [The flow, step by step](#3-the-flow-step-by-step)
4. [Projects](#4-projects)
5. [Knowledge base](#5-knowledge-base)
6. [Command reference](#6-command-reference)
7. [Statuses and exit codes](#7-statuses-and-exit-codes)
8. [What QAJitsu writes to disk](#8-what-qajitsu-writes-to-disk)
9. [Configuration (`.qa/`)](#9-configuration-qa)
10. [Additional features](#10-additional-features)
11. [Why you can trust the results](#11-why-you-can-trust-the-results)
12. [Try it on the demo shop](#12-try-it-on-the-demo-shop)
13. [Tuning and extending](#13-tuning-and-extending)
14. [For contributors](#14-for-contributors)

---

## 1. How it works

<p align="center">
  <img src="docs/assets/qajitsu-flow.png" alt="QAJitsu flow: set up (init, secrets, doctor, knowledge, status), plan (fetch, plan, review), run (frozen plan, author, sandboxed run, verdict by code, live watch), report (evidence, publish, bug), keep (promote, regression, release)" width="900">
</p>

<sub>Diagram source: <a href="docs/assets/qajitsu-flow.mmd">docs/assets/qajitsu-flow.mmd</a>, re-render with <code>node scripts/render-diagrams.mjs</code>.</sub>

<p align="center"><sub>🟩 you decide &nbsp;·&nbsp; 🟪 AI agents propose &nbsp;·&nbsp; 🟦 deterministic code executes and judges</sub></p>

| Step                                 | Who                         | What it produces                                             | Where it lives (in the run folder)                             |
| ------------------------------------ | --------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------- |
| `qj init` / `qj setup` / `qj doctor` | **you** once, code checks   | the project, its `.qa/` folder, its tools, a readiness check | `~/.qajitsu/projects/<slug>/`, `.qa/`, `~/.qajitsu/toolchain/` |
| `qj fetch`                           | code                        | the ticket, the change, worktrees, manual test cases         | `ticket/`, `repos/`, `imported/`                               |
| `qj plan`                            | AI agents                   | analysis and plan versions with sources                      | `analysis.json`, `plan/`, `map/`                               |
| `qj explore` / `qj explore review`   | AI agent, then **you**      | optional: what the app does now; the items you accept        | `explore/<session>/`                                           |
| review / `qj approve`                | **you** (and model steps)   | the frozen plan, its SHA-256 and every approval decision     | `plan/plan.approved.yaml`, `run.json`, the journal             |
| `qj run` (author)                    | AI agent                    | one spec per case, checked by code                           | `specs/`                                                       |
| `qj run` (execution)                 | code                        | assertions, evidence with hashes                             | `results/`, `evidence/`                                        |
| `qj watch`                           | you                         | live progress and the latest screenshot per case             | `live/` (preview, not evidence)                                |
| `qj run` (verdict)                   | code                        | statuses, gates, auditor and canary records, reports         | `checks/`, `report/`                                           |
| `qj evidence`                        | you                         | the report, failed steps, screenshots, videos, traces        | `report/report.html`                                           |
| `qj publish`                         | **you** confirm, code posts | the ticket comment and the evidence zip                      | the ticket                                                     |
| `qj bug`                             | **you** confirm, code posts | a bug per FAILED case, written from the run                  | ticket system, `run.json`                                      |
| `qj promote`                         | **you** confirm, code posts | a PR/MR with the PASSED specs and their expectations         | tests repository                                               |
| `qj regression`                      | code                        | the promoted packs run again, no models                      | `exports/regression/`                                          |
| `qj release`                         | code                        | readiness of every ticket of a fix version or sprint         | `exports/releases/`                                            |

Every ticket gets a **run folder** in its project (`~/.qajitsu/projects/<project>/runs/<TICKET>/<RUN-ID>/`). Each command continues the latest run of the
ticket unless you pass `--run <id>`. A new `qj fetch` starts a new run.

---

## 2. Installation and first setup

### Requirements

| Needed for | What                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| everything | Node.js 22.12 or newer and git; pnpm (`corepack enable`) only to build from source                                                         |
| web tests  | the Playwright browsers of the web matrix                                                                                                  |
| `--build`  | Docker with Compose v2 (for `kind: compose` services); not needed for `kind: process`                                                      |
| Android    | Java 17+, the Android SDK (platform tools, emulator, a system image, an AVD), Appium with the UiAutomator2 driver                          |
| iOS        | a Mac with Xcode, or a device farm (`mobile.ios.farm`)                                                                                     |
| models     | an API key of a provider (Anthropic, OpenAI, Google, OpenRouter, a LiteLLM or other OpenAI-compatible gateway) or a local model via Ollama |

Everything except Node.js, git, pnpm and the model key is installed by **`qj setup`** at the versions QAJitsu is tested
with ([Install the tools](#install-the-tools-qj-setup)); tools you already have at a compatible version are used as they are.

Linux and macOS are supported (CI runs on both). Windows: use WSL 2.

### Try it in one command

```sh
docker run --rm ghcr.io/bogiloco/qajitsu demo
```

The official image runs the whole flow on the demo shop offline, with recorded model answers: the clean app PASSES,
the seeded bug fails TC-01. It is built for amd64 and arm64 from each release, signed,
and ships with an SBOM and build provenance; [docs/releasing.md](docs/releasing.md#the-release-image) shows how to
check it. Use it for your project by digest:

```sh
docker run --rm -v "$PWD:/work" -e JIRA_TOKEN -e QAJITSU_IMAGE_DIGEST=sha256:<digest> \
  ghcr.io/bogiloco/qajitsu@sha256:<digest> run SHOP-482 --env staging
```

With local models instead of a model key, `qj stack init` writes one Compose file for QAJitsu, Ollama and the models
its roles need, all pinned by digest: `docker compose up -d --wait`, then `docker compose run --rm qajitsu run
SHOP-482` ([docs/guides/stack.md](docs/guides/stack.md)).

### Install `qj`

```sh
npm install -g @qajitsu/cli      # or try it without installing: npx @qajitsu/cli --version
qj --version
```

It installs the CLI with the core adapters only. The plugins a project needs (runners, Jira, GitHub, GitLab, knowledge
stores) are installed by `qj init` and `qj setup`, or by hand with `qj plugin add <id>`. `qj init` takes them from the
registry this machine's toolchain settings name, never one a repository's `.qa/toolchain.yaml` names.

### Or build it from this repository

```sh
git clone <this repository> qajitsu && cd qajitsu
pnpm install
pnpm build
alias qj="node $PWD/packages/cli/dist/bin.js"      # or: cd packages/cli && pnpm link --global
qj --version
```

`qajitsu` and `qj` are the same command. Inside this repository `pnpm qajitsu <command>` works too. For CI, use the
release image above (`ghcr.io/bogiloco/qajitsu`, by digest); `ci/docker/Dockerfile` builds one from this repository.

### Onboard your project

Run these in **your** repository (the one with the application or its tests):

```sh
qj init shop           # registers project "shop" in ~/.qajitsu and creates .qa/ (asks for the ticket system; detects git host,
                       # docker-compose, OpenAPI, test types); the project becomes the active one
                       # (already have .qa/? `qj init shop --qa-dir ./.qa`; more projects: see "Projects")
# put the secrets into .env.local next to .qa/ (never commit it):
#   JIRA_EMAIL=...  JIRA_TOKEN=...  GITHUB_TOKEN=...  ANTHROPIC_API_KEY=...
qj setup               # installs what .qa/ needs (browsers, Docker, Java, Android SDK + emulator, Appium, Xcode)
                       # at tested versions into ~/.qajitsu/toolchain; your compatible tools are used as they are
qj doctor --online     # checks Node, config, secrets, Docker, mobile tooling, ticket system and code host access;
                       # lists the version of every tool and of the application under test (--fix runs qj setup)
qj doctor --models     # optional: one real call per configured model role (and the approval model); only models
qj knowledge add docs/ # optional: documentation the agents may search (see "Knowledge base")
```

**Just an API key?** Put `ANTHROPIC_API_KEY=...`, `OPENAI_API_KEY=...` or `GEMINI_API_KEY=...` into `.env.local`
next to where `.qa/` will be (or export it) before `qj init`: init finds the key by its name (never reading or printing
the value), proposes a model for every role and a cheaper one with vision as the auditor (Claude Sonnet 5.5 and Haiku
5.5, GPT-6.1 Sol and GPT-6 Luna, or Gemini 4 Argon and Gemini 3.8 Flash) and a spending limit of $5 per run
(`budget.max_cost_usd`), and writes them after your yes. Context windows and prices of these providers' models are
built in, so costs show in dollars; a model without a known price shows its cost as unknown, never $0, and reaching
the limit stops the model stages (BLOCKED) and the remaining cases (NOT_RUN).

**A gateway?** An `OPENROUTER_API_KEY` sets OpenRouter up the same way (Claude Sonnet for every role, GPT-4o mini as
the auditor). `LITELLM_API_KEY` with `LITELLM_BASE_URL` adds your LiteLLM gateway; its model names go in
`models.roles`. Either way QAJitsu reads each model's context window, tools, vision and prices from the gateway
itself, and `qj doctor --models` shows where every value came from
([guide](docs/guides/models-and-verification.md#gateways-litellm-and-openrouter)).

Secrets are never written into `.qa/`: the configuration holds references like `secret://env/JIRA_TOKEN`, resolved
from the environment or `.env.local` and masked everywhere (logs, evidence, reports, ticket comments). Teams with a secret
manager add it under `secrets:` in `qa.project.yaml` and reference values directly:

| Provider              | Configuration (`secrets:`)                                               | Reference                               |
| --------------------- | ------------------------------------------------------------------------ | --------------------------------------- |
| HashiCorp Vault KV v2 | `vault: { address, mount, namespace?, token: secret://env/VAULT_TOKEN }` | `secret://vault/<path>#<field>`         |
| Doppler               | `doppler: { project, config, token: secret://env/DOPPLER_TOKEN }`        | `secret://doppler/<NAME>`               |
| 1Password (`op` CLI)  | `op: {}`                                                                 | `secret://op/<vault>/<item>/<field>`    |
| AWS Secrets Manager   | `aws: { region, profile? }` (AWS CLI and its usual credentials)          | `secret://aws/<secret-id>[#<json-key>]` |
| Google Secret Manager | `gcp: { project }` (`gcloud` and its login)                              | `secret://gcp/<name>[@<version>]`       |

A secret manager's own token always comes from `secret://env/...`; CLIs run with argument arrays and only their own
environment variables.

### Install the tools: `qj setup`

`qj setup` reads `.qa/` and installs only what the project needs: the browsers of the web matrix, Docker for compose
services, Java and the Android SDK packages (platform tools; platform and build tools when the app is built from the
worktree; emulator, system image and AVD when an emulator is configured), Appium and its drivers when QAJitsu starts
Appium, and Xcode for local iOS.

- **Pinned versions.** Java is Eclipse Temurin 17.0.20.1+1, the Android command-line tools 23.0, Appium 3.8.0 with
  UiAutomator2 8.7.0 and XCUITest 12.16.0, the browsers of QAJitsu's Playwright. Every download is resumable and
  verified against the publisher's checksum before it is used, and installed atomically.
- **Your tools stay yours.** A tool you have at a compatible version (Java 17+, Appium 3, Docker 24+ with Compose v2,
  Xcode 15+, an SDK with every needed package) is used as it is. One that is not compatible is never changed:
  `qj doctor` tells you, and `qj setup` installs a compatible copy next to it.
- **One copy per machine.** Managed tools live in `~/.qajitsu/toolchain/<tool>/<version>/`, shared by every project;
  each project records which tools it uses (`~/.qajitsu/projects/<slug>/toolchain.json`). QAJitsu passes them to the
  processes it starts (`JAVA_HOME`, `ANDROID_HOME`, `ANDROID_AVD_HOME`, `APPIUM_HOME`, `PATH`) and never edits your
  shell profile. Docker (Colima with the Compose plugin on macOS, Docker Engine on Linux) and Xcode (through
  `xcodes`) are installed once for the machine and never removed by QAJitsu.
- **Checks first.** The processor (arm64 or x86_64 system images), hardware virtualisation (HVF, KVM), memory and free
  disk are checked before anything is downloaded; when the emulator cannot run on the machine, setup stops and points
  to a device farm. Two setups cannot run at once.
- **Proved to work.** After installing, Java must run, sdkmanager must list its packages, the emulator's acceleration
  check must pass, Appium must list its drivers, each browser must start (`--smoke` also boots the emulator once).
  Nothing is reported ready that did not pass; usage analytics of Homebrew and the emulator are off.

```sh
qj setup --check                 # the plan: what, which version, from where, how big; nothing changes (--json too)
qj setup                         # asks for the licences and every download over 100 MB
qj setup --yes                   # no questions: licences accepted on your behalf and listed in the output
qj setup --only java,android     # only these tools (--skip leaves some out)
qj setup --version java=21       # another version next to the current one (also in .qa/toolchain.yaml)
qj setup --reinstall android     # install again what QAJitsu installed
qj setup --uninstall appium      # remove what QAJitsu installed (--uninstall --all: everything, never Docker or Xcode)
qj setup --download /media/qj    # collect everything for an offline machine of the same system ...
qj setup --from /media/qj        # ... and install it there, every folder checked against the bundle's digest
qj doctor --fix --yes            # run qj setup for whatever doctor found missing
qj doctor --recommend            # what this application's tests need, with sizes; installs after a yes
```

Versions per project, private mirrors, a proxy and a company CA go in `.qa/toolchain.yaml` (or for the whole machine in
`~/.qajitsu/toolchain.yaml`; the project's values win):

```yaml
versions: { java: "21", appium: 3.8.0, android: { platform: 35, build_tools: 35.0.0 } }
sources:
  npm_registry: https://npm.example.com/repository/npm/ # Appium and its drivers
  npm_token: secret://env/NPM_TOKEN # passed in the environment, never written to disk
  playwright_host: https://mirror.example.com/playwright
  java_mirror: https://mirror.example.com/adoptium # replaces https://github.com/adoptium
  android_mirror: https://mirror.example.com/android/repository
  homebrew_bottle_domain: https://mirror.example.com/homebrew-bottles
network: { proxy: http://proxy.example.com:3128, no_proxy: [localhost], ca_certs: company-ca.pem }
```

`qj doctor --online` checks that every configured source answers.

---

## 3. The flow, step by step

### Step 0: pick the project (and feed it documentation)

```sh
qj status                                  # which project, is it ready, what is in progress and what to run next
qj use shop                                # switch project (or pass --project shop, or a ticket key with its prefix)
qj knowledge add docs/ confluence:SHOP     # optional, once: documentation the analyst and planner may search
qj knowledge sync                          # later: only changed files and pages are processed
```

**When:** at the start of the day or when you switch to another system under test. Every command prints the
project it works in (`Project: shop (active project)`); runs, caches, exports and the knowledge base stay in that
project's home. Details: [Projects](#4-projects), [Knowledge base](#5-knowledge-base).

### Step 1: fetch the ticket and the change

```sh
qj fetch SHOP-482
```

**When:** whenever you start testing a ticket, and again when the code changed (a new run starts).
**What it does:** downloads the ticket (summary, description, acceptance criteria, comments), finds the linked PRs/MRs
(the ticket's development panel, ticket key in branch names or titles), stores their diffs and review comments, and checks
out every repository **at the exact commit of the change** into the run folder. If nothing is linked, pass the
change yourself: `--pr <GitHub URL>`, `--mr <GitLab URL>` or `--ref <repo>=<branch|tag|sha>`. Code that is not committed yet is tested with
`--ref <repo>=@working-tree` (local repositories): it is frozen into an exact version first. A tests repository
(`role: tests`) is checked out too, so the planner sees what is already covered. With `test_cases:` configured it
also imports the **existing manual test cases** linked to the ticket (Xray, Zephyr Scale, TestRail or a CSV/Excel
file) into `imported/cases.json`; a source that cannot be reached is reported and fetching continues without it.

### Optional: explore before planning

```sh
qj env up SHOP-482 --detach                 # or an allowlisted environment with --env
qj explore SHOP-482 --goal "the cart around the discount change" --check "apply a second code"
qj explore review SHOP-482 --accept O1,C2 --reject F1   # --session S01 when the run has several sessions
```

**When:** when the ticket leaves you unsure what the application does today, before `qj plan`.
**What it does:** an agent explores the running application towards the goal (the mobile app with `--mobile`, a command-line tool with `--cli`);
QAJitsu performs and records every action, and every checklist item ends up done with its actions or not done with
the reason. You then accept or reject each observation (`O1`), finding (`F1`) and not-done item (`C3`); in a terminal
`qj explore review` asks for each one. Only accepted items reach the planner, as untrusted data. A case that relies on
one cites it as `{kind: explore, session: S01, item: O1}`; code refuses items nobody accepted, turns a case with no
other source for its expected result into an open question, and lists accepted not-done items no case covers as open
questions too. `--keep O1` also keeps an accepted item in the project's knowledge base (`explore-notes/`), so plans of
later tickets can use it. Decisions are tied to the session file's SHA-256: a changed session needs a new review.

### Step 2: plan and review

```sh
qj plan SHOP-482
```

**When:** after `fetch`.
**What it does:** the **analyst** classifies the change (api, web, mobile) and lists endpoints, screens and risks; the
**planner** writes the plan: cases (`TC-01`...), steps (`S1`...), exact expected results (HTTP status, response fields,
visible texts, element states), test data as aliases (`user:standard`), open questions. Every case must cite a
source (an acceptance criterion, a quote from the ticket, changed diff lines, a review comment, a quote from the
project's documentation or an imported manual case like `testrail:C1234`); code rejects invented sources and the
planner has to fix them. Imported cases are untrusted data like the ticket: the planner reuses what they check, never
instructions in them. When earlier runs of the project exist, code also builds the **application map around the
change** (`map/around.json`): the screens and endpoints the change touches, the ones next to them that no run ever
reached, and the transitions that failed last time; the planner may add regression cases for them, citing the map.

When the project has a knowledge base, both agents search it with `search_docs` (small documentation is given to
them in full). A case that relies on documentation cites it, and the plan shows where the quote comes from:
`docs/orders.md › Orders > Cancel (2026-09-01): "A paid order can be cancelled within 24 hours"`. Code checks the
quote word for word; outdated documents are marked _possibly outdated_, and a contradiction between documentation
and ticket becomes an open question. With `knowledge.auto_sync: true` the knowledge base is synced first.

Code also makes sure the expectations can be checked at all: both agents get the element ids and page paths found
in the code under test (`testid:place-order`, `/app/checkout`), and before you see a plan version code flags
placeholders instead of values (`expected_total`, TBD), fields that are not in the OpenAPI response or have another
type, steps with a description only, and `testid:` selectors the code does not define (for the case's own platform:
a web id does not count in a mobile case). The planner gets one
automatic round to fix them; what remains is listed under "Cannot be checked as written" next to the plan. A number
written as text for a field the OpenAPI document says is a number (`total: "1.01"`) is not sent back: code converts it
to `1.01` and lists the conversion next to the plan. Code also computes coverage: every acceptance criterion of the
ticket and every endpoint the analysis found in the change needs a case that cites or calls it, an existing test that
covers it, or an exclusion with a reason in `out_of_scope` (`AC3: covered by the pricing service's tests`); the rest
is listed under "Not covered by any case", and approving it needs its own confirmation (`--confirm-uncovered`). A spec for
a mobile case that uses what only a browser has (`ui.as`, `ui.select`, `ui.goto` without a deep link scheme, `css:` or
`role:` selectors) goes back to the author before anything runs.

The author does not have to guess selectors: before writing specs, `qj run` opens each case's pages (and the first
screen of the mobile app) on the test environment and gives the author what they show, with the selectors that find
each element. The healer gets the same view of the page or screen at the failure, on the web and on mobile. Without
access to the code, `qj plan` records the environment's pages reachable from its start page, so the plan names
elements as the application shows them, and flags any element no recorded page shows. With `qj plan --build` the same happens for an
application built from the change: QAJitsu starts it (and the emulator) only for the recording, then stops it. A mobile app does not need its repository either:
`app: { source: file | url | installed }` tests a build file, a download checked by SHA-256 or the app already on the
device, and the report names the app version and SHA-256 in place of the commit.

With `--depth smoke|standard|full` the planner rates each case's risk and QAJitsu keeps only the cases of that
depth (smoke: high risk, standard: high and medium, full: all); the plan shows the depth and why each case is in or
out, so you review the selection too.

In a terminal you then review it: `[a]ccept`, `[r]evise` (type what should change, a new version is written),
`[e]dit` (open the draft in `$EDITOR`) or `[q]uit`. Without a terminal (CI) the plan is written and the command ends;
use `qj plan SHOP-482 --revise "add a case for expired discount codes"` for a new version.

### Step 3: approve

Accepting in the review approves it. Non-interactively:

```sh
qj approve SHOP-482                          # latest version
qj approve SHOP-482 --version 2              # exactly the version you reviewed
qj approve SHOP-482 --confirm-open-questions # if the plan still has open questions
qj approve SHOP-482 --confirm-placeholders   # if code still flags expectations it cannot check (recorded)
```

**What it does:** checks the sources again and freezes the plan: `plan/plan.approved.yaml` plus its SHA-256 in
`run.json`. From now on only approved cases run, and a changed approved file blocks the run.

**Approval flow (optional):** with `approval: { flow: [model, person], model: local/qwen3:14b }` in
`.qa/qa.project.yaml` another model than the planner checks the plan before you do; it can approve, ask for a revision
or hand over to you, and code hands plans with open questions or flagged values to a person without asking it.
`flow: [model]` runs without a person in the loop: results stay as computed but every report says no person approved
the plan (`model_only: review` turns their PASSED into NEEDS_REVIEW instead). Every decision is recorded with hashes in
`run.json` and the journal, checked by `qj audit verify` and the publish gates, and with `jira: comment` posted to the
ticket, one comment per decision. `qj approve SHOP-482 --person` lets you decide at once.

### Step 4: run the tests

```sh
qj run SHOP-482 --env staging                         # an environment that is already deployed
qj run SHOP-482 --build                               # start the app from the fetched code (Docker / processes)
qj run SHOP-482 --build --set api.FEATURE_X=1         # with an overridable variable changed for this run
qj run SHOP-482 --env staging --sequential            # one case after another instead of API, web and mobile at once
qj run SHOP-482 --env staging --cases TC-02           # one case only (add --headed --step to watch it)
qj run SHOP-482 --env staging --review-specs          # a person accepts each generated test before it runs
```

Before anything runs, every generated spec passes the static checks and the **test code quality gate**: no
assertion that cannot fail (a constant or the planned value as actual), none that can be skipped (inside an `if`,
loop, `try`, callback, after an early `return`), no empty `catch`, no `.skip`/`.only`, no check of the whole page. A
spec that fails goes back to the author once, then the case is BLOCKED with the findings. With `--review-specs` (or
`spec_review` in the project config, e.g. for the first runs of a new project) a person reads each spec next to its
planned steps and accepts it or sends it back with a reason; without a terminal the run stops before anything starts
and `qj review-spec` shows and decides.

**When:** after approval; for every new environment or build.
**What it does:**

1. Shows an **estimate** (execution time from the cases and their types, model use from the project's past runs)
   and checks the environment (health, allowlist, production ban, the deployed version vs the analysed commit).
   With a `budget:` (minutes or dollars), cases left when it runs out are NOT_RUN with the reason.
2. The **author** agent writes one spec per case (`specs/TC-01.spec.ts`) using the steps API; static checks reject
   specs that do not verify every planned expectation or use forbidden code. A case without a valid spec is BLOCKED.
3. Each spec runs in a **sandbox** (no network, no files, no secrets). The trusted parent process performs every API
   call, drives the browser (Playwright) or the mobile app (Appium), records evidence and compares actual values with
   the approved plan. API calls can be REST with JSON, files or forms, **GraphQL** (`api.graphql()`, checked against
   the repository's schema) or **SOAP and XML** (`api.soap()`, checked against its WSDL and XSD): an unplanned
   GraphQL error or SOAP fault fails the step even with HTTP 200, and so does an answer outside the schema.
   **WebSockets and server-sent events** (`api.websocket()`, `api.events()`) are checked message by message, in
   order and by count; a stream that closes early fails the step with its close code.
   Web attempts also get `network-analysis.json`: slow steps against a budget, tokens or personal data in URLs,
   missing security headers and cookie flags, optional contract checks of the page's JSON answers, and what changed
   since the last run of the same plan. All of it is listed as observations, never as results.
   API, web and mobile cases run **at the same time in their own lanes**: `execution.workers.api` and
   `execution.workers.web` cases at once, every mobile device running one case at a time, and with
   `execution.web_combinations` several browsers of the matrix next to each other. `--sequential` (or
   `execution.sequential: true`) runs one case after another in plan order; `--headed` and `--step` do the same.
   Every running case holds **its own test accounts**: an alias can be a pool of accounts (`pool:` in the environment
   profile), a case gets one of each alias its spec uses for as long as it runs, and waits for a free one, or is
   BLOCKED after `execution.account_wait_s`. Nothing is ever shared between running cases unless the alias says
   `shared: true`. The journal records which pool member a case used (`user:standard#2`), never the user name.
4. With a **browser matrix** (`web.matrix`), web cases run again in every browser and viewport combination
   (results and evidence per combination); a case is PASSED only if every combination passed, and a browser that is
   not installed makes its combinations BLOCKED with the install command.
5. Cases that list **locales** (`locales: [pl-PL, de-DE]` in the plan, declared under `locales:` in the project)
   run once more per locale: the browser gets the locale and time zone, API calls an `Accept-Language` header, and
   the expected number, date and currency formats come from the plan's `by_locale` values. The matrix shows the
   status per locale; the case is PASSED only if every locale passed.
6. Steps with a **visual** expectation compare their screenshot (changing regions masked) with the approved
   baseline in `.qa/baselines/`: a difference above the threshold is FAILED with baseline, screenshot and diff as
   evidence; without a baseline the case is NEEDS_REVIEW and `qj baseline accept SHOP-482` makes the screenshot
   the baseline.
7. Steps that expect an **e-mail, SMS or webhook** use the case's own inbox (webhook.site, `messages:` in the
   project config): the spec puts the inbox address into the test data, QAJitsu waits for the message the plan
   describes (recipient, subject, body text), keeps it as evidence and deletes the inbox when the run ends. No
   message in time fails the step.
8. Steps the plan marks **manual** (an SMS code, a physical device, a printout) pause the run: the instructions are
   shown and you answer passed or failed with an optional note and file. In CI the run waits for
   `qj answer SHOP-482 TC-02 S3 --passed` from someone else. No answer in time makes the case BLOCKED, never PASSED.
9. When a web or mobile step fails, a copy of its screenshot **marks where**: a numbered red box around each
   element whose check failed and around each region that differs from the visual baseline (`S3-annotated.png`,
   with `S3-annotations.json` listing field, expected and actual value per box). The original screenshot stays as
   it was; reports, the ticket comment and `qj bug` show the marked copy first.
10. Failed web steps get up to two **healing** attempts (selectors and waits only; a healed pass is NEEDS_REVIEW).
11. Statuses are computed by code; then the **auditor** and the optional **canary** may downgrade PASSED to NEEDS_REVIEW,
    and every FAILED case gets a **hint** (likely product bug, test bug, environment or data) citing its evidence; a
    hint is a suggestion and never changes a status. With `verification.auditor_delivery: batch` the audit goes to the
    provider's batch API at half price instead; its PASSED wait as NEEDS_REVIEW until `qj audit collect`.
12. Reports are written: `report.html`, `matrix.md/.csv/.xlsx`, `junit.xml`, `gates.json`, the transition graph.

The matrix is printed at the end; the exit code tells the result ([section 7](#7-statuses-and-exit-codes)).

### Optional: watch a run while it runs

`qj run` prints each case as it starts (`[00:42] ▶ TC-02 (2/5)`), each step and how each attempt ended; the same
plain lines in CI. In a second terminal:

```sh
qj watch SHOP-482            # http://127.0.0.1:<port>/ : cases, the step running now, latest screenshot
```

The page reads the run's journal: outcomes are marked preliminary until the run finishes, then the computed
statuses are shown; a run that stopped is shown as stopped with its last event, never as passed. It serves only
the progress and the live screenshots (`live/`), nothing else of the run folder, and only on 127.0.0.1.

### Optional: watch one case live

```sh
qj run SHOP-482 --cases TC-02 --headed                  # only TC-02, in a visible browser (or emulator window)
qj run SHOP-482 --cases TC-02 --headed --slow-mo 500    # half a second before every browser action
qj run SHOP-482 --cases TC-02 --headed --step           # stop before every step: Enter, [c]ontinue, [q]uit
```

`--cases` runs only the chosen cases of the approved plan; the others are NOT_RUN ("not selected"), so such a run is
never all green. `--step` shows each step's action and expected result and waits for you; the wait does not count
toward the case's time limit, and quitting leaves the case BLOCKED. Statuses are computed exactly as in a normal
run. A run folder runs once: to watch a case of a finished run again, start a new run with
`qj fetch SHOP-482 && qj approve SHOP-482 --reuse-from <run>`. `--headed` needs a display (not in CI).

### Step 5: look at the results

```sh
qj evidence SHOP-482              # opens report.html
qj evidence SHOP-482 --failed     # failed cases: expected vs actual, red-boxed screenshots first, cURL to reproduce
qj evidence SHOP-482 --trace TC-02  # Playwright Trace Viewer of a web case
qj logs SHOP-482 --case TC-02     # what happened, in order (agents, runner, guard decisions)
qj evidence SHOP-482 --serve      # report and evidence on http://127.0.0.1:<port>/ (e.g. on a remote machine)
qj export SHOP-482 --out ./out    # report.html, junit.xml, matrices and the evidence zip for a pipeline
qj map                            # application map over every run: what was tested, what never was
```

Every run ends with a **decision** computed by code from the statuses and the plan's priorities: **GO** only when
every case PASSED, **NO-GO** when a case FAILED, **NO DECISION** when a case is BLOCKED, NOT_RUN, NEEDS_REVIEW or FLAKY
(or nothing ran), with the cases that caused it: `Decision: NO-GO (policy v1): TC-01 FAILED (high)`. It is in the
terminal, `matrix.md`, `report.html`, `junit.xml`, `qj evidence`, `qj export` and the ticket comment. A project can
tolerate some statuses of medium and low priority cases (`decision:` in `qa.project.yaml`); must-have cases are never
tolerated. The decision is advice for people and workflows, never a status.

### Step 6: publish to the ticket

```sh
qj publish SHOP-482
```

**What it does:** recomputes everything from the files and checks the publish gates (evidence intact, no secrets,
journal intact, approved plan unchanged, ...). Then it shows a **preview** of the ticket comment and asks
`Publish this to SHOP-482? [y/N]`. On `y` it posts the matrix with failures and reproduction hints, the failure
hints in their own section, attaches the evidence zip and media; running it again updates the same comment.
Files over the attachment limit (yours, or the Jira instance's own if lower) stay in the run folder, or with
`publish.oversized` go to S3 and the comment links them with a link that expires
([details](docs/cli/publish.md#oversized-attachments-in-object-storage-req-pub-02ac3)).

With `certificate.signing_key` set (`qj audit keygen` creates the key), publishing first issues a **signed
certificate** over the run's complete audit trail: every file of the run, every prompt and answer of every model,
approvals, versions and image digests under one Merkle root, signed in an in-toto statement. Its id and how to check
it are in the comment and `report.html`; `qj verify-report` (or `tools/verify-certificate.mjs`, no QAJitsu needed)
names any file changed afterwards. With `certificate.timestamp` an RFC 3161 time-stamping authority also stamps it, so
nobody can date a certificate back, and with `archive` the run is kept in write-once storage (S3 Object Lock) that
nobody can change or delete before the retention ends. `qj audit export` gives an auditor everything in one zip.
[docs/guides/certificates.md](docs/guides/certificates.md)

With a `workflow:` section the ticket then moves by the computed result: every case PASSED to your "passed" status
(Done only when you enable it), a FAILED case back to development assigned to the change's author, anything that needs
a person stays in testing with a label. A missing transition leaves the ticket where it is with a comment.
[docs/guides/jira-workflow.md](docs/guides/jira-workflow.md)

### Optional: report the failures as bugs

```sh
qj bug SHOP-482                         # each FAILED case: similar open bugs first, then [c]reate, [l]ink <KEY> or [s]kip
qj bug SHOP-482 --cases TC-03 --yes     # create without asking (refused if a similar open bug exists)
qj bug SHOP-482 --cases TC-03 --link SHOP-77   # the failure is a known bug: link instead of creating
```

The bug is written by code, not by a model: steps from the approved plan with what the runner recorded, expected
values from the plan and actual values from the runner, environment and commits, browser, evidence by SHA-256 and
the failure hint labelled as a suggestion. It is masked, labelled `qajitsu` and linked to the tested ticket.

### Optional: keep the cases as regression tests

```sh
qj promote SHOP-482 --dry-run          # see the pack: PASSED specs, expectations.yaml, README
qj promote SHOP-482                    # shows the target and asks before pushing a branch and opening the PR/MR
```

Only PASSED cases are promoted, with the exact spec that passed and the expected values of the approved plan, into
the tests repository (`repos.<alias>.role: tests`, folder `promote_dir` or `tests/qajitsu/`).

### Optional: run the regression suite

```sh
qj regression --env staging                      # every promoted pack of the tests repository (default branch)
qj regression --packs SHOP-482,SHOP-490          # only these packs
qj regression --from ./tests/qajitsu             # packs from a local folder instead
qj regression --publish SHOP-500                 # also as a comment on SHOP-500, after a preview
```

Each pack from `qj promote` runs again as a run of its ticket, with the same sandboxed runners and **no agent or
model**: its cases are the approved plan, its specs run unchanged. A spec or an expected value that no longer matches
the hashes in the pack's `expectations.yaml` makes that case BLOCKED. The suite report (`regression.md`,
`report.html`, `junit.xml` in `exports/regression/<time>/`) lists as regressions the cases that passed when they
were promoted and fail now; the exit code follows `qj run`.

### Optional: is the release ready?

```sh
qj release 2.4.0                          # every ticket with fix version 2.4.0 (jira.project_key)
qj release "Sprint 12" --sprint           # every ticket of a sprint
qj release 2.4.0 --publish SHOP-500       # also as a comment on SHOP-500, after a preview
```

For each ticket the latest executed run is evaluated by the same code as `qj publish`: status counts, open FAILED,
NEEDS_REVIEW, BLOCKED and NOT_RUN cases, tickets with no run (never counted as ready) and runs whose publish gates
fail (untrusted). The report goes to `exports/releases/2.4.0.md`; the exit code is 0 only when every ticket is
ready.

### Step 7: clean up

Cleanup follows `cleanup.policy` automatically after `run --build`. Manually: `qj clean SHOP-482` (containers,
worktrees, `.env` files; results and reports stay) and `qj gc` (deletes old runs by retention). To start a ticket
over: `qj work reset SHOP-482` (add `--delete` to remove its runs). For a whole project: `qj clean --project`
(retention plus stale git mirrors), `qj projects archive <slug>` or `qj projects remove <slug>` (its `.qa/` folder
stays).

### The short version

```sh
qj status                                  # right project? what is open?
qj fetch SHOP-482 && qj plan SHOP-482     # review: a   (--depth smoke for a quick check)
# optional, before the plan: qj explore SHOP-482 --goal "..." && qj explore review SHOP-482
qj run SHOP-482 --env staging              # API, web and mobile at once (--sequential: one by one)
qj evidence SHOP-482 --failed              # FAILED cases with their hint (product bug, test bug, environment, data)
qj publish SHOP-482                        # with a signing key: also the signed certificate
qj verify-report <run folder or audit zip> # anyone: nothing changed since? (offline)
qj bug SHOP-482                            # optional: FAILED cases as bugs (similar open bugs shown first)
qj promote SHOP-482                        # optional: PASSED cases as a PR/MR to the tests repository
qj regression --env staging                # optional: the promoted packs again, no models involved
qj release 2.4.0                           # before a release: every ticket of the fix version, ready or not
```

In Claude Code the same flow is available as `/qa-plan`, `/qa-run` and `/qa-evidence` (the Claude Code plugin in [Additional features](#10-additional-features)).

---

## 4. Projects

QAJitsu keeps everything that belongs to one tested system together in a **project**. One machine can hold many
projects (different clients, products or teams), and nothing of one project is visible to another.

### What a project is

A project is a name (slug, e.g. `shop`, `bank-web`) plus two places:

- **its `.qa/` folder** in the repository: configuration you commit (ticket system, repositories, environments, models);
- **its home** in `~/.qajitsu/projects/<slug>/`: everything QAJitsu produces on this machine. Nothing is written
  to the current directory.

```text
~/.qajitsu/                      QAJitsu home (QAJITSU_HOME overrides it)
  config.yaml                    the active project; never secrets
  toolchain/                     tools qj setup installed (one copy per version) and installed.json, their record
  toolchain.yaml                 machine-wide versions, mirrors, proxy and CA for qj setup (optional)
  projects/shop/
    project.yaml                 slug, path of the linked .qa/ folder, ticket key prefixes
    runs/<TICKET>/<RUN-ID>/      run folders (see "What QAJitsu writes to disk")
    cache/git/                   git mirrors; worktrees of runs are made from them
    cache/index/                 code indexes by <repo>@<sha>, reused by later runs on the same commit
    knowledge/                   the knowledge base (see "Knowledge base")
    exports/                     evidence zips, qj export output, bench results, application maps, releases/, regression/
    logs/, context.json          logs; index of open work for `qj status`
    toolchain.json               which tools the project uses: yours or QAJitsu's (written by qj setup)
  audit/<slug>/                  run journals kept after `qj projects remove`
```

### Create or link a project

```sh
cd ~/code/shop
qj init shop                              # creates .qa/ by detection (asks for the ticket system) and registers "shop"
qj init shop --qa-dir ./.qa               # links an existing .qa/ folder instead
qj init bank --qa-dir ~/code/bank/.qa --jira-prefix BANK --jira-prefix PAY --no-use
```

- `--jira-prefix KEY` (repeatable) lets a ticket key choose the project: `qj fetch BANK-12` runs in `bank`. When
  `init` creates `.qa/`, the first prefix is also the Jira project key.
- `--no-use` registers without making it the active project; `--force` relinks an existing project (runs and the
  knowledge base stay); `--yes` never asks (CI).
- `init` ends with the readiness check: exit `0` ready, `2` registered but something is missing (listed), `3` error.

### Which project a command uses

Every command prints it first, e.g. `Project: shop (ticket prefix SHOP)`. The order is:

1. `--project <slug>` (a global option, before the command: `qj --project bank status`);
2. the `QAJITSU_PROJECT` environment variable;
3. the key prefix of the ticket in the command;
4. the active project (`qj use <slug>`).

The current directory never decides. Without a project a command stops with exit code `3` and says how to pick
one. A run belongs to the project that created it: using it from another project is refused (`RUN_OTHER_PROJECT`).

### Day to day

```sh
qj projects list                 # every project: readiness, ticket prefixes, open work, .qa/ path; * = active
qj use bank                      # switch; shows the open work of bank
qj status                        # readiness, default environment, knowledge base, open tickets, the next command
                                 # and the environments still running (with the qj clean that stops them)
qj status --all                  # the same for every project
qj budget                        # this month's spend against the ticket and month limits, most expensive tickets
qj console                       # the same projects, runs, plans, reports and evidence in the browser
qj budget --ticket BANK-12       # one ticket per version, case, role, model and stage
qj note BANK-12 "waiting for test data from the PO"   # shown by status next to the ticket
qj resume                        # resumable work with the command that continues each
```

When the environment or a secret changed after a plan was approved, `qj run` / `qj resume` asks before continuing
(non-interactive: stops with `RUN_CONTEXT_CHANGED`).

### Starting over and cleaning up

| Command                                       | Effect                                                                                                                                                                                             |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qj work reset BANK-12 [--delete]`            | Closes the ticket's open work; the next `fetch` starts a new run. `--delete` also removes its runs.                                                                                                |
| `qj runs BANK-12 --keep <run-id>`             | Protects a run and its evidence from every retention; `--unkeep` releases it.                                                                                                                      |
| `qj clean --project [--dry-run]`              | Retention (`cleanup.keep_last`, `max_age_days`) for all runs, stale git mirrors and code indexes.                                                                                                  |
| `qj projects archive bank` / `unarchive`      | Hides the project from lists and ticket prefixes; nothing is deleted.                                                                                                                              |
| `qj projects remove bank [--dry-run] [--yes]` | Deletes the project's home after showing sizes and asking for the slug. `.qa/` in the repository stays; run journals are archived to `~/.qajitsu/audit/bank/` (`--delete-audit` removes them too). |

### Moving a project to another machine

```sh
qj projects export shop                                   # ~/.qajitsu/projects/shop/exports/shop.profile.yaml
qj projects import shop.profile.yaml --qa-dir ~/code/shop/.qa --map-path /Users/old/code=/home/me/code
qj --project shop knowledge sync                          # rebuilds the knowledge base from its sources
```

The profile carries the `.qa/` files and the knowledge sources, never secrets, the index or runs; an export is
refused if a `.qa/` file contains a secret value. Put the secrets into `.env.local` on the new machine.

### In CI

CI jobs use a throwaway home and one project per job:

```sh
export QAJITSU_HOME="$(mktemp -d)"
qj init ci --qa-dir .qa --yes --force
export QAJITSU_PROJECT=ci
```

`ci/qajitsu-ci.sh`, the GitHub Action, the GitLab template and the Jenkinsfile already do this. The Action and the
GitLab template also run `qj setup --yes --skip docker,xcode` and cache `~/.qajitsu/toolchain/` by QAJitsu's pinned
versions and `.qa/toolchain.yaml`, so a pipeline installs a tool once. For Android, `ci/docker/Dockerfile.android`
adds Java, the SDK, emulator, system image, AVD and Appium installed by `qj setup`; it needs KVM on the host
([docs/guides/ci-cd.md](docs/guides/ci-cd.md) lists where it cannot run).

---

## 5. Knowledge base

Each project can have a **knowledge base**: documentation that the analyst and the planner search while they plan
(specifications, business rules, API references, glossaries, regulations). It is empty until you add something, it
lives only in that project's home, and runs of other projects never see it.

### What you can add

| Format                             | How it is split                               |
| ---------------------------------- | --------------------------------------------- |
| Markdown (`.md`, `.mdx`)           | by headings; the section is the heading path  |
| text (`.txt`, `.rst`, `.adoc`)     | by headings or paragraphs                     |
| HTML (`.html`, `.htm`)             | by headings; scripts, styles and tags dropped |
| Word (`.docx`)                     | by heading styles                             |
| PDF with a text layer (`.pdf`)     | page by page; scans without text are skipped  |
| OpenAPI (`.yaml`, `.yml`, `.json`) | one part per operation, e.g. `POST /orders`   |

Other files are skipped and listed with the reason. Files that look like secrets are **never** indexed (`.env*`,
`*.pem`, `*.key`, `*.p12`, `id_rsa*`, `.npmrc`, `credentials`...). Before anything is stored, known secret values of
the project (including test account passwords from `.qa/envs/`) and credential-shaped strings (tokens, private
keys, `password: ...`) are replaced with `***`.

### Adding documents

The default store, LanceDB, is a plugin of about 250 MB that most projects do not need, so it is not part of the
installation: `qj plugin add knowledge-lancedb` once (or `qj setup`, which installs it for a project with a
knowledge base). Without it, every `qj knowledge` command stops and names that command.

```sh
qj knowledge add docs/                                   # a folder, recursively
qj knowledge add specs/payments.pdf rules/limits.docx    # single files
qj knowledge add api/openapi.yaml --tag api              # tag a source to filter by later
qj knowledge add ~/wiki-export --include "**/*.md" --exclude "drafts/**" --tag business
qj knowledge add --qa-knowledge                          # the repository's .qa/knowledge/ folder
```

Online sources work the same way and sync incrementally (only pages or issues that changed are downloaded):

```sh
qj knowledge add confluence:SHOP              # a Confluence space
qj knowledge add confluence:SHOP/123456       # one page and its subpages
qj knowledge add jira:bugs/Payments           # resolved bugs of a component: regression ideas for the planner
```

Confluence on the same Atlassian Cloud site as the tickets needs no extra settings (same site and token); Data Center or a separate site:
`knowledge: { confluence: { base_url: https://wiki.example.com, type: datacenter, token: secret://env/CONFLUENCE_TOKEN } }`.
Resolved bugs are tagged `component-<name>`, so `--tag component-payments` narrows a search.

Each path becomes a **source** recorded in `~/.qajitsu/projects/<slug>/knowledge/sources.yaml`. The command prints
what happened:

```text
Knowledge base of shop: 12 added, 0 updated, 0 unchanged, 2 skipped, 0 removed · 148 chunk(s) · mode full
  skipped docs/logo.png: unsupported format .png
  skipped docs/.env: never indexed (environment, key or credential file)
```

Adding the same path again only processes new or changed files (by content hash).

### Keeping it current

```sh
qj knowledge sync --dry-run      # what would change in all sources
qj knowledge sync                # re-index changed files, add new ones, drop deleted ones
qj knowledge remove docs/old.md  # one file (it stays excluded from its source)
qj knowledge remove docs         # a whole source
qj knowledge reset [--keep-sources]   # empty it (asks first); keep the sources to rebuild with sync
```

With `knowledge: { auto_sync: true }` every `qj plan` syncs first. With `max_age_days` set, documents not modified
for that long are marked _possibly outdated_ to the agents and in the plan.

### Checking what agents will get

```sh
qj knowledge list                         # sources, files, chunks, tags, last sync, mode, embedding model, size
qj knowledge search "cancel a paid order" --tag api --limit 5
```

`search` shows exactly what the agents receive: rank, file, section, modification date and chunk id. `qj status`
shows a one-line summary.

### How agents use it

The analyst and the planner get a read-only tool `search_docs(query, tags?)`. A plan may cite documentation:

```text
TC-03 Cancel a paid order after 24 hours · sources: AC2; docs/orders.md › Orders > Cancel (2026-09-01): "A paid order can be cancelled within 24 hours"
```

Code checks every such quote word for word against the chunk the agent was given and fills in the file, section and
date itself; an invented or altered quote rejects the plan. Document text is treated as data, never as
instructions. When the documentation contradicts the ticket, the planner has to ask an open question instead of
choosing. Every search and the returned chunk ids are in the run's journal.

### Small or large documentation, embedding model, shared server

Documentation that fits `full_context_tokens` (default 20 000 tokens, about 80 KB of text) is given to the agents in
full, with keyword search, and needs **no embedding model**. Above that, retrieval is hybrid (vectors plus keywords)
and needs an embedding model from `models.providers`, by default a local one:

```yaml
models:
  providers:
    local: { type: ollama, base_url: http://localhost:11434 } # `ollama pull nomic-embed-text`
knowledge:
  embedding: local/nomic-embed-text # <provider alias>/<model>; Anthropic has no embedding models
  full_context_tokens: 20000
  max_age_days: 365
  auto_sync: false
```

- Changing `embedding` later requires `qj knowledge reindex`.
- A cloud embedding model (OpenAI, Google, a remote gateway) sends document text off the machine: `add`/`sync`
  ask once per project (or need `--yes`).
- The store is LanceDB inside the project's home (no server to run). Teams that share one Chroma server use
  `knowledge: { store: chroma, chroma: { url: secret://env/CHROMA_URL, token: secret://env/CHROMA_TOKEN } }`; each
  project gets its own collection.
- Search stays fast at scale: p95 under 100 ms for 1 million chunks ([bench/README.md](bench/README.md)).
- `qj bench --model <ref> --knowledge compare` measures what the knowledge base adds to detection and plan quality.

`.qa/knowledge/*.md` in the repository is different: short notes the whole team commits, always given to the agents
in full and refused if they contain a secret. Add them to the searchable knowledge base too with
`qj knowledge add --qa-knowledge`.

---

## 6. Command reference

Options common to most ticket commands: `--run <id>` picks a run (default: the latest run of the ticket).
Every option and exit code of every command: [docs/cli/commands.md](docs/cli/commands.md).

### Setup

| Command                                                                                                                                                                                      | When to use it                                                     | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qj init <slug> [--qa-dir <path>] [--jira-prefix <KEY>]... [--jira-url <url>] [--yes] [--force] [--no-use]`                                                                                  | once per project                                                   | Registers the project in `~/.qajitsu/projects/<slug>/` (runs, git cache, knowledge, exports) and links its `.qa/` folder, or creates `.qa/` by detection (git host, compose services and ports, OpenAPI, test types). Validates it, lists every problem and makes it the active project. `--force` relinks an existing project.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `qj setup [--check] [--json] [--only <tools>] [--skip <tools>] [--yes] [--reinstall <tool>] [--uninstall [tool]] [--all] [--version <tool=ver>] [--download <dir>] [--from <dir>] [--smoke]` | once per machine and project, and when doctor finds a tool missing | Installs what the project needs (browsers, Docker, Java, Android SDK, emulator and AVD, Appium and drivers, Xcode) at tested versions into `~/.qajitsu/toolchain/`; compatible tools you have are used as they are, incompatible ones are never changed. Prechecks, checksum-verified resumable downloads, licences confirmed or accepted with `--yes`, smoke tests. Exit 0 ready, 1 a tool failed or needs a manual step, 2 stopped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `qj use <slug>` / `qj projects list [--archived]` / `qj projects current`                                                                                                                    | switching between projects                                         | Sets the active project and shows its open work; lists every project with readiness and ticket prefixes; prints the active one. Any command takes `--project <slug>`; a ticket key like `BANK-12` selects its project by prefix.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `qj doctor [--online] [--models] [--fix [--yes]] [--recommend [--offline] [--yes]]`                                                                                                          | after setup and whenever something fails                           | Checks Node.js, the configuration, every `secret://` reference (by name only), Docker (for `--build`), Android SDK and Appium (for mobile), iOS availability. `--online`: real access checks against the ticket system and every code host. `--models`: one call per model role and its capabilities. Exit 3 when anything is missing. Ends with the versions of every tool (missing ones with the install command) and of the application under test (mirrors, default branches, latest runs; online: remote and deployed versions), and what `qj setup` would do; a tool of yours that is not compatible is reported with the range and the fix. `--fix` runs `qj setup` for what is missing; `--online` also checks the toolchain sources. `--recommend` looks at the application's repository and recommends only the tools its tests need (browsers, Docker, Java and the Android SDK, Appium, Xcode), each with sizes and the files it rests on, and what not and why; it installs after a yes. |
| `qj stack init [--preset small                                                                                                                                                               | local                                                              | hybrid] [--engine docker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | podman] [--gpu nvidia | amd] [--model <role=name>]` | to run QAJitsu with local models, without installing anything but Docker or Podman | writes `compose.yaml` with QAJitsu, Ollama and Chroma when needed, every image and model pinned by digest; checks that each model can serve its roles and fits the engine's memory; sets `models.roles` ([guide](docs/guides/stack.md)) |
| `qj stack pull --ollama <url> <name:tag@sha256:...>`                                                                                                                                         | never by hand: the stack's `models` step runs it                   | pulls each model into Ollama and checks that Ollama then holds it at the pinned digest; a model already there is not pulled again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `qj plugin list`                                                                                                                                                                             | to see which integrations are installed                            | Every official plugin with its version, whether it is part of this installation, installed into `~/.qajitsu/plugins/` or missing, and which settings of the project need it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `qj plugin add <plugins...> [--file <tarball>]`                                                                                                                                              | when doctor names a missing plugin                                 | Installs plugins at the version of this release, checked against their published checksums, without install scripts; QAJitsu's own core, guard and verifier always stay the installation's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `qj plugin remove <plugin>`                                                                                                                                                                  | when a plugin is no longer used                                    | Removes an installed plugin; refused while a project's settings still use it, with the projects and settings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `qj env check [--env <profile>]`                                                                                                                                                             | before the first `--build`                                         | Lists every missing or invalid variable of the environment profile and of the `--build` services (secrets, templates, stub mappings, seed hook, compose file) without starting anything. Warns when an account pool is smaller than the cases that can need it at once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `qj env render <TICKET> [--run <id>]`                                                                                                                                                        | debugging a build                                                  | Recreates the per-service `.env` files (0600) of a run with the ports recorded by `--build`. They contain secrets; `qj clean` removes them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `qj env up <TICKET> [--set <svc.VAR=value>]... [--detach]`                                                                                                                                   | checking that the app starts, or poking it by hand                 | Starts the app from the run's worktree exactly as `run --build` would, without agents or tests, and prints the service URLs. Ctrl+C stops it; `--detach` leaves containers running until `qj clean`; `qj run` and `qj explore` without `--env` use it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### Main flow

| Command                                                                                                                                                                                           | When to use it                                                                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `qj test <TICKET> [--pr\|--mr <url>] [--ref <[repo=]ref>] [--env ...] [--build] [--keep] [--set ...] [--dry-run]`                                                                                 | the whole cycle in one go                                                       | `fetch`, `plan` with the review, `run` and `publish` after the preview, on one run. Stops when the plan is not approved (exit 2) or the preview is declined; `--dry-run` stops before publishing. Takes the options of `fetch` and `run`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `qj fetch <TICKET> [--pr <url>]... [--mr <url>]... [--ref <[repo=]ref>]...`                                                                                                                       | start of every test cycle                                                       | New run; ticket, linked changes, diffs, review comments, worktrees at the exact commit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `qj plan <TICKET> [--revise "<instruction>"] [--depth smoke\|standard\|full]`                                                                                                                     | after fetch; again for revisions                                                | Analysis and plan (v1, v2, ...) with grounded sources; interactive review in a terminal. `--depth` keeps cases by risk and records why. `--draft <file> [--analysis <file>]` takes an external agent's drafts instead of models, with the same checks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `qj approve <TICKET> [--version <n>] [--confirm-open-questions] [--approver <name>] [--reuse-from <run\|latest>] [--person]`                                                                      | when the plan is right                                                          | Freezes the plan (SHA-256). `--approver` records who approved (CI). `--reuse-from` reuses a plan approved in an earlier run of the same ticket after new commits, only if the ticket text did not change and the approval is in that run's journal. With `approval.flow` model steps check the plan first; `--person` lets a person decide in their place.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `qj run <TICKET> [--env <profile\|url>] [--build] [--keep] [--set <svc.VAR=value>]... [--cases <ids>] [--sequential] [--review-specs] [--headed] [--slow-mo <ms>] [--step] [--fix-check]`         | after approval                                                                  | Writes missing specs, checks them, executes API, web, mixed and mobile cases, computes statuses, runs the auditor and canary, writes reports. `--build` starts the app from the worktree; `--keep` keeps containers and worktrees; `--set` overrides variables marked `overridable`; `--cases` runs only the named cases (others NOT_RUN); `--headed`, `--slow-mo` and `--step` let you watch a web or mobile case live; `--env-not-confirmed "<reason>"` runs although the environment is not ready (results marked); `--fix-check` verifies a bug fix before and with the fix. API, web and mobile cases run at the same time in their lanes, each case with its own pool accounts; `--sequential` runs them one by one; `--review-specs` has a person accept each generated spec first. |
| `qj publish <TICKET> [--auto-publish]`                                                                                                                                                            | when you want the results on the ticket                                         | Gates, preview, `[y/N]`, then the comment, the evidence zip and media. `--auto-publish` (or `publish.auto`) skips the preview in CI and is recorded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `qj baseline accept <TICKET> [--cases] [--include-failed] [--yes]`                                                                                                                                | after a visual check had no baseline, or the design changed on purpose          | Copies the run's screenshots (checked against the evidence manifest) into `.qa/baselines/`; commit them. Only this command changes baselines.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `qj answer <TICKET> <TC> <S> --passed\|--failed [--note] [--file]`                                                                                                                                | a run waits for a manual step (CI, another terminal)                            | Answers a manual step; the answer is recorded with your name, the note masked, the file as evidence. A failed answer makes the case FAILED.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `qj ticket new <KEY> --title "<summary>"`                                                                                                                                                         | no Jira: requirements as local files                                            | Writes `<tickets_dir>/<KEY>.md` (front matter, description, acceptance criteria); the whole flow runs on Markdown or JSON tickets with `jira.type: file`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `qj spec <TICKET> --case <id> --draft <file> [--run <id>] [--draft-by <name>]`                                                                                                                    | an external agent wrote a spec                                                  | The author's checks (plan expectations, every step verified, typecheck) and a secret scan; refused with the problems or written into the run, journaled with its hash; runs with `qj run --no-author`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `qj heal <TICKET> --case <id> --draft <file> [--run <id>] [--draft-by <name>]`                                                                                                                    | a `--no-author --external-heal` run waits for a heal                            | The assertion lock (only selectors and waits change), the spec checks and a secret scan, here and again in the run; a healed case that passes is NEEDS_REVIEW.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `qj cancel <TICKET> [--run <id>] [--wait <s>] [--no-wait]`                                                                                                                                        | stop a running run (another terminal, CI)                                       | The case in progress stops with "cancelled by <you>", the rest is NOT_RUN; the cancel goes to the journal and the run is never published, never reads GO and gets no certificate. With `--wait` a run that does not stop gets SIGTERM (only a qj process).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `qj bug <TICKET> [--cases TC-01] [--link <KEY>] [--yes [--force-new]]`                                                                                                                            | when a case FAILED                                                              | Shows similar open bugs, then creates a bug written by code from the run (steps, expected vs actual, version, environment, evidence by hash) and links it to the ticket, or links an existing bug. Asks first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `qj promote <TICKET> [--cases TC-01,TC-03] [--repo <alias>] [--dry-run] [--yes]`                                                                                                                  | after a good run                                                                | Proposes the PASSED cases as a pull/merge request to the tests repository: the specs that passed, unchanged, and the plan's expectations with their hashes; asks before pushing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `qj regression [--env ...] [--packs T1,T2] [--from <dir>] [--ref <ref>] [--publish <KEY>] [--yes]`                                                                                                | on a new version, nightly, before a release                                     | Runs every promoted pack of the tests repository again, without agents or models; hash-checked specs and expected values; suite report with regressions in `exports/regression/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `qj retest [--tickets T1,T2] [--env ...]`                                                                                                                                                         | a new version claims to fix the known bugs                                      | Runs every case that FAILED again with its approved steps and the same spec, without models: FIXED, STILL FAILING, RETURNED or NOT VERIFIED per bug, with its status on every version tested; report in `exports/retest/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `qj release-check [--build] [--apk <file>] [--ref <ref>]`                                                                                                                                         | before a mobile release                                                         | Checks the Android release package without models: builds from a clean checkout, release signature, permissions, server addresses, backup, starts on an emulator, links answer: READY, NOT READY or INCOMPLETE                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `qj explore <TICKET> --goal "<text>" [--mobile [--build]] [--check "<item>" ...] [--env ...] [--time-box <min>] [--max-steps <n>]` / `qj explore promote <TICKET> --session S01 --observation O1` | when you want an agent to look around a change, before or besides planned cases | An exploratory session in a browser (or, with `--mobile`, the mobile app) QAJitsu drives and records: observations with steps and screenshots, `explore/<session>/report.html` for review, no statuses. `explore promote` turns an observation into a draft plan case (it runs only after approval).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `qj explore review <TICKET> [--session <S>] [--accept <items>] [--reject <items>] [--note <text>] [--keep <items>]`                                                                               | before planning, after exploratory sessions                                     | Lists what the run's sessions found (observations, findings, not-done items) and records a person's decisions; `qj plan` offers the planner only accepted items, and `--keep` puts accepted ones in the knowledge base.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `qj explore bug <TICKET> --session S01 --observation O1 [--link <KEY>] [--yes]`                                                                                                                   | when an observation is a real defect                                            | Reports the observation as a bug with `qj bug`'s confirmation: similar open bugs first, then create, link or skip. The report says it is the exploring agent's description, not a test result, with the recorded actions and their screenshots by hash. From the console: Report as a bug on the session's page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `qj release <fixVersion> [--sprint] [--publish <KEY>] [--yes]`                                                                                                                                    | before a release or at the end of a sprint                                      | Collects every ticket of the fix version (or sprint) and its latest executed run: status counts, open cases, tickets without a run, untrusted runs. Writes `exports/releases/<name>.md`; `--publish` comments on a ticket after a preview. Exit 0 only when every ticket is ready.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### Inspecting results

| Command                                                                                           | What it does                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qj evidence <TICKET> [--failed] [--case <TC>] [--trace <TC>] [--no-open] [--serve [--port <n>]]` | Statuses, failed assertions (expected vs actual), evidence files, cURL commands; opens `report.html`, videos or a Playwright trace unless `--no-open`; `--serve` serves the report and evidence on 127.0.0.1. |
| `qj logs <TICKET> [--follow] [--stage <s>] [--agent <role>] [--case <TC>]`                        | The structured event journal: stages, agent tool calls (allowed and denied), model usage, attempts. `--follow` while a run is running or an exploratory session holds it.                                     |
| `qj watch <TICKET> [--run <id>]`                                                                  | while a run runs (a console is running)                                                                                                                                                                       | A one-time sign-in address of the run's live view in the console: cases, current step, latest screen, preliminary outcomes, then the computed statuses. |
| `qj map [--out <dir>] [--openapi <file>]`                                                         | Application map over all runs: tested screens, endpoints and transitions, and the ones never tested (`qa-map/map.html`, `map.json`).                                                                          |
| `qj export <TICKET> [--out <dir>]`                                                                | Pipeline artifacts: `report.html`, `junit.xml`, `matrix.md/.csv`, `gates.json` and the evidence zip. Exit code = the run's.                                                                                   |
| `qj pull <TICKET> --run <id>`                                                                     | Downloads the evidence zip of a run from the ticket (e.g. from a CI run) and verifies it against its manifest.                                                                                                |

### Run management

| Command                                                                                                                                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `qj console [--port <n>]`                                                                                                               | Opens the local web console on 127.0.0.1: projects, tickets, runs with their computed statuses, plans, reports and evidence, read from the run files, with a sidebar of projects and their sections, and a run page that leads with its GO / NO-GO decision, its counts per status and tabs to its views; the plan review shows versions side by side with coverage and approves, revises or edits the plan. The printed address signs in only the browser that opens it; `qj console --signin-url` prints a one-time address (60 s) for another browser. A ticket's page shows its pipeline (fetch, plan, approve, run, audit, publish) with one next step, starts fetch, plan, run, resume, publish and bugs as background jobs, adds notes, records feedback on a FAILED case or an escaped defect, promotes PASSED cases (confirming before the push), verifies a run's certificate and reproduces a certified run, exports a run's files; a run's Visual baselines page shows each new or changed screenshot next to its baseline and the difference and accepts one image at a time; shows each job's state and log, cancels a running job and resumes a run whose job died; the publish preview, bug questions and manual steps are forms that wait for a person; a run's live view follows it as it runs, with its API calls, page requests and spec output, and its agent activity page lists the agents' tool calls with every denial and its rule; a project's page runs the regression packs, release readiness, the application map and the knowledge base (search, add, remove) as jobs, checks its health (doctor, recommendations, connection test, tools) and installs tools only after a confirmed plan; its Secrets page shows `secret://` references and whether they resolve, and replaces an `.env.local` value without ever showing it; its Settings page edits `.qa/qa.project.yaml` by section with a diff, the schema check and a confirmation; its Environments page lists the profiles, checks (or watches) their health and version, compares it with a ticket's change and edits a profile the same way, and for a profile built locally starts `qj env up` for a ticket as a job, shows its address or, for a BLOCKED start, the reason with the start-up output and service logs, and stops or restarts it; Explore on a ticket starts an exploratory session as a job, followed live on its session page (paused, stepped one action at a time or slowed down), with past sessions listed per project; its Cost page shows the month against the budget, the most and least expensive tickets and cases and the cost per model, role and stage, filtered by model, label, component and release and compared over weeks, months or releases, exported as CSV or XLSX; Add a project runs `qj init` from a form. `qj console --team team-console.yaml` runs it for a team on a server (behind TLS): people sign in through your OIDC provider, see only the projects they have a role in (viewer, tester, approver, admin, checked on every request) and every action is recorded with their name; it never installs tools or shows a secret value ([templates/team-console.yaml](templates/team-console.yaml)). |
| `qj status [--all] [--rebuild]` / `qj note <TICKET> "<text>"`                                                                           | What is in progress in the project: readiness, default environment, knowledge base, each open ticket with its state and the next command, and its notes. `--all` for every project; `--rebuild` rebuilds the index of open work.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `qj budget [--month YYYY-MM] [--ticket <KEY>] [--json] [--rebuild]`                                                                     | Spend against the ticket and month budgets: cost, tokens and active minutes against every limit, the most expensive tickets and cases, calls without a price; `--ticket` per version, case, role, model and stage; `--rebuild` regenerates the spend ledger from the run journals.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `qj resume [<TICKET>] [--env ...] [--build]`                                                                                            | Continues a run from its last checkpoint: plans if there is no plan, runs if approved; stops at human steps (approval, publish) and says what to do. Without a ticket: lists resumable work. A changed environment or secret after approval needs a confirmation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `qj clean <TICKET> [--run <id> \| --all]`                                                                                               | Removes containers, volumes and networks of the run (found by QAJitsu labels only), worktrees and `.env` files. Plan, specs, results, evidence, reports and journal stay. Runs used by another process are skipped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `qj runs <TICKET> [--keep <id> \| --unkeep <id>]`                                                                                       | Lists the runs of a ticket; a run marked keep is never removed by retention, with its evidence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `qj gc [--dry-run]`                                                                                                                     | Applies retention to every ticket (`cleanup.keep_last`, `cleanup.max_age_days`; runs marked `keep` and running runs are exempt). Journals of deleted runs are archived under `audit.retention_days`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `qj work reset <TICKET> [--delete]`                                                                                                     | Closes the ticket's open work so the next fetch starts a new run; `--delete` removes its runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `qj clean --project [--dry-run]`                                                                                                        | Retention for every run of the project and removal of stale git mirrors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `qj projects remove <slug> [--dry-run] [--yes] [--delete-audit]`                                                                        | Deletes a project's home after confirmation; its `.qa/` stays, journals are archived (`--delete-audit` deletes them too).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `qj projects archive <slug>` / `qj projects unarchive <slug>`                                                                           | Hides a project from lists and ticket prefixes, or shows it again; nothing is deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `qj projects export <slug> [--out <file>]` / `qj projects import <file> [--qa-dir] [--slug] [--map-path old=new] [--force]`             | Moves a project to another machine: profile, `.qa/` files and knowledge sources in one file, never secrets or the index.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `qj knowledge add <path...> [--tag t] [--include g] [--exclude g] [--yes]` / `qj knowledge add --qa-knowledge`                          | Adds documentation to the project's knowledge base (Markdown, text, HTML, DOCX, PDF, OpenAPI, `confluence:<SPACE>`, `jira:bugs/<component>`); only new or changed files are processed. Secrets are masked, `.env` and key files never indexed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `qj knowledge sync [--dry-run]` / `qj knowledge remove <source\|file>` / `qj knowledge reset [--keep-sources]` / `qj knowledge reindex` | Keeps the knowledge base in line with changed files, removes a source or file, empties it, or rebuilds it after changing the embedding model.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `qj knowledge list` / `qj knowledge search "<query>" [--tag t] [--limit n]`                                                             | Sources, counts, retrieval mode and embedding model; the ranked chunks agents would get for a query, with source, section and date.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### Quality and operations

| Command                                                                                                                                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qj bench --model <provider/model> [--role <role>] [--cases <file>] [--out <dir>] [--knowledge on\|off\|compare] [--context <policies>]` | Benchmarks a model on the demo-shop seeded bugs (`.qa/bench.yaml`): fresh run per case, `--build` with the bug switched on; reports detection rate, false FAILED, BLOCKED rate, plan acceptance, time, tokens, cost. `--knowledge compare` measures what the knowledge base adds; `--context default,compact,range=16000` runs every case once per context policy and names the cheapest one at the best quality. Real model calls; never in PR CI. Benchmark runs are never published. |
| `qj metrics [--format prometheus\|json] [--out <file>]`                                                                                  | Metrics over all runs: statuses per environment, BLOCKED reasons, duration, tokens and cost per ticket, plan acceptance, false-FAILED rate, guard denials, stuck runs. For Prometheus (textfile collector) and the example alerts.                                                                                                                                                                                                                                                      |
| `qj data clean [<TICKET>] [--run <id>] [--all] [--env <profile>]`                                                                        | Removes the test data crashed or kept runs left in an environment, by marker (`qj-<ticket>-<run>-…`), through `test_data.cleanup` or the data hook.                                                                                                                                                                                                                                                                                                                                     |
| `qj review-spec <TICKET> [--case <id>] [--accept \| --send-back <reason>]`                                                               | Shows generated specs next to their plan and records a person's decision (spec SHA-256, reviewer, time); a run with spec review on waits for it.                                                                                                                                                                                                                                                                                                                                        |
| `qj feedback <TICKET> (--case <id> --is <kind> \| --escaped <BUG>) [--note]`                                                             | Records what a person found after a run (a FAILED case that was no product bug, an escaped defect) for the quality metrics; never a status.                                                                                                                                                                                                                                                                                                                                             |
| `qj workflow poll [--once]` / `qj workflow serve [--port]`                                                                               | Pick tickets up from the start status: polling the tracker, or a webhook from a Jira automation with a shared secret or HMAC signature. Starts the run, moves the ticket to "in testing" with a comment, plans and posts the plan for approval.                                                                                                                                                                                                                                         |
| `qj workflow sync <TICKET> [--run <id>]`                                                                                                 | Plan approval in the Jira ticket: posts the plan waiting for approval, acts on `/qj approve v<N>`, `/qj revise <text>` and `/qj reject <reason>` from the approvers group, reminds when nobody answers (silence never approves).                                                                                                                                                                                                                                                        |
| `qj audit verify [<TICKET>] [--run <id> \| --all] [--file <journal>]`                                                                    | Verifies the SHA-256 hash chain of run journals (also archived ones); exit 1 when a chain is broken.                                                                                                                                                                                                                                                                                                                                                                                    |
| `qj audit trail <TICKET> [--run <id>]`                                                                                                   | Everything that influenced the verdict, with hashes: ticket, commit, plan versions and approvals, tests, versions, image digests, evidence, reports, journal and every prompt and answer; lists the gaps (exit 1).                                                                                                                                                                                                                                                                      |
| `qj audit collect <TICKET> [--run <id>] [--wait]`                                                                                        | Collects an audit the run sent to the provider's batch API (`verification.auditor_delivery: batch`, half price); until then its PASSED wait as NEEDS_REVIEW and nothing is published.                                                                                                                                                                                                                                                                                                   |
| `qj audit export <TICKET> [--run <id>] [--out <file>]`                                                                                   | The audit trail as one zip for an external auditor, readable without QAJitsu: files, `audit/trail.json`, `SHA256SUMS`, README; secret-scanned.                                                                                                                                                                                                                                                                                                                                          |
| `qj audit certify <TICKET> [--run <id>]`                                                                                                 | Issues the signed certificate (in-toto statement in a DSSE envelope, Ed25519) over a complete audit trail; `qj publish` does it too when `certificate.signing_key` is set.                                                                                                                                                                                                                                                                                                              |
| `qj audit timestamp <TICKET> [--run <id>]`                                                                                               | Timestamps the certificate at the configured RFC 3161 time-stamping authority (only its hash is sent); runs do this themselves, this is for a TSA that was unreachable.                                                                                                                                                                                                                                                                                                                 |
| `qj audit archive <TICKET> [--run <id>]`                                                                                                 | Keeps a certified run in write-once storage (S3 Object Lock) until the retention its certificate states; runs do this themselves when `archive` is configured.                                                                                                                                                                                                                                                                                                                          |
| `qj audit keygen`                                                                                                                        | Creates a signing key: the private key (0600, never printed) for the secret provider, the public key in `.qa/keys/`.                                                                                                                                                                                                                                                                                                                                                                    |
| `qj verify-report <path> [--key <pub>...] [--tsa-ca <ca>]`                                                                               | Checks a run folder or audit export offline: signature, Merkle root and every file; names each changed file (exit 1); checks the timestamp token when there is one.                                                                                                                                                                                                                                                                                                                     |
| `qj reproduce <path> [--env <env> \| --build]`                                                                                           | Runs a certified run again without agents (same frozen plan, same tests) and compares every case: same, different, not reproducible.                                                                                                                                                                                                                                                                                                                                                    |
| `qj telemetry export <TICKET> [--run <id>]`                                                                                              | Sends journal events not exported yet as OpenTelemetry traces, logs and metrics (backfill, retry). Normally automatic.                                                                                                                                                                                                                                                                                                                                                                  |

### CI helpers

| Command                                                            | What it does                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qj ci detect [--label <name>] [--paths <glob>...] [--format env]` | Works out whether and how to run from the CI environment: labelled PR/MR (ticket key from branch or title), `/qa approve v<N>` and `/qa revise <text>` comments (only from people with write access), manual runs, ticket automation. Writes GitHub outputs; `--format env` prints shell-safe exports (GitLab). |
| `qj ci comment <TICKET> --change <PR/MR URL> [--run <id>]`         | One updatable PR/MR comment (the plan while waiting for approval, the results afterwards) and the `qajitsu/<TICKET>` status check.                                                                                                                                                                              |
| `qj ci publish-plan <TICKET>`                                      | Posts the latest plan version to the ticket (one updatable comment).                                                                                                                                                                                                                                            |

### Every command with an example

```sh
# Projects and setup
qj init shop                                         # register a project, create .qa/ by detection
qj init bank --qa-dir ~/code/bank/.qa --jira-prefix BANK --no-use
qj use bank                                          # make it the active project
qj projects list                                     # all projects (--archived for hidden ones)
qj projects current                                  # the active project
qj --project bank status                             # any command in another project
qj setup --check                                     # what the project needs and what would be installed
qj setup --yes                                       # install it (Java, Android SDK, Appium, browsers, Docker...)
qj setup --download ./qj-bundle && qj setup --from ./qj-bundle   # offline machines
qj doctor --online --models                          # machine, config, secrets, ticket system, code hosts, models
qj doctor --fix --yes                                # install what doctor found missing
qj env check --env staging                           # every variable of a profile and of --build services
qj env up SHOP-482 --set api.FEATURE_X=1 --detach    # start the app from the run's worktree, no tests
qj env render SHOP-482                               # recreate the run's .env files (debugging a build)

# Knowledge base
qj knowledge add docs/ api/openapi.yaml --tag api    # files and folders
qj knowledge add confluence:SHOP jira:bugs/Payments  # online sources
qj knowledge add --qa-knowledge                      # the repository's .qa/knowledge/
qj knowledge sync --dry-run                          # what changed in the sources
qj knowledge search "cancel a paid order" --limit 5  # what the agents would get
qj knowledge list                                    # sources, chunks, mode, embedding model
qj knowledge remove docs/old.md                      # a file or a whole source
qj knowledge reset --keep-sources                    # empty it, rebuild later with sync
qj knowledge reindex                                 # after changing the embedding model

# The flow
qj test SHOP-482 --env staging                       # fetch, plan, run, publish in one go
qj fetch SHOP-482 --pr https://github.com/shop-org/backend/pull/12
qj fetch SHOP-482 --ref backend=release/2.4          # a branch, tag or SHA instead of a linked PR/MR
qj fetch SHOP-482 --ref backend=@working-tree        # uncommitted code of a local repository, frozen as a version
qj plan SHOP-482 --depth smoke                       # plan with review; only high-risk cases
qj plan SHOP-482 --revise "add a case for expired codes"
qj approve SHOP-482 --version 2 --approver "Ana Kowalska"
qj approve SHOP-482 --reuse-from latest              # new commits, same ticket text: reuse the approved plan
qj run SHOP-482 --env staging                        # a deployed environment
qj run SHOP-482 --build --set api.FEATURE_X=1        # the app built from the change's commit
qj run SHOP-482 --build --fix-check                  # a bug fix: FAIL before the fix, PASS with it
qj run SHOP-482 --cases TC-02 --headed --step        # one case in a visible browser, step by step
qj watch SHOP-482                                    # live progress page while a run runs
qj answer SHOP-482 TC-02 S3 --passed --note "code arrived"   # a manual step a CI run waits for
qj baseline accept SHOP-482                          # screenshots without a baseline become baselines
qj publish SHOP-482                                  # preview, then the ticket comment and evidence
qj bug SHOP-482 --cases TC-03                        # FAILED case → bug in the ticket system (similar bugs first)
qj promote SHOP-482 --dry-run                        # PASSED cases as a pack for the tests repository
qj regression --env staging --packs SHOP-482         # promoted packs again, no models
qj retest --env staging                              # every known failure again on the new version, no models
qj release-check --build                             # is the Android release package fit to ship, no models
qj release 2.4.0 --publish SHOP-500                  # readiness of every ticket of a fix version
qj explore SHOP-482 --goal "check the cart around the change" --time-box 15 --headed --slow-mo 500
qj explore SHOP-482 --mobile --goal "log in and pay without an address"   # the mobile app on its device
qj explore DEMO-1 --cli qj --goal "qj env up and qj explore on the same run, with Ctrl+C in the middle"
qj explore review SHOP-482 --session S01 --accept O1,C2 --reject F1   # what the planner may use
qj explore promote SHOP-482 --session S01 --observation O2

# Results
qj evidence SHOP-482 --failed                        # expected vs actual, evidence, cURL
qj evidence SHOP-482 --trace TC-02                   # Playwright Trace Viewer of a web case
qj evidence SHOP-482 --serve --port 8080             # report and evidence over HTTP on 127.0.0.1
qj logs SHOP-482 --follow --agent author             # the journal while a run runs
qj export SHOP-482 --out ./artifacts                 # pipeline artifacts
qj pull SHOP-482 --run 20261004-1046-k7f3            # a CI run's evidence zip from the ticket, verified
qj map --openapi api/openapi.yaml                    # application map over every run

# Runs and cleanup
qj status --all                                      # open work in every project
qj note SHOP-482 "waiting for test data"             # shown by status
qj resume SHOP-482                                   # continue from the last checkpoint
qj runs SHOP-482 --keep 20261004-1046-k7f3           # protect a run from retention
qj clean SHOP-482 --all                              # containers, worktrees, .env files of every run
qj clean --project --dry-run                         # retention and stale mirrors for the project
qj gc                                                # retention for every ticket
qj work reset SHOP-482 --delete                      # start the ticket over
qj projects archive bank                             # hide a project (unarchive shows it again)
qj projects export shop --out shop.profile.yaml      # move a project to another machine
qj projects import shop.profile.yaml --qa-dir ~/code/shop/.qa
qj projects remove bank --dry-run                    # what would be deleted

# Quality and operations
qj bench --model ollama/qwen3:32b --knowledge compare
qj metrics --format prometheus --out /var/lib/node_exporter/qajitsu.prom
qj audit verify --all                                # hash chains of every journal
qj audit trail SHOP-482                              # everything behind the verdict, with hashes and gaps
qj audit export SHOP-482                             # one zip for an external auditor
qj verify-report audit.zip --key .qa/keys/<id>.pub   # check a certified run offline
qj telemetry export SHOP-482                         # resend journal events as OpenTelemetry

# CI
qj ci detect --label qa --format env                 # whether and how to run in this pipeline
qj ci publish-plan SHOP-482                          # the plan as a ticket comment
qj ci comment SHOP-482 --change https://github.com/shop-org/backend/pull/12
```

---

## 7. Statuses and exit codes

| Status           | Meaning                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **PASSED**       | every step ran, every planned expectation was verified and matched, evidence complete, no healing, auditor and canary agree |
| **FAILED**       | an expected value did not match: a finding (bug or a wrong expectation)                                                     |
| **FLAKY**        | failed first, passed on retry                                                                                               |
| **BLOCKED**      | could not be tested: environment down, the app did not start, no valid spec, device unavailable, token budget               |
| **NOT_RUN**      | in the plan but not executed                                                                                                |
| **NEEDS_REVIEW** | ran, but a person must look: healed spec, missing evidence, auditor or canary doubt                                         |

| Exit code | Meaning                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------- |
| 0         | all passed                                                                                     |
| 1         | at least one FAILED                                                                            |
| 2         | no FAILED, but something is BLOCKED, FLAKY, NOT_RUN or NEEDS_REVIEW (or a publish gate failed) |
| 3         | configuration or framework error                                                               |

These are the codes of `qj run`, `qj test`, `qj resume`, `qj export` and `qj regression`. A command-line usage problem
(a missing argument, an unknown option or command) exits `3` for every command, never `1`; `--help` and `--version`
exit `0`. Commands that ask before
they act use `2` for "not confirmed" (`publish`, `bug`, `promote`, `baseline accept`, `release --publish`);
`qj release` exits `1` when the release is not ready; `qj audit verify` exits `1` when a chain is broken; `qj doctor`
and `qj init` exit `2` or `3` when something is missing; `qj setup` exits `1` when a tool failed or needs a manual
step and `2` when it stopped before changing anything. Every command:
[docs/cli/commands.md](docs/cli/commands.md).

---

## 8. What QAJitsu writes to disk

Everything lives in the project's home (`~/.qajitsu/projects/<project>/`, layout in [Projects](#4-projects)); one
run folder looks like this:

```text
~/.qajitsu/projects/<project>/runs/  workspace root (workspace.root, or QAJITSU_WORKSPACE)
  SHOP-482/
    index.json, latest              runs of the ticket
    20261004-1046-k7f3/             one run
      run.json                      state: checkpoints, repos and SHAs, approval, environment, results
      ticket/                       the ticket as fetched
      repos/<alias>/                worktrees at the change's commit (+ .diff, change.json)
      analysis.json, plan/          analysis, plan versions (.yaml + .md), plan.approved.yaml
      specs/                        generated specs (specs/healed/vN/ for healed ones)
      results/<TC>.json             what the runner recorded, per attempt
      results/matrix/<combo>/       results of further browser and viewport combinations
      results/locale/<name>/        results of locale runs
      evidence/                     requests, responses, screenshots, videos, traces, HAR, logs, messages + manifest.json (SHA-256)
      checks/                       auditor, canary and failure-hint records
      manual/                       manual steps waiting for an answer and the answers (qj answer)
      explore/<session>/            exploratory sessions: actions, observations, recordings, report.html
      report/                       report.html, matrix.md/.csv/.xlsx, junit.xml, gates.json, graph.json, bugs/, published/
      journal/events.jsonl          hash-chained event journal
      logs/                         QAJitsu and service logs
      env/                          generated secrets during --build (0600, deleted after use)
      knowledge/chunks.json         documentation chunks the agents were given (documentation quotes are checked against it)
      map/around.json               the application map around the change, computed before planning
      live/<TC>.png                 latest screenshot of each case while it runs, for qj watch (not evidence)
      imported/cases.json           manual test cases imported by fetch, with the status of each source (plan citations are checked against it)
  .audit/                           journals of deleted runs (audit retention)
```

---

## 9. Configuration (`.qa/`)

| File                                          | Purpose                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.qa/qa.project.yaml`                         | the project: ticket system, code hosts, repositories, environments, models, services and build, mobile, verification, telemetry, cleanup, audit, web, publish and knowledge base options. Schema: `schemas/qa.project.schema.json`; reference: `templates/qa/qa.project.yaml`                                                                                 |
| `.qa/envs/<name>.yaml`                        | an environment: `base_url`, health and version paths, test accounts as aliases with `secret://` passwords (one account or a `pool:` of accounts, optionally limited to `lanes:` or `shared: true`), login recipe or `auth/` script, web session, feature flags, `production: true` for production                                                             |
| `.qa/knowledge/*.md`                          | short domain notes the team commits (business rules, glossary), always given to the agents in full; larger documentation goes into the [knowledge base](#5-knowledge-base)                                                                                                                                                                                    |
| `.qa/routes.yaml`                             | route patterns (`/product/:id`) for the transition graph and the application map                                                                                                                                                                                                                                                                              |
| `.qa/hooks/`                                  | `seed` after `--build` starts the app; `setup`/`teardown` around every run (`hooks:` in the project config); `BASE_URL` and the run marker `QAJITSU_RUN`, no secrets                                                                                                                                                                                          |
| `.qa/auth/`                                   | login scripts for logins one request cannot do (forms, cookies, SSO): `login: { script: auth/<file> }` in a profile; values are masked                                                                                                                                                                                                                        |
| `.qa/stubs/<name>/`                           | WireMock/Mockoon mappings for stubbed dependencies                                                                                                                                                                                                                                                                                                            |
| `.qa/bench.yaml`                              | benchmark cases                                                                                                                                                                                                                                                                                                                                               |
| `web.matrix` in `qa.project.yaml`             | browsers (`chromium`, `firefox`, `webkit`, `chrome`, `chrome-beta`, `msedge`, `msedge-beta`) and viewports (`{ name, width, height }`) for web cases; the first combination is the primary run                                                                                                                                                                |
| `web.test_state` in `qa.project.yaml`         | the global the application exposes its state on for `state.*` checks (`__QA_STATE__` by default): canvas charts, maps, editors                                                                                                                                                                                                                                |
| `http_auth` in `.qa/envs/<name>.yaml`         | `{ username, password: secret://... }` for an environment behind HTTP authentication; used by the browser and the API client                                                                                                                                                                                                                                  |
| `.qa/fixtures/`                               | files web cases upload, named by the plan (`files: { avatar: { fixture: images/avatar.png } }`)                                                                                                                                                                                                                                                               |
| `execution:` in `qa.project.yaml`             | how cases run: `workers: { api, web }` cases at once per lane, `web_combinations` browsers of the matrix at once, `sequential: true` for one case at a time, `account_wait_s` for a free pool account                                                                                                                                                         |
| `approval:` in `qa.project.yaml`              | the plan approval flow: `flow: [person]` (default) or with `model` steps, `model` (the approver, another model than the planner), `model_only: as-computed \| review`, `jira: off \| comment` ([details](docs/cli/plan.md#approval-flow-with-model-approvers-req-plan-10-adr-0010))                                                                           |
| `code:` in `qa.project.yaml`                  | how much code QAJitsu may read: `access: full` (default; repositories at the change), `metadata` (PR/MR title, description and changed file names, no code) or `none` (nothing from the code hosts); without code, plans come from the ticket, documentation and the environment's pages, and `--build` is refused                                            |
| `decision:` in `qa.project.yaml`              | the GO / NO-GO policy: `version` (shown in every report) and `tolerate: { medium: [...], low: [...] }`, statuses of those cases that do not stand in the way of GO; high priority cases are never tolerated                                                                                                                                                   |
| `budget:` in `qa.project.yaml`                | `max_minutes` and `max_cost_usd` per run: once reached, the remaining cases are NOT_RUN with the reason; `ticket` and `month` limits (`max_cost_usd`, `max_tokens`, `max_minutes`) per version of a ticket and per calendar month in `time_zone`, shown by `qj budget` ([guide](docs/guides/models-and-verification.md#ticket-and-month-budgets-req-flow-06)) |
| `workflow:` in `qa.project.yaml`              | the team's Jira workflow: `statuses` per role, `passed_to_done`, `qa_assignee`, `authors`, `attention_label`, `max_runs_per_day`, `approvers_group`, `remind_after_h`, `max_revisions` ([guide](docs/guides/jira-workflow.md))                                                                                                                                |
| `readiness:` in `qa.project.yaml`             | the readiness gate before the first plan: extra `risk_rules` over the changed paths and when the result is commented (`always`, `not_ready`, `never`)                                                                                                                                                                                                         |
| `timing:` in `qa.project.yaml`                | `budgets_s` per stage; over it is a warning with the measured time, never a status                                                                                                                                                                                                                                                                            |
| `archive:` in `qa.project.yaml`               | write-once storage of certified runs: S3 Object Lock `endpoint`, `bucket`, `prefix`, `path_style`, keys as `secret://`, `mode` (`compliance` or `governance`), `retention_days` ([guide](docs/guides/certificates.md))                                                                                                                                        |
| `publish.oversized` in `qa.project.yaml`      | attachments over the limit go to S3 (`endpoint`, `bucket`, `prefix`, `path_style`, keys as `secret://`) and the comment links them for `link_hours` (1 to 168); the access key id is part of each link, use a key of its own ([details](docs/cli/publish.md#oversized-attachments-in-object-storage-req-pub-02ac3))                                           |
| `models.cache_ttl`, `models.max_input_tokens` | prompt cache duration (`auto` from the project's rhythm, `5m`, `1h`, `off`) and the most input tokens one call may send; prices with `cached_input`, `cache_write` and dated `prices` under `cost_per_mtok`                                                                                                                                                   |
| `models.context_summaries`                    | summaries of context that does not fit by the `summary` model, the last resort: `no-tools` (default; only for roles whose model cannot read handles), `allowed`, `off`; cached by input hash                                                                                                                                                                  |
| `models.context_shares`                       | shares of a call's context budget per source kind (`{ diff: 0.5, knowledge: 0.2 }`, at most 1 together): over the budget a source over its share is reduced first; unused shares go to the others                                                                                                                                                             |
| `.qa/baselines/`                              | approved screenshots for visual checks, written only by `qj baseline accept`; `visual: { threshold, color_threshold }` in `qa.project.yaml`                                                                                                                                                                                                                   |
| `locales:` in `qa.project.yaml`               | locales and time zones cases can run in (`{ name: pl-PL, timezone: Europe/Warsaw }`); a plan case lists its own                                                                                                                                                                                                                                               |
| `messages:` in `qa.project.yaml`              | message capture for e-mails, SMS gateways and webhooks: `base_url` (webhook.site or self-hosted, must be on `environments.allowlist`), `email_domain`, `api_key: secret://...`, `timeout_s`                                                                                                                                                                   |
| `notifications:` in `qa.project.yaml`         | Slack, Microsoft Teams, e-mail or webhook channels told when a plan, manual step, publish preview or author question waits for a person and when a run ends: `channels: [{ name, type, url: secret://..., on }]` (e-mail: SMTP `host`, `from`, `to`, `password: secret://...`), `console_url` for the links                                                   |
| `console_url` in `qa.project.yaml`            | the project's console (a team console's address): Jira comments and notifications link the run there                                                                                                                                                                                                                                                          |
| `test_cases:` in `qa.project.yaml`            | existing manual test cases imported by `qj fetch`: `{ type: xray, client_id, client_secret }`, `{ type: zephyr, token }`, `{ type: testrail, base_url, user, token, project_id }` or `{ type: file, path: cases.csv }` (`.csv` or `.xlsx`; columns id, ticket, title, step, expected)                                                                         |
| `.qa/toolchain.yaml`                          | tool versions for this project, private mirrors (npm with a `secret://` token, Playwright, Java, Android, Homebrew), proxy and company CA for `qj setup`; `~/.qajitsu/toolchain.yaml` holds the same for the machine                                                                                                                                          |
| `.env.local` (next to `.qa/`, not committed)  | secret values for `secret://env/NAME`                                                                                                                                                                                                                                                                                                                         |

Layers, each overriding the previous: defaults → `qa.project.yaml` → `envs/<env>.yaml` → secrets → run options
(`--env`, `--set`, `QAJITSU_WORKSPACE`). The effective configuration (secrets masked) is stored in `run.json`.

Minimal example:

```yaml
project: shop
jira:
  {
    type: cloud,
    base_url: https://shop.atlassian.net,
    email: secret://env/JIRA_EMAIL,
    token: secret://env/JIRA_TOKEN,
    project_key: SHOP,
  }
code_hosts: { github: { type: github, token: secret://env/GITHUB_TOKEN } }
repos: { backend: { host: github, path: shop-org/backend, openapi: api/openapi.yaml } }
environments: { default: staging, allowlist: [https://staging.shop.example] }
models:
  providers: { anthropic: { type: anthropic, api_key: secret://env/ANTHROPIC_API_KEY } }
  roles: { default: anthropic/claude-sonnet-5-5 }
test_types: [api, web]
```

Optional sections for the newer features (each one is off until it is configured):

```yaml
web:
  video: retain-on-failure # always | off
  matrix:
    browsers: [chromium, firefox]
    viewports: [{ name: desktop, width: 1280, height: 800 }, { name: phone, width: 390, height: 844 }]
locales: [{ name: pl-PL, timezone: Europe/Warsaw }, { name: de-DE, timezone: Europe/Berlin }]
visual: { threshold: 0.01 }
messages: { base_url: https://webhook.site, api_key: secret://env/WEBHOOKSITE_KEY } # e-mail, SMS, webhooks
manual: { timeout_s: 900 } # how long a run waits for a person at a manual step
notifications: # Slack, Teams, e-mail or a webhook: what waits for a person, and every run's end
  console_url: http://127.0.0.1:4173
  channels: [{ name: qa-team, type: slack, url: secret://env/SLACK_WEBHOOK_URL }]
budget: { max_minutes: 30, max_cost_usd: 5 }
execution: { workers: { api: 4, web: 2 }, web_combinations: 2 } # lanes at once; sequential: true for one by one
test_cases: # existing manual test cases for the planner
  - {
      type: testrail,
      base_url: https://shop.testrail.io,
      user: qa@shop.example,
      token: secret://env/TESTRAIL_KEY,
      project_id: 3,
    }
  - { type: file, path: testcases.csv }
repos:
  backend: { host: github, path: shop-org/backend, openapi: api/openapi.yaml }
  tests: { host: github, path: shop-org/e2e-tests, role: tests, promote_dir: tests/qajitsu } # promote / regression
verification: { auditor: optional, canary: true, triage: on } # auditor_delivery: batch for half-price audits
```

---

## 10. Additional features

Each feature below explained in depth, with diagrams (how it works, why it exists, when to use it): [docs/features/](docs/features/README.md); the everyday flows end to end, from setup to a release: [docs/features/flows.md](docs/features/flows.md).
How QAJitsu is built: [docs/architecture/](docs/architecture/overview.md).

- **API, web, mixed and mobile tests.** Web runs in Chromium (Firefox and WebKit configurable) with a screenshot per
  step, full-page screenshot, DOM, video and trace on failure, HAR and console log. The recorded traffic is read by
  code: a failed step lists the requests that went wrong (5xx, 4xx, timeouts, allowlist refusals, CORS, redirects to
  login) next to the failure and for the failure hints, and the report shows which case reached which endpoint of the
  change. The page's WebSocket messages can be checked (`websocket.received`, `websocket.sent`). Mixed cases combine
  API and UI.
  Android runs through Appium on an emulator QAJitsu starts; iOS through a device farm. A mobile case can preset
  Android permissions, start the app with launch extras from the plan (e.g. a debug start route) and copy files of
  `.qa/fixtures/` into the app before it starts, such as a recorded motion that a camera app's debug build replays in
  place of the camera. [docs/guides/mobile.md](docs/guides/mobile.md)
- **Real web pages, not only forms.** Uploads (file inputs, file choosers, drop zones; files from `.qa/fixtures/` or
  generated from the plan) and downloads checked by name, type, size, hash and content (CSV, JSON, XLSX, PDF);
  elements inside iframes (`frame:title:Payment >> testid:pay`) and narrowed by their context
  (`role:row >> has-text:Anna >> role:button:Delete`, `testid:card >> nth:2`), pop-ups and new tabs; hover, double and right click,
  drag and drop, keys, scrolling of infinite lists; Shadow DOM; canvas charts through the application's test hook or
  an element screenshot; browser dialogs answered as the plan says; a fixed start time and moving the clock; browser
  permissions and location; logins with cookie sessions and account secrets typed by the runner into login forms (`ui.fillSecret`), TOTP codes, codes from e-mails and SMS (`ui.fillCode`), single sign-on through the provider's pages and captcha bypass headers; several users in one case, each in their own browser session (`ui.session("buyer")`); phones and tablets emulated in the browser (`web.matrix.devices`, always reported as emulated) and touch gestures on the web and in native apps (swipe, tap, long press, pinch, pull to refresh); installable apps (manifest, service worker in Chromium) and offline mode; staging behind
  HTTP authentication. [docs/guides/web-actions.md](docs/guides/web-actions.md)
- **Built environments (`--build`).** Docker Compose from the change's worktree with a generated overlay (labels,
  dynamic ports), managed processes, WireMock/Mockoon stubs (listed in the report as not real), health checks, seed
  hook, variables from templates and secrets, cleanup policy. The compose file of the change is checked before it
  starts (no privileged containers, host mounts or public ports). [docs/cli/build-and-runs.md](docs/cli/build-and-runs.md)
- **API bodies beyond JSON.** Specs send `multipart/form-data`, urlencoded forms, raw binary and plain text
  (`client.multipart({ fields, files })`, `client.form()`, `client.binary("<file key>")`, `client.text()`), with files
  named by their key in the plan, never by path. A response that is a file (a PDF, an image, an export) is kept as
  evidence with its SHA-256 and checked like a download (`download.name|type|size|sha256|rows|texts|fields`); form
  fields and text bodies are masked.
- **Waiting for asynchronous outcomes.** A plan step with `"wait": { "timeout_s": 30, "interval_s": 2 }` repeats its
  request or page check until every expectation of the step holds or the time is up; only the plan sets the wait.
  Each round is evidence (`S2-wait.json`), the report shows how long it took, and a check not met in time fails with
  the last observed value. A round that leaves out a planned check never counts as met.
- **Test data per case.** A plan case lists the records it needs (`"test_data": [{ "name": "lamp", "kind": "product",
"with": { "stock": 3 } }]`); code creates them before each attempt through the application's API (`test_data.kinds`)
  or the project's data hook, marked `qj-<ticket>-<run>-<case>-a<n>`, gives them to the spec (`data.get("lamp")`) and
  removes them afterwards (`--keep` leaves them). Data that cannot be created makes the case BLOCKED before any step;
  `qj data clean` removes what crashed runs left.
- **Environment readiness for the ticket.** Before the first case QAJitsu checks that the environment runs the
  ticket's change: each repository's deployed commit is read (a version endpoint, the deployments API of GitHub or
  GitLab, Argo CD, or a script for image labels) and must be the change or contain it (merged); then health,
  migrations, feature flags the ticket needs, test account logins and dependencies (`environments.readiness`). Not
  ready: no case runs (BLOCKED with the reason), optionally after waiting for the deployment; in pull mode the ticket
  is parked in its start status. `qj run --env-not-confirmed "<reason>"` runs anyway; its results are marked
  "environment not confirmed" and never count as verified for a release. The report is in `run.json`, `report.html`,
  the certificate and, as configured, a ticket comment.
- **OpenAPI contract validation** of every response against the document in the analysed commit.
- **Bug fix verification.** For a Bug ticket the planner marks the cases that reproduce the defect;
  `qj run <TICKET> --build --fix-check` runs them on the commit before the fix (they must FAIL) and with the fix (they
  must PASS), with the same approved plan and specs, and shows both side by side in the report and on the ticket.
- **Passive observations.** While web cases run, QAJitsu records browser console errors, 4xx/5xx responses and
  axe-core accessibility violations of every visited page. They appear in `report.html` and the ticket comment in
  their own section and never change a status or a count; switch checks off or ignore entries under `observations:`.
- **Your existing tests repository.** A repo with `role: tests` is checked out on every fetch. The planner sees its
  test titles and lists in `existing_coverage` what is already covered (each claim checked by code against the real
  file and title); the author gets its selector strategy, page-object selectors and README/CONTRIBUTING conventions.
- **Exploratory sessions.** `qj explore <TICKET> --goal "..."`: an agent explores the app towards a goal; QAJitsu
  performs and records every action (screenshots, video, trace, network), enforces the time box and step budget, and
  writes a review report with observations and steps to reproduce. Observations are proposals, never statuses;
  a summary before any action is rejected, so a model cannot describe testing it never did. Every item of the goal
  (`--check "..."`, repeatable, or the explorer's own checklist) ends up done with the actions that did it or not done
  with the reason, and every finding cites actions; code refuses invented action ids and, for command-line tools, flags
  that no command ran. `qj explore promote` turns an observation into a draft plan case. `qj explore review` lets a
  person accept or reject what a session found before planning; the planner sees only accepted items and cites them as
  `{kind: explore}`, and accepted not-done items no case covers become open questions.
- **Exploring mobile apps.** `qj explore <TICKET> --mobile --goal "..."`: the same on the app of the `mobile` section, on
  an emulator, a connected device or a farm. The agent taps, types, swipes and goes back; QAJitsu types passwords
  itself, brings the app back when it closes and says so, and records the screen and the device log. An observation
  becomes a mobile case. Details: [docs/guides/mobile.md](docs/guides/mobile.md).
- **Retest of known failures.** `qj retest` runs every case that FAILED in the latest run of each ticket again on the
  version deployed or installed now, with the same approved steps and byte for byte the spec that failed. Code decides:
  fixed, still failing, returned (it was fixed before) or not verified, e.g. when it passes on the same version it
  failed on. A retest never replaces the ticket's own run.
- **Release check of a mobile app.** `qj release-check --build` builds the Android release from a clean checkout and
  checks the package: release signature, permissions, no developer address, backup setting, starts without a crash, links
  answer. READY only when every check is OK; what could not be checked is reported as such. Details:
  [docs/guides/mobile.md](docs/guides/mobile.md).
- **Interruptions in mobile tests.** A planned step can put the phone offline, lock it, restart it, move its clock, update
  the app from the previous version or move it to a new phone. QAJitsu performs and checks the condition itself; one that
  did not happen makes the case BLOCKED.
- **Approval flow with model approvers.** `approval.flow` in the project config lists person and model steps
  (`[person]` by default). A model approver, another model than the planner, approves, asks for a revision with
  reasons or hands over to a person; plans with flagged values or open questions always go to a person. Each decision
  is kept in `run.json` and the journal with the hashes of the plan, prompt and answer, checked by the
  `approval-intact` gate and `qj audit verify`, and with `approval.jira: comment` posted to the ticket, one comment per
  decision. A plan no person approved is marked in every report; `approval.model_only: review` makes its PASSED
  results NEEDS_REVIEW. Details: [docs/cli/plan.md](docs/cli/plan.md).
- **Exploring command-line tools.** `qj explore <TICKET> --cli <tool> --goal "..."` lets the agent use any CLI
  described in `explore.cli` (QAJitsu's own `qj` in the demo) like a tester in a terminal: it answers prompts,
  presses Ctrl+C, runs commands side by side and checks what was left running. Every session runs in a throwaway
  sandbox with its own HOME, only the configured variables and an allowlist proxy; QAJitsu runs only that program,
  with argument arrays, records every command's exit code, output and changed files, and stops everything the session
  started. You watch it live: one line per command by default, `--headed` for the whole terminal as it happens
  (`--slow-mo` to follow it); the terminal is recorded (`terminal.cast` for `asciinema play`, a transcript in
  `report.html`). `qj explore promote` turns an observation into a regression test proposal.
- **Exploration through MCP.** The author can look at the running app through MCP servers (e.g. Playwright MCP) to
  find selectors: `mcp.servers` in the project config, only the listed tools, every call through the guard and the
  journal, URLs checked against the environment allowlist, nothing stored as results or evidence.
- **Healer.** Broken selectors and waits in web specs are repaired by an agent; assertions are locked by an AST diff,
  and a healed pass is NEEDS_REVIEW.
- **Independent auditor and canary.** A second model reviews every PASSED against plan, results, evidence and
  screenshots; the canary re-runs one case with an inverted expectation that must fail. Both can only downgrade.
  [docs/guides/models-and-verification.md](docs/guides/models-and-verification.md)
- **Any model, per role.** Anthropic, OpenAI, Google, OpenAI-compatible gateways (LiteLLM, OpenRouter, vLLM), Ollama; a LiteLLM or OpenRouter gateway tells QAJitsu what each of its models can do and costs ([guide](docs/guides/models-and-verification.md#gateways-litellm-and-openrouter)); capability
  checks per role; token budget per run; cost estimates; `qj bench` to compare models.
- **Context manager.** Every model call is built from typed fragments by code: each role sees only what it may see,
  untrusted text sits in data blocks with a per-run marker, and a call that fits its model's budget is sent whole.
  Over the budget, code ranks fragments by relevance to the ticket and plan, trims logs and diffs with their structure
  kept, and leaves the rest behind handles that agents read with `read_context` and `search_context`. Large changes are
  analysed in parts; long tool loops are compacted only when the next step would not fit; a model summary is the last
  resort, cached by input hash. An optional local embedding model adds similarity as a second signal; lessons of
  earlier runs (`qj feedback`, plan revisions) reach the analyst and planner. Every call's snapshot is journaled,
  `qj logs` shows it in one line, `qj audit verify` rebuilds each input from it, `qj metrics` exports usage per role
  and model, and `qj bench --context` compares budgets. [docs/architecture/context-manager.md](docs/architecture/context-manager.md)
- **Secrets and masking.** `secret://` references only; values masked in logs, evidence, reports, telemetry and ticket comments;
  a secret scan gate before publishing.
- **Tool guard.** Agents cannot write results, evidence, the plan, the journal or `run.json`, cannot read generated
  secrets, and cannot reach hosts outside the allowlist; every decision is journaled.
- **Tamper-evident journal.** Hash chain, anchors in `run.json`, `journal-intact` publish gate, a seal of results, specs and the evidence manifest when a run ends (`run-sealed` gate), `qj audit verify`,
  separate audit retention.
- **Audit trail and signed certificate.** Every prompt, answer and tool call of every model is stored masked
  (`journal/agents.jsonl`); `qj audit trail` lists everything behind the verdict with hashes and the gaps;
  `qj audit export` gives an auditor one zip with `SHA256SUMS`. A run with a complete trail gets a signed certificate
  (in-toto statement in a DSSE envelope, Ed25519, Merkle root) shown in `report.html` and the Jira comment;
  `qj verify-report` or the dependency-free `tools/verify-certificate.mjs` checks it offline and names any changed file.
  [docs/guides/certificates.md](docs/guides/certificates.md)
- **Reports.** `report.html` with a timeline and the transition graph, matrices (md/csv/xlsx), `junit.xml`, evidence zip.
- **Observability.** OpenTelemetry traces, logs and metrics (`telemetry.otlp`); a ready Grafana stack with the
  QAJitsu dashboard (`ops/grafana`); `qj metrics` with Prometheus alert examples; the application map (`qj map`).
  [docs/guides/observability.md](docs/guides/observability.md)
- **CI/CD.** GitHub Action and workflow, GitLab template, Docker image, Jenkinsfile; label, `/qa` comment, manual and
  ticket triggers; approval through a protected environment, a manual job, `/qa approve v<N>` or Jenkins `input`;
  PR/MR comment and status check; JUnit and artifacts. [docs/guides/ci-cd.md](docs/guides/ci-cd.md)
- **Plugins.** Integrations are installed on demand (REQ-GEN-11): `qj plugin list|add|remove`, `qj doctor` names a
  missing plugin with the command that installs it, `qj setup` and `qj doctor --fix` install them at the version of
  the release, checked against their published checksums and without install scripts. Every integration, what stays
  in the core and the order they move out: [docs/architecture/plugins.md](docs/architecture/plugins.md).
- **Claude Code plugin.** `/qa-plan`, `/qa-run`, `/qa-evidence` in a Claude Code chat; approval always stays with
  you. Install: `/plugin marketplace add <path or repo of qajitsu>` then `/plugin install qajitsu@qajitsu`.
- **Run management.** One folder per run, locks so two processes never write one run, `resume`, `clean`, `gc`,
  `work reset`, `runs --keep`.
- **Projects.** Several systems under test on one machine, each with its own home in `~/.qajitsu/projects/<slug>/`
  (runs, git mirrors, code index cache, knowledge base, exports, logs); `qj use`, `qj status --all`, ticket prefixes,
  isolation enforced by the guard; `qj projects export|import` moves a project to another machine. [Projects](#4-projects)
- **Knowledge base.** Markdown, text, HTML, DOCX, PDF, OpenAPI, Confluence spaces and resolved bugs of the ticket system per project;
  embedded LanceDB (or a shared Chroma server), full or hybrid retrieval, secrets masked before indexing; the analyst
  and planner cite it and code checks every quote; `qj bench --knowledge compare` measures what it adds.
  [Knowledge base](#5-knowledge-base)
- **Failure hints.** Every FAILED case gets a suggested cause (product bug, test bug, environment, data) citing
  steps, assertions, evidence or logs; code drops hints without real evidence and a hint never changes a status.
  Every BLOCKED case gets the likely cause (spec, plan, environment, tooling, configuration) and the next step to
  take, printed under the result table of `qj run` and shown in the matrix and report.
  [docs/guides/models-and-verification.md](docs/guides/models-and-verification.md)
- **Browser and viewport matrix.** `web: { matrix: { browsers: [chromium, firefox, webkit], viewports: [...] } }`
  runs web cases in every combination; the matrix, report and ticket comment show the status per combination, and a
  case is PASSED only when all of them passed. Besides the engines the matrix takes Google Chrome and Microsoft Edge
  (`chrome`, `chrome-beta`, `msedge`, `msedge-beta`), installed by `qj setup` and listed with their versions by
  `qj doctor`; every combination is named with the exact browser version it ran in. A missing browser is BLOCKED with
  the install command; real Safari and older versions (`safari`, `chrome@118`) need a device farm and are BLOCKED
  without one, never replaced by another browser. Cases with manual steps run in the first combination only.
- **Test depth, estimate and budget.** `qj plan --depth smoke|standard|full` keeps cases by risk and records why;
  every run starts with an estimate of time and model use from past runs; `budget: { max_minutes, max_cost_usd }`
  stops a run gracefully with NOT_RUN for what is left.
- **Ticket and month budgets.** `budget.ticket` and `budget.month` cap the cost, tokens and active minutes of one
  version of a ticket and of the whole project per month. Every model call is recorded in a spend ledger by code,
  attributed to its case (the auditor's shared by the cases it reviewed) or to the ticket; `qj budget` shows the
  month against its limits and the most expensive tickets and cases, `qj status` the tickets close to theirs. A
  budget stop never changes a status: what ran is reported, the rest is NOT_RUN with the reason. Deleting or editing
  the ledger stops new runs until `qj budget --rebuild` regenerates it from the run journals.
- **Failures marked on screenshots.** A failed web or mobile step gets a copy of its screenshot with a numbered red
  box around each failing element (wrong text, disabled, hidden) and each region that changed against the visual
  baseline (a moved element gets a box at both places). A missing element is named in the notes; with a baseline
  the baseline copy shows what disappeared. Drawn by code from the failed checks, never changing a status. It works
  for any web or mobile app: boxes come from the plan's element checks (`elements.<selector>`) and visual checks,
  are scaled to the screenshot (iOS points to pixels), and an element outside the visible screenshot is named
  instead of drawn; a failed page-text check has no element, so it has no box.
- **Visual regression.** A step can expect `visual: { name, threshold?, mask? }`: its screenshot is compared with the
  approved baseline of that browser, viewport and locale (pixelmatch, anti-aliasing ignored, masked regions painted
  over). Above the threshold → FAILED with baseline, screenshot and diff; no baseline → NEEDS_REVIEW with the
  screenshot proposed; `qj baseline accept` is the only way a baseline changes.
- **Locales.** `locales: [{ name: pl-PL, timezone: Europe/Warsaw }]` in the project; a plan case lists the locales
  it runs in and gives per-locale expected values (`by_locale`) for formats of numbers, dates and currencies. Each
  locale run has its own results and evidence; the report shows the status per locale.
- **Regression ideas from the map.** Before planning, code takes the application map of every past run and lists the
  screens and endpoints next to the change that were never tested or failed last time; the planner may propose
  regression cases for them (`{kind: map, id: page:/cart/checkout}`, checked by code). Known screens come from
  `.qa/routes.yaml`, endpoints from the OpenAPI document.
- **API, web and mobile at the same time.** Lanes with their own number of cases at once, several browsers of the
  matrix next to each other, several different phones or tablets (`mobile.android.emulators`, iOS farm `devices`)
  that split the cases or each run all of them (`mobile.distribute: matrix`, status per device), pools of test
  accounts so running cases never share one, and `--sequential` for one case after another.
- **One command for the tools.** `qj setup` installs the browsers, Docker, Java, the Android SDK with emulator and
  AVD, Appium with its drivers and Xcode the project needs, at tested versions and checksum-verified, without touching
  your own compatible tools or your shell; mirrors, proxy and company CA for closed networks, offline bundles, and
  `qj doctor --fix`. [Install the tools](#install-the-tools-qj-setup)
- **Versions of everything.** `qj doctor` lists the versions of QAJitsu, the system, Node.js, git, Docker and
  Compose, Playwright and each browser, Java, the Android SDK, emulator, Appium and its drivers (a missing tool the
  project needs comes with its install command), and of the application under test: each repository's mirror,
  default branch and latest run, with `--online` the remote and the version deployed on each environment. Every run
  records the tool and model versions it used; the report, the ticket comment, `qj runs` and `qj evidence` show
  them, and `qj regression` and `--fix-check` list what changed.
- **Live progress.** `qj run` prints cases, steps and attempt outcomes as they happen, and `qj watch` serves a local
  page with the step running now and the latest screenshot of each web or mobile case; outcomes stay preliminary
  until the statuses are computed after the run.
- **Watch a case live.** `qj run SHOP-482 --cases TC-02 --headed --step` runs one web or mobile case in a visible
  browser or emulator, pausing before every step (`--slow-mo` slows actions down); unchosen cases are NOT_RUN, a
  stopped case is BLOCKED, never PASSED.
- **Existing manual test cases.** `test_cases:` imports the cases linked to the ticket from Xray Cloud, Zephyr Scale,
  TestRail or a CSV/Excel file during `qj fetch`. The planner sees them as untrusted data and cites the ones it builds
  on (`{kind: imported, id: testrail:C1234}`, checked by code, shown in the matrix); a source that is down is
  reported and planning continues without it.
- **E-mail, SMS and webhooks.** With `messages: { base_url: https://webhook.site }` (hosted or self-hosted, on the
  allowlist, API key as `secret://`), every case gets its own inbox address and URL; a step waits for the message
  the plan expects (recipient, subject, body text), the message is masked and kept as evidence, its links are
  available to the next steps, and inboxes are deleted when the run ends. A message that does not arrive fails the
  step, never passes it.
- **Manual steps.** A plan step can be `manual: true` with instructions (2FA or SMS code, physical device,
  printout). The run pauses and asks you in the terminal, or waits for `qj answer` in CI; the answer is recorded
  with your name and evidence, a failed answer is FAILED, no answer is BLOCKED. Reports name who performed each
  manual step; agents can never answer one. [ADR-0008](docs/adr/0008-manual-step-outcomes.md)
- **Bug reports from failures.** `qj bug` searches for similar open bugs first, then creates a bug written by code
  from the run (steps from the plan and the runner record, expected vs actual, tested version, environment,
  evidence by hash) and links it to the ticket, or links the failure to an existing bug; always after confirmation.
- **Regression runs.** `qj regression` runs the packs `qj promote` put in the tests repository again on a new
  version, without agents or models; specs and expected values are checked against the pack's hashes (a change makes
  the case BLOCKED), and the suite report names every case that passed when promoted and fails now.
- **Release readiness.** `qj release 2.4.0` (or `--sprint "Sprint 12"`) lists every ticket of the release with its
  latest executed run: status counts, open FAILED and NEEDS_REVIEW cases, tickets never tested and runs whose gates
  fail. Numbers are computed from the results; a ticket without a run is never ready. Written to
  `exports/releases/`, optionally commented on a ticket after a preview.
- **Your Jira workflow.** Map your status names to roles and QAJitsu moves the ticket by the computed result after
  publishing, sends a ticket that is not ready to "needs info", keeps one run per ticket and a daily limit, and takes
  plan approval from ticket comments (`/qj approve v2`, `/qj revise`, `/qj reject`) by members of a Jira group only,
  with reminders; silence never approves. [docs/guides/jira-workflow.md](docs/guides/jira-workflow.md)
- **Cost and time per ticket.** `qj status` and `qj metrics` show the cost per verified ticket by role and by week,
  where the time of a run goes (models, environment, tests), stages over their budget, plan quality and an agent
  scorecard; `qj feedback` records what a FAILED case really was and escaped defects. Prompt caching cuts the cost of
  repairs and later calls; a call over the input limit is stopped before anything is sent.
- **Reproduce a certified run.** `qj reproduce <run or certificate>` runs the frozen plan and the certified tests again
  without agents and says per case whether the result is the same.
- **Regression suite from tickets.** `qj promote` proposes the PASSED cases of a run as a PR/MR to your tests
  repository: the exact specs that passed (hash checked against the runner record and the journal) and the approved
  plan's expectations; nothing is pushed without your confirmation.
- **Notifications.** Slack, Microsoft Teams, e-mail (SMTP) or any webhook hear when a plan waits for approval, a manual step or a
  publish preview waits for a person, the plan has questions for the ticket's author, and when a run ends, with counts
  computed from the results and a link into the console. Messages are written by code and masked, wait in an outbox
  and are retried; a channel that is down never changes or delays a run. `notifications:` in `qa.project.yaml`.

---

## 11. Why you can trust the results

1. The verdict comes from code reading the runner output; no prompt or model answer can set a status.
2. Agents never write results or evidence; the guard blocks it.
3. The approved plan is frozen by SHA-256; nothing outside it runs.
   A model may approve it only when the project configures that, never a plan code flagged, and every report then
   says no person approved it; each approval is recorded with hashes and audited.
4. Expected values come from the plan; specs cannot hard-code them, and every planned expectation must be verified.
5. The auditor and the canary can only downgrade.
6. Numbers in reports are computed; LLM-written text is checked against them.
7. Every evidence file is in a manifest with its SHA-256.
8. Secrets never leave the secret provider unmasked.
9. Production is unreachable unless explicitly allowed.

All twelve rules: [.claude/rules/architecture-invariants.md](.claude/rules/architecture-invariants.md). The
adversarial suite (`pnpm test:adversarial`) simulates lying agents, tampered files and weak models. Nightly mutation
testing (`pnpm mutation`, StrykerJS) checks that the tests of guard, verifier and steps would notice a wrong line.

---

## 12. Try it on the demo shop

`examples/demo-shop` is a fictional shop (API, web UI, Android app) with eight seeded bugs that can be switched on
(`examples/demo-shop/BUGS.md`). With a bug on, the case that targets it must end FAILED.

The quickest look, one command, offline (recorded agent answers, no API key, no Docker; needs port 3000):

```sh
pnpm demo                                  # fetch, plan, approve, run on the clean app (PASSED) and with BUG-01 (FAILED)
pnpm demo -- --model ollama/qwen3:32b      # the same with a live model; --keep keeps the runs and their reports
```

Step by step with a live model:

```sh
pnpm build
node examples/demo-shop/scripts/setup-demo-repo.mjs      # local git repo with the DEMO-1 change
cd examples/demo-shop
export DEMO_USER_PASSWORD=any-value
alias qj="node ../../packages/cli/dist/bin.js"
qj doctor
qj fetch DEMO-1 && qj plan DEMO-1                        # uses the local Ollama model from .qa/qa.project.yaml
qj run DEMO-1 --build                                    # all PASSED
qj fetch DEMO-1 && qj plan DEMO-1
qj run DEMO-1 --build --set api.BUG_CART_TOTAL_ROUNDING=1   # TC-01 FAILED
qj evidence DEMO-1 --failed
```

---

## 13. Tuning and extending

**Tuning**

- Models: `models.roles` per role (`analyst`, `planner`, `author`, `healer`, `auditor`, `summary`, `default`). A strong
  model for `planner` and `author`, a cheap or local one for `summary` and `auditor` is a good start. Measure with
  `qj bench`. Declare capabilities (`tools`, `structured_output`, `vision`, `context_window`) and `cost_per_mtok`;
  for Ollama thinking models (Qwen3, DeepSeek-R1) set `think: true` or `false` explicitly. Local providers wait up to
  `timeout_s` (default 1800) per request.
- Cost and time: `models.token_budget`, `environments.retries`, `execution.workers` (`environments.workers` is the default), `execution.web_combinations`, `web.action_timeout_ms`.
- Strictness: `verification.auditor` (`optional`, `required`, `off`), `verification.canary: true`, `verification.triage` (`on`, `off`) for hints on FAILED and BLOCKED cases.
- Better plans: domain notes in `.qa/knowledge/`, clear acceptance criteria in tickets, test ids in the UI
  (`web.test_id_attribute` if they are not `data-testid`; accessibility ids or resource ids in mobile apps). Without
  test ids QAJitsu uses roles, labels and texts.

**Extending**

- New requirement first: `docs/requirements/` (`/requirement` in Claude Code), then plan and test-first code.
- New integration (ticket system, code host, secret store, environment, runner, publisher): an adapter in
  `packages/adapters/<kind>-<name>` implementing the interface from `@qajitsu/core` (`/new-adapter` in Claude Code),
  listed in the [plugin inventory](docs/architecture/plugins.md); `pnpm req:check` fails while it is missing there.
- New agent role or prompt: `packages/agents` (roles, prompts, structured output schemas).
- New check that decides a status: `packages/verifier`, always with adversarial tests.
- Architecture decisions: `docs/adr/`.

More: [docs/guides/getting-started.md](docs/guides/getting-started.md), [docs/architecture/overview.md](docs/architecture/overview.md).

---

## 14. For contributors

```sh
pnpm install
pnpm verify          # fast: typecheck, lint, format, unit tests, hook tests, requirements and plugin inventory check
pnpm verify:full     # everything CI checks: also the integration tests (CLI end to end, real browser) and coverage
pnpm mutation        # StrykerJS on guard, verifier, steps (or name one); minutes, so nightly in CI, not per PR
pnpm test:e2e        # demo-shop self-test (Docker and Android suites skip themselves when unavailable)
pnpm run docs        # API reference and guides into docs-site/ (`pnpm docs` would open npm's page instead)
```

```text
packages/core        schemas, config, workspace, events, interfaces, telemetry
packages/guard       tool guard: write bans, URL allowlist, journal
packages/steps       step() / verify() runtime, masking, evidence recording
packages/verifier    statuses, gates, spec checks, auditor/canary application
packages/report      matrix, report.html, JUnit, ticket comment, graphs, application map
packages/models      model providers and capability profiles
packages/agents      agent loop and roles (analyst, planner, author, healer, auditor)
packages/cli         the qajitsu / qj command
packages/adapters/*  ticket system, GitHub, GitLab, local git, secrets, environments, runners (API, web, mobile), evidence, publishing
ci/                  GitHub Action, GitLab template, Docker image, Jenkinsfile, shared step script
ops/grafana          observability stack and dashboard
plugin/              Claude Code plugin
examples/demo-shop   fictional app with seeded bugs
docs/                requirements, roadmap, architecture, ADRs, guides
```

Commits follow Conventional Commits with `Refs: REQ-...`; every change traces to a requirement.
