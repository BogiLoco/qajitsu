# Command reference

Every `qajitsu` (alias `qj`) command with its options and exit codes. The guides in this folder explain the flow
([fetch](fetch.md), [plan](plan.md), [run](run.md), [publish](publish.md), [build and runs](build-and-runs.md),
[web and observability](web-and-observability.md)); this page is the complete list. A contract test
(`tests/contract/cli-docs.test.ts`) fails when a command or option exists in the code but not here, or the other way round.

Exit codes follow one scheme (REQ-CI-04):

| Code | Meaning                                                                                                   |
| ---- | --------------------------------------------------------------------------------------------------------- |
| `0`  | success; for commands that report test results: every case PASSED                                         |
| `1`  | at least one case FAILED (or, for `audit verify`, a broken journal; for `audit trail` and `export`, gaps) |
| `2`  | nothing failed, but not everything passed or the command stopped at a human decision                      |
| `3`  | configuration or framework error: nothing was decided, fix the setup and run the command again            |

`--help` on any command prints its options; `--version` prints the version.

Every command except `init`, `use` and `projects` runs in a project (ADR-0006), resolved in this order: `--project
<slug>` (before the command, e.g. `qj --project bank fetch BANK-12`), `QAJITSU_PROJECT`, the Jira key prefix of the
ticket, the active project. The first output line names it (`Project: bank (ticket prefix BANK)`); without a project
the command stops with exit code 3.

## Setup

### `qajitsu init <slug>`

Registers a project (REQ-PRJ-02, ADR-0006): creates its home `~/.qajitsu/projects/<slug>/` (runs, git cache,
knowledge, exports, logs), links the repository's `.qa/` folder or creates one from what the repository contains
(git host, compose services, OpenAPI, test types), validates it and reports every problem, and makes it the active
project. Running it again changes nothing without `--force`; runs and knowledge are never deleted.

- `--qa-dir <path>`: the project's `.qa/` folder (default `./.qa`)
- `--jira-prefix <KEY>`: Jira key prefix that selects this project, e.g. `BANK` (repeatable; default the configured
  `jira.project_key`)
- `--yes`: do not ask; use detected values and flags
- `--force`: relink an existing project
- `--no-use`: do not make it the active project
- `--jira-url <url>`, `--project-key <key>`, `--env-url <url>`: answers when `.qa/` is created; the project key
  defaults to the first `--jira-prefix`, and the created configuration's `project` is the slug

A compose service without a published or exposed port is named with what to add: `--build` needs its `services` and
`build` entries written by hand. A project whose `test_types` include `mobile` without a `mobile` section is not ready
(`doctor` reports it too): nothing could start a device and every mobile case would be BLOCKED. Docker with its daemon
stopped is reported as such, not as missing.

When `.qa/` is created, `init` looks for provider keys by their names in the environment and in `.env.local`
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`); values
are never read into the output (REQ-LLM-09). With an Anthropic, OpenAI or Google key it proposes a model for every role
and a cheaper one with vision as the auditor (`anthropic/claude-sonnet-5-5` and `claude-haiku-5-5`,
`openai/gpt-6.1-sol` and `gpt-6-luna`, `google/gemini-4-argon` and `gemini-3.8-flash`), asks for a spending limit per run (default $5,
`budget.max_cost_usd`) and writes both after a yes (`--yes` accepts). Other keys are named with what to set by hand.

Exit codes: `0` registered and ready, `2` registered but not ready (the problems are listed), `3` errors.

### `qajitsu use <slug>`

Makes a project the active one and shows its open work (REQ-PRJ-03).

Exit codes: `0` switched, `3` unknown project.

### `qajitsu projects list` (also `qajitsu projects`)

Every registered project with readiness, ticket prefixes, open work and its `.qa/` folder; `*` marks the active one.

- `--archived`: include archived projects (marked `archived`)

Exit codes: `0` listed, `3` errors.

### `qajitsu projects remove <slug>`

Deletes a project's home (runs, caches, knowledge base, exports, logs) after listing what goes and its size
(REQ-PRJ-07/AC3+AC4). Containers, worktrees and locks of every run are cleaned first; run journals are archived to
`<QAJITSU_HOME>/audit/<slug>/`; the project's `.qa/` folder in its repository is never touched. Without `--yes` it
asks to type the slug; non-interactively it refuses.

- `--dry-run`: only list what would be deleted and its size
- `--yes`: do not ask for confirmation
- `--delete-audit`: also delete the archived run journals

Exit codes: `0` removed or listed, `3` refused or errors.

### `qajitsu projects export <slug>`

Writes the project profile to one YAML file: slug and Jira prefixes, the text files of its `.qa/` folder and its
knowledge sources (REQ-PRJ-09/AC1). Never the knowledge index, runs, `.env` files, keys or certificates; refused when
any `.qa/` file holds a secret value of the project or something that looks like a credential.

- `--out <file>`: where to write it (default: `<project-home>/exports/<slug>.profile.yaml`)

Exit codes: `0` written, `3` refused or errors.

### `qajitsu projects import <file>`

Recreates a project from a profile on another machine (REQ-PRJ-09/AC2): an existing `.qa/` at the target is linked,
otherwise the profile's `.qa/` files are written there; knowledge sources are registered and rebuilt with
`qajitsu knowledge sync`. Secrets go into `.env.local` or the secret manager afterwards.

- `--qa-dir <path>`: where the project's `.qa/` folder is or goes (default: the exported path)
- `--slug <slug>`: register under another name
- `--map-path <old=new>`: rewrite a path prefix of `.qa/` and knowledge sources (repeatable)
- `--force`: replace an existing project with that name (runs and knowledge stay)

Exit codes: `0` imported, `2` imported but some knowledge sources are missing, `3` errors.

### `qajitsu projects archive <slug>`

Hides a project from `projects list`, `status --all` and ticket prefix mapping (REQ-PRJ-07/AC5). Nothing is deleted;
an archived active project stops being active.

Exit codes: `0` archived, `3` unknown project.

### `qajitsu projects unarchive <slug>`

Shows an archived project again in lists and ticket prefix mapping.

Exit codes: `0` restored, `3` unknown project.

### `qajitsu projects current`

Prints the active project.

Exit codes: `0` printed, `3` no active project.

### `qajitsu doctor`

Checks Node.js, the project configuration, secrets, Docker and mobile tooling.

It ends with two sections (REQ-GEN-03/AC4+AC5). **Versions**: QAJitsu, the operating system, Node.js, git, Docker
and Compose, Playwright and each browser, Java, the Android SDK, emulator, Appium and its drivers; ✔ found, ✘ missing
and needed by this project (an error, with the install command), · missing and not needed. **Application under
test**: for each repository whether its git mirror exists, when it was last updated, the commit of its default branch
and of the latest run (an unreadable mirror is an error with the fix); with `--online` also the commit on the remote
and, for each environment profile with a `version_path`, the deployed version compared with the latest run; and where
the mobile app binary comes from.

A **plugins** check names every plugin the project's settings need and lack (REQ-GEN-11/AC2), each with the setting
and the command that installs it: `knowledge-lancedb missing (knowledge.store: lancedb): qj plugin add knowledge-lancedb`.
A command that needs a missing plugin stops with the same message and exit code `3`, never with a module error.

A third section, **Toolchain (qj setup)**, shows what `qj setup` would do for every tool the project needs (REQ-GEN-06/AC2):
use yours, use QAJitsu's, install (with version, size and source), start Docker, or what you have to do. A tool of
yours that is not compatible is information (`!`), with the compatible range and the fix; it is never changed.

- `--models`: probe the configured model of every role and the model of the approval flow, which must be another
  model than the planner's (makes real model calls);
  only Node.js, the project config and the models are checked then, so a missing Android SDK does not fail it; it
  cannot be combined with `--online` or `--fix`
- `--online`: check access to Jira, every code host and every toolchain source (npm registry, Playwright host, Java and
  Android mirrors, Homebrew; makes real requests)
- `--fix`: run `qj setup --only <the tools found missing>` (REQ-GEN-06/AC9) and install the plugins found missing
  (REQ-GEN-11/AC3)
- `--recommend`: look at the application's repository and recommend what to install for its tests (REQ-GEN-13).
  Code finds web front-ends, mobile projects (Gradle, Xcode, React Native, Flutter), API descriptions (OpenAPI,
  GraphQL SDL, `.proto`, WSDL, AsyncAPI), compose files and existing test suites (Playwright, Cypress, Appium, Maestro),
  each with its files; in a git repository only its own files (`git ls-files`, not ignored ones) are looked at,
  dependency and build folders and links are skipped, and only file names and the first bytes of candidate files (small
  source files whole, for HTML a server answers with) are read. The analyst model turns the findings into a recommendation that code checks: only tools of QAJitsu's
  toolchain and the settings `test_types`, `openapi`, `graphql`, `wsdl`, each resting on a finding of the right kind,
  or it is dropped and said. It shows each tool with its download size, disk space and the files it rests on, what is
  not installed and why, and `qj setup --only ...`; it installs after your yes. It runs on its own, not with
  `--models`, `--online` or `--fix`.
- `--offline`: with `--recommend`, no model: the findings alone decide (marked as such)

  Only a registered project's configuration chooses the model and the download mirrors; in a folder that is not a
  registered project (a repository you just cloned), the recommendation comes from the files alone and setup uses the
  default sources. File names and the model's text are printed without escape sequences or extra lines. With `--yes`
  in CI the repository decides which tools are installed and which licences are accepted (an `AndroidManifest.xml`
  brings the Android SDK): use `qj setup --only ...` in CI when the set must not follow the repository.

- `--yes`: with `--fix` or `--recommend`, no questions; licences are accepted on your behalf and listed

A missing tool is reported once: when a check already reports it (the Android SDK for its emulator, Appium for its
drivers, Docker for Compose), the versions table says `see android above` instead of repeating it. A `.env.local`
other users of the machine can read is a warning (`!`) with `chmod 600 <file>` as the fix; its content is never
printed (REQ-GEN-08).

Exit codes: `0` every check passed (warnings allowed), `3` at least one check failed (after `--fix`: `0` when setup succeeded and every
other check passed).

### `qajitsu setup`

Installs what the project needs, at the versions QAJitsu is tested with (REQ-GEN-06): the browsers of the web matrix
(Playwright's engines, and Google Chrome or Microsoft Edge through Playwright's installer when the matrix names
`chrome`, `chrome-beta`, `msedge` or `msedge-beta`; that installer may ask for an administrator password, and Linux on
arm64 has no build of them),
Docker with Compose for compose services, Java (Eclipse Temurin 17.0.20.1+1) and the Android SDK packages (platform
tools; platform and build tools for `app.source: build`; emulator, system image and AVD for a configured emulator),
Appium 3.8.0 with UiAutomator2 8.7.0 / XCUITest 12.16.0 when QAJitsu starts Appium, and Xcode for local iOS.

A tool already on the machine at a compatible version is used as it is; an incompatible one is never changed, a
compatible copy is installed next to it. Managed tools go to `~/.qajitsu/toolchain/<tool>/<version>/` with a record
(`installed.json`: source, checksum, licence, smoke test); the project's choice is written to
`~/.qajitsu/projects/<slug>/toolchain.json` and passed to every process QAJitsu starts (`JAVA_HOME`, `ANDROID_HOME`,
`ANDROID_SDK_ROOT`, `ANDROID_AVD_HOME`, `APPIUM_HOME`, `PATH`). Shell profiles are never edited. Docker (Colima, the
Docker CLI and the Compose plugin from Homebrew on macOS; `docker.io` and `docker-compose-v2` through apt on Linux) and
Xcode (`xcodes`, needs your Apple ID) are system-wide: installed once, never removed by QAJitsu.

Before anything is downloaded: processor (arm64-v8a or x86_64 system images; an image for the other one is refused;
Linux on ARM64 has no Android emulator build),
hardware virtualisation (HVF on macOS, `/dev/kvm` on Linux), memory (4 GiB minimum for the emulator), free disk, curl,
tar and unzip. A failed check stops setup with the reason; `--skip` the tool to set up the rest. Downloads resume from
a partial file, are verified against the publisher's checksum (Adoptium SHA-256, Google SHA-1) before use and are moved
into place only when complete. A lock (`~/.qajitsu/toolchain/.setup.lock`) keeps two setups apart.

In a project, setup also installs the plugins the project's settings need and lack, the way `qj plugin add` does
(REQ-GEN-11/AC3); `--check` names them (`plugin knowledge-lancedb: would install (knowledge.store: lancedb)`). A plugin
that fails to install makes the exit code `1`.

After installing, every tool is smoke-tested; nothing that failed is reported ready.

- `--check`: print the plan (what, which version, from where, how big) and the prechecks; change nothing
- `--json`: the plan or the result as JSON (the project line goes to stderr)
- `--only <tools>`, `--skip <tools>`: comma-separated, repeatable; tools are `browsers`, `docker`, `java`, `android`,
  `appium`, `uiautomator2`, `xcuitest`, `xcode`. Without a project nothing is needed: name the tools with `--only`.
- `--yes`: no questions; the Android SDK licences (and with Xcode, its licence) are accepted on your behalf and listed.
  Without `--yes` the licences and every download over 100 MB are confirmed first; without a terminal setup stops.
- `--reinstall <tool>`: install again what QAJitsu installed (repeatable)
- `--uninstall <tool>`: remove what QAJitsu installed of that tool, by its record; never Docker or Xcode, never a
  path outside `~/.qajitsu/toolchain/`
- `--all`: with `--uninstall`, everything QAJitsu installed and its download cache
- `--version <tool>=<version>`: install another version next to the current one: `java=21` (latest Temurin 21 with its
  published checksum), `appium=3.7.0`, `uiautomator2=8.6.0`, `xcuitest=…`, `xcode=16.4`. Browser versions are those of
  QAJitsu's Playwright.
- `--download <dir>`: install every managed tool the project needs into `<dir>` (also when this machine has them) and
  write `bundle.json` with a digest of every folder; the plugins the project needs go into `<dir>/plugins/`, installed
  with their dependencies and checked against their published checksums (REQ-GEN-11/AC6)
- `--from <dir>`: install from such a bundle without network: same system and processor only, every folder checked
  against its digest, AVDs created on this machine, smoke-tested; its plugins are copied into `~/.qajitsu/plugins/`
  after their manifests and core API range are checked again
- `--smoke`: also boot the emulator once
- `--ignore-check <check>`: do not stop on this precheck (`virtualisation`, `memory`, `disk`, `system image`;
  repeatable). It is still printed, marked as ignored. Meant for building an image on a machine without KVM for hosts
  that have it: with `virtualisation` ignored the smoke test does not check the emulator's acceleration.
- `--plan-hash <sha256>`: install only if the plan is still the one `--check` printed as `Plan hash:` (the web
  console's Install uses it); a changed plan installs nothing and exits `2`

`.qa/toolchain.yaml` (per project) and `~/.qajitsu/toolchain.yaml` (per machine; the project wins key by key):
`versions` (`java`, `android.platform`, `android.build_tools`, `appium`, `uiautomator2`, `xcuitest`, `xcode`),
`sources` (`npm_registry`, `npm_token: secret://…`, `playwright_host`, `java_mirror`, `android_mirror`,
`homebrew_bottle_domain`, `homebrew_api_domain`), `network` (`proxy`, `no_proxy`, `ca_certs`: added to the public roots
for curl and npm, to `NODE_EXTRA_CA_CERTS`, and to the trust store of QAJitsu's Java).

Exit codes: `0` everything wanted is ready, `1` a tool failed or needs a manual step (the line names the next step),
`2` setup stopped before changing anything (a precheck, a declined licence, a wrong flag).

### `qajitsu stack init`

Writes `compose.yaml` next to `.qa/`: QAJitsu from its signed release image, Ollama and, for a knowledge base on Chroma
without a server of its own, Chroma (REQ-GEN-10). Every image and model is pinned by digest. A one-shot `models` step
pulls the models at the first start and checks their digests. `models.roles` is set to the models it pulls, under a
`stack` provider, with what each model can do, read from the Ollama registry. A role a model cannot serve (tools,
vision, context, an auditor with the author's model) is refused before anything is written; a model that needs more
memory than the engine has is warned about. No value of `.env.local` is written or sent anywhere; the file is created
empty (0600) when missing. Guide: [docs/guides/stack.md](../guides/stack.md).

- `--engine <engine>`: `docker` or `podman` (default: the one this machine has)
- `--preset <preset>`: `small`, `local` or `hybrid` (default: `local`)
- `--model <role=name>`: the Ollama model of a role, optionally `name@sha256:...` (repeatable)
- `--gpu <gpu>`: `none`, `nvidia` or `amd` (default: `none`)
- `--ollama-port <port>`, `--chroma-port <port>`: ports on 127.0.0.1 (default `11434`, `8000`)
- `--volume <name=path>`: `ollama`, `chroma` or `home` as a volume name or a host path (repeatable)
- `--image <ref@sha256:...>`: the QAJitsu image by digest (default: this version's release image, from GHCR)
- `--yes`: do not ask; `--force`: replace an existing `compose.yaml`

Exit codes: `0` written, `3` configuration errors, an unpublished image, a role the models cannot serve, or a refused
write.

### `qajitsu stack pull <models...>`

The stack's `models` step: pulls every `name:tag@sha256:...` into Ollama and checks that Ollama then holds it at that
digest. A model already there at its digest is not pulled again. Needs no project.

- `--ollama <url>`: the Ollama server, e.g. `http://ollama:11434` (required)

Exit codes: `0` every model is there at its digest, `3` a pull failed or a model has another digest (both named).

## The flow

### `qajitsu plugin list`

Lists every official plugin (REQ-GEN-11): its version and where it is. A plugin is either part of this installation, or
installed into `~/.qajitsu/plugins/` from the registry or a tarball, or not installed. It also shows which settings of the
current project need it: ✔ available, ✘ needed and missing, · not needed. The plugins and their pinned versions are
those of this QAJitsu release (`plugins.json` of the CLI).

Exit codes: `0` listed, `3` the catalogue or the plugins folder cannot be read.

### `qajitsu plugin add <plugins...>`

Installs official plugins by id (`knowledge-lancedb`, `testcases`...) into `~/.qajitsu/plugins/<id>/<version>/` (REQ-GEN-11/AC3):

1. The pinned version is downloaded from the npm registry of the toolchain (`sources.npm_registry` in `toolchain.yaml`,
   else the public registry, with the proxy and CA of `qj setup`). The tarball must come from the registry's own host.
2. The tarball is checked against its published sha512 checksum.
3. npm installs the plugin's dependencies with `--ignore-scripts`, so no install script runs.
4. The plugin's manifest (`qajitsu.plugin` in its `package.json`) and the core API range it works with are checked.
5. Only then does it replace an installed version.

QAJitsu's own packages (`@qajitsu/core`, `steps`, `guard`, `verifier`...) are removed from the plugin's folder, so a
plugin always runs against this installation's copies. Every install is recorded in `~/.qajitsu/plugins/installed.json`
and `history.jsonl`. A plugin that is still part of this installation needs nothing.

- `--file <tarball>`: install one plugin from a tarball (a build of this repository, an offline copy), recorded with
  its own checksum

Exit codes: `0` installed, `3` unknown plugin, checksum mismatch, a tarball from another host, an npm failure, an
invalid manifest or an incompatible core API range (nothing is changed then).

### `qajitsu plugin remove <plugin>`

Removes an installed plugin (REQ-GEN-11/AC10). The removal is refused while the settings of any registered project
still use the plugin, and the message names each project and setting (`shop: knowledge.store: lancedb`). Otherwise the
plugin's files are deleted and the removal is recorded in `history.jsonl`.

A plugin that comes with this installation cannot be removed.

Exit codes: `0` removed, `3` still in use, part of this installation, not installed, or an unknown plugin.

### `qajitsu test <ticket>`

The whole flow in one command: `fetch`, `plan` with the interactive review, `run`, and `publish` after the preview.
It stops at the human decisions: an unapproved plan stops before anything runs, a declined preview publishes nothing.

- `--pr <url>`, `--mr <url>`, `--ref <[repo=]ref>`: as for `fetch`
- `--env <profile|url>`, `--build`, `--keep`, `--set <service.VAR=value>`: as for `run`
- `--dry-run`: stop after the run; do not publish

Exit codes: the code of `run` (`0`, `1`, `2`); `2` when the plan was not approved; `3` when a stage failed.

### `qajitsu fetch <ticket>`

Fetches the ticket, its PRs/MRs, diffs and the repositories at the change's commit into a new run folder.
With `test_cases:` in the project configuration it also imports the manual test cases linked to the ticket (Xray
Cloud, Zephyr Scale, TestRail, CSV/Excel) into `imported/cases.json` (REQ-CTX-08); a source that fails is reported as a
warning and in the journal, and fetching continues without it.

- `--pr <url>`: use this GitHub pull request (repeatable)
- `--mr <url>`: use this GitLab merge request (repeatable)
- `--ref <[repo=]ref>`: use this branch, tag or SHA, or `@working-tree` for the uncommitted code of a local repository (repeatable)

Exit codes: `0` fetched, `3` configuration, access or ticket errors.

With `code: { access: metadata }` in the project config only the description of each change is kept (title,
description, changed file names in `repos/<repo>.meta.json`); no repository is checked out and no diff or review
comment is stored. With `access: none` nothing is read from the code hosts. The tests repository (`role: tests`) is
fetched in every mode. Commands that need the code (`--build`, `--fix-check`) say so (REQ-CTX-10).

### `qajitsu plan <ticket>`

Analyses the fetched change and writes a plan version; in a terminal, the review loop accepts, revises or edits it.
When the project has earlier runs, the application map around the change (`map/around.json`: touched, never tested
and last failed screens, endpoints and transitions) is given to the planner, which may add regression cases citing it
(REQ-OBS-08); a map that cannot be built is a warning and planning continues.

The planner and the author also get the element ids (`data-testid`, `testID`, Android content descriptions, …) and
page paths that code finds in the run's worktree (REQ-PLAN-09/AC7). Before a plan version is shown, code checks every
expectation (REQ-PLAN-09): placeholders instead of values (`expected_total`, `<total>`, TBD), fields that are not in
the OpenAPI response of the step's call or have another type, steps with a description only, and `testid:` selectors
the code does not define. A draft with findings goes back to the planner once; what is still flagged is listed under
"Cannot be checked as written" and approving it needs a separate `yes`.

When the run has no code of the application (only a test environment), code opens the environment's start page in a
headless browser as the first account alias of the profile, follows links on the same origin (up to 12 pages) and
gives the planner what each page shows, with the selectors that find each element (REQ-EXEC-22/AC7). The pages are
saved in `ui/snapshot.json` of the run, masked; an expectation naming an element no recorded page shows is flagged
like an unknown selector (AC8). An environment that cannot be reached is reported and planning goes on without it.

- `--run <id>`: run id (default: latest run of the ticket)
- `--revise <instruction>`: write a new plan version following this instruction
- `--depth <depth>`: `smoke` (high-risk cases), `standard` (high and medium) or `full` (every case, the default).
  The planner rates every case's risk as its priority; code keeps the cases of the depth and records in the plan
  why each one is in or out (REQ-PLAN-08). The depth is remembered for revisions of the run.
- `--env <profile|url>`: environment whose pages are recorded for the planner (default: `environments.default`)
- `--snapshot`: record the environment's pages also when the code is available, or record them again
- `--build`: start the environment from the run's worktree (and the mobile devices, building the app when configured)
  only to record the pages and the app's first screen for the planner, then stop them (REQ-EXEC-22/AC9). Use it
  when the application is built per run, so the plan expects the texts the application really shows.
- `--override-readiness <reason>`: plan although the readiness gate did not find the ticket READY (REQ-PLAN-13/AC3);
  the reason is recorded in `run.json` and the journal
- `--draft <file>`: take this plan draft (JSON, written by an external agent) instead of calling models
  (REQ-GEN-07/AC2; see "Drafts from an external agent" below)
- `--analysis <file>`: with `--draft`, the analysis draft (JSON), needed when the run has no analysis yet
- `--draft-by <name>`: with `--draft`, who wrote the drafts, as journaled

Before the first plan of a run, the readiness gate (REQ-PLAN-13) checks the ticket: acceptance criteria, a found
change (unless `code.access: none`), and how sure the analyst is. It prints `READY`, `NEEDS_CLARIFICATION` or
`NOT_TESTABLE` with a risk level computed from the changed paths (migrations, authentication, payments,
infrastructure, size, the ticket's labels; extra rules in `readiness.risk_rules`), the gaps and concrete questions,
writes `readiness.json` and posts the result to the ticket (`readiness.comment`: `always`, `not_ready` or `never`).
A ticket that is not READY gets no plan unless `--override-readiness` is given.

Exit codes: `0` plan written (and approved, if accepted in the review), `2` token budget exceeded or the ticket is not
ready, `3` errors.

**Drafts from an external agent** (REQ-GEN-07/AC2): `qajitsu plan <ticket> --draft <plan.json> [--analysis
<analysis.json>] [--draft-by <name>]` calls no model. The analysis draft (needed when the run has none yet) gets the
analyst's checks, the plan draft every check of planning: the schema, verbatim sources against the ticket and the
change, test data, GraphQL and SOAP operations, claimed existing coverage, and the plan-quality flags that would make
a person confirm placeholders. A draft with problems is refused with each of them and exit code 2, and nothing is
written; a clean one becomes the next plan version, waiting for a person's review as any other version. Each draft is
journaled with its SHA-256 and who wrote it (`plan.draft_accepted`, `plan.draft_refused`, `analysis.draft_accepted`).
A draft never approves anything: a draft with an approval, a version or a ticket in it is refused. Both drafts are
checked, and scanned for secrets, before anything is written; an analysis the run already has is never replaced, and
`--analysis` goes only with `--draft`. A version written from a draft is approved only by its number
(`qajitsu approve <ticket> --version <n>`), so it never lands under the approval of the version a person reviewed.

### `qajitsu approve <ticket>`

Approves and freezes a plan version without the interactive loop (SHA-256 in `run.json`), e.g. in CI.

- `--run <id>`: run id (default: latest run of the ticket)
- `--version <n>`: plan version (default: latest)
- `--confirm-open-questions`: approve although the plan has open questions
- `--confirm-placeholders`: approve although code flags expectations it cannot check (REQ-PLAN-09/AC4); the flags
  and who confirmed them are recorded in `run.json`
- `--approver <name>`: who approves (CI: the reviewer or the `/qa approve` author)
- `--reuse-from <run>`: reuse the plan approved in this earlier run if the ticket did not change
- `--person`: a person approves now, in place of the model steps of the approval flow (REQ-PLAN-10)
- `--confirm-uncovered`: approve although no case covers some acceptance criteria or changed endpoints (REQ-PLAN-14);
  the items and who confirmed them are recorded in `run.json`

With `approval.flow` in the project config, model steps check the plan first (see [plan.md](plan.md#approval-flow-with-model-approvers-req-plan-10-adr-0010)).

Exit codes: `0` approved, `2` a model step asked for a revision or a person must decide, `3` not approvable (ungrounded sources, open questions, expectations that cannot be checked,
changed ticket) or errors.

### `qajitsu run <ticket>`

Executes the approved plan: the author writes specs, static checks run, the sandbox executes them, code computes
statuses, gates, auditor and canary run, reports are written.

Before the author writes a spec, code records what the running application shows (REQ-EXEC-22): each web case's pages
opened as the case's account in a headless browser, and the first screen of the native app on the run's device
(started before the author and reused by the mobile lane). The author gets every element with the selectors that find
it, as untrusted data; a selector the author writes that matches nothing recorded and no element id of the code goes
back to it once with the closest recorded ones. A failed web or mobile attempt keeps `failure-elements.json` (what the
page or screen showed, masked), which the healer gets; mobile cases are healed too and a healed case is never PASSED.

- `--run <id>`: run id (default: latest run of the ticket)
- `--env <profile|url>`: environment profile from `.qa/envs` or a URL (default: the environment `qajitsu env up`
  started for this run while it answers, else `environments.default`)
- `--build`: build the application from the fetched worktrees
- `--keep`: keep the cases' test data after the run (REQ-EXEC-53) and, with `--build`, containers and worktrees
- `--env-not-confirmed <reason>`: run although `environments.readiness` finds the environment not ready for the
  ticket (REQ-ENV-13/AC5); the reason and who ran it are recorded, every result is marked "environment not confirmed"
  in the report and the comment, and the run never counts as verified for `qj release`
- `--set <service.VAR=value>`: with `--build`, override an overridable service variable (repeatable)
- `--cases <ids>`: run only these cases of the approved plan, e.g. `TC-02,TC-03`; an id not in the plan is refused, the
  other cases are NOT_RUN ("not selected") and get no spec written (REQ-EXEC-16)
- `--headed`: show the browser of web cases and the emulator window of mobile cases; needs a display
- `--slow-mo <ms>`: wait this long (0–10000 ms) before every browser action
- `--step`: in a terminal, pause before every step with its action and expected result: Enter runs it, `c` runs the
  rest without stopping, `q` stops the case (BLOCKED, also in its retries); paused time does not count toward the
  case's time limit
- `--sequential`: one case at a time in plan order, across the API, web and mobile lanes and every device
  (REQ-EXEC-19/AC2); also `execution.sequential: true`. Without it the lanes run at the same time: API cases
  (`execution.workers.api`), web cases (`execution.workers.web`, with `execution.web_combinations` browser combinations
  at once) and mobile cases on every device; each case holds its own pool accounts while it runs (REQ-ENV-09)
- `--no-author`: call no model (REQ-GEN-07/AC3): the specs handed over with `qajitsu spec --draft` run, a case
  without one is BLOCKED with the reason; no author, healer, auditor or failure hints run, and a project that expects
  an audit (`verification.auditor`) gets a run whose gate reports the missing audit, so it is never GO or published. Every
  spec must be the one handed over, byte for byte (its SHA-256), and carry no secret; a spec put into `specs/`
  otherwise, or changed after it was handed over, is BLOCKED. The verdict names each spec written outside QAJitsu
  (`--fix-check` does not go with `--no-author`)
- `--external-heal <s>`: with `--no-author`, a failed web or mobile case waits this many seconds (10 to 3600) for a
  heal handed over with `qajitsu heal`, which the run checks before it repeats the case
- `--review-specs`: a person reads every generated spec next to its planned steps before it runs (REQ-VER-24); also
  `spec_review: { always: true }` or `{ first_runs: N }` for the project's first runs. In a terminal each spec is
  accepted (`y`) or sent back with a reason; the author writes it again once, a second send-back makes the case
  BLOCKED. Without a terminal the run stops before anything ran (exit `2`) and names `qj review-spec`.
- `--fix-check`: with `--build`, verify a bug fix (REQ-VER-11): after this run, a sibling run builds the commit the
  change branched from and runs the same approved plan and specs; every case marked `reproduces` must be FAILED before
  the fix and PASSED with it. Both results appear side by side in the report and the Jira comment.

With `--fix-check` the exit code is the run's when the fix is verified, `1` when a reproduction case still fails
with the fix, `2` when the check is not conclusive (e.g. the test passes before the fix) and `3` on errors.

Exit codes: `0` every case PASSED and the publish gates hold, `1` any case FAILED, `2` otherwise (BLOCKED, FLAKY,
NOT_RUN, NEEDS_REVIEW, failed gates), `3` configuration or framework errors. Ctrl+C stops the environment and exits
with `130`.

### `qajitsu publish <ticket>`

Publishes the results comment and attachments to the ticket after a confirmed preview.

- `--run <id>`: run id (default: latest run of the ticket)
- `--auto-publish`: skip the preview (CI); recorded in `run.json`

Exit codes: `0` published, `2` preview declined, `3` refused by the gates or failed.

### `qajitsu heal <ticket>`

Hands a healed spec to a run that waits for one (REQ-GEN-07/AC3, ADR-0021). In `qajitsu run --no-author
--external-heal <s>` a web or mobile case that fails writes `heal/<TC>.<attempt>.request.json` (the masked error and
failure page, and the spec that failed) and waits up to `<s>` seconds. `qajitsu heal` checks the healed spec at once,
so the agent learns what to fix: the assertion lock against the spec that failed (only selectors and waits may change,
every `verify()` stays as it was), the static checks, the typecheck and a secret scan. The run checks it again itself
before it runs it as the next attempt; a case that then passes is NEEDS_REVIEW, never PASSED. No answer in time, a
cancel or a draft that fails the checks leaves the case as it failed.

- `--case <id>`: the case the run waits to heal, e.g. `TC-01`
- `--draft <file>`: the healed spec (TypeScript)
- `--run <id>`: run id (default: latest run of the ticket)
- `--draft-by <name>`: who wrote the heal, as journaled

Exit codes: `0` handed over, `2` refused (the problems are printed), `3` no run waits for a heal of the case, or errors.

### `qajitsu spec <ticket>`

Takes a spec written by an external agent (REQ-GEN-07/AC3, ADR-0021) for a case of the run's approved plan, before
the run. The spec gets exactly the checks the author's specs get: the static checks of REQ-EXEC-03 (expectations through `plan.expect()`, the planned steps verified) and the
typecheck, and a secret scan. With problems nothing is written and each is printed for the agent to fix. A clean spec is written by QAJitsu
into the run's `specs/`, journaled with its SHA-256, who wrote it and the checks it passed (`spec.draft_checked`), and runs with
`qajitsu run --no-author`, which checks every spec again before it executes. A spec is never taken for a regression
run, a run that has run, a running run or a case the approved plan does not have.

- `--case <id>`: the case of the approved plan, e.g. `TC-01`
- `--draft <file>`: the spec (TypeScript), as the author would write it
- `--run <id>`: run id (default: latest run of the ticket)
- `--draft-by <name>`: who wrote the spec, as journaled

Exit codes: `0` the spec was taken, `2` it was refused (the problems are printed), `3` errors.

### `qajitsu cancel <ticket>`

Cancels a running run (REQ-WEB-12/AC4, ADR-0020): it writes the run's `control/cancel.json`, which the run reads every
second. The case in progress stops at once and is recorded as an error with "cancelled by <user>" (BLOCKED, or FAILED
when an earlier attempt already failed an assertion), the cases not started are NOT_RUN, no retry, heal or canary
starts, and the cancel goes to the run's journal. A cancelled run fails its `run-not-cancelled` gate: it is never
published, its decision is never GO and it gets no certificate; its exit code is not 0. A run started from a terminal
can be cancelled the same way; with `--wait` the command waits for the run to let go of its lock and sends SIGTERM to a
run that still holds it after that time.

- `--run <id>`: run id (default: latest run of the ticket)
- `--wait <s>`: seconds to wait before SIGTERM (default 60)
- `--no-wait`: only ask the run to stop

Exit codes: `0` the run stopped (or the cancel was requested with `--no-wait`), `2` it still ran and got SIGTERM, `3`
errors.

### `qajitsu answer <ticket> <case> <step>`

Answers a manual step that a running `qajitsu run` waits for (REQ-EXEC-11, ADR-0008): in CI, or from another
terminal. Manual steps are plan steps marked `manual: true` with instructions; at such a step the run shows the
instructions and asks in the terminal, or writes `<run>/manual/<TC>.<S>.pending.json` and waits up to
`manual.timeout_s`. The answer is recorded as an assertion with `source: manual`, who and when; a failed answer
makes the case FAILED, no answer makes it BLOCKED. Notes are masked, one-time codes included.

- `--run <id>`: run id (default: latest run of the ticket)
- `--passed`: the step behaved as the plan expects
- `--failed`: the step did not behave as the plan expects
- `--note <text>`: what you observed (codes and secrets are masked)
- `--file <path>`: a screenshot or file to attach as evidence

Exit codes: `0` answered, `3` no step waiting, not exactly one of `--passed`/`--failed`, or errors.

### `qajitsu baseline accept <ticket>`

Makes screenshots of a run the approved visual baselines in `.qa/baselines/` (REQ-EXEC-12). A step with
`expect.visual` compares its screenshot (changing regions masked) with the baseline of its case, step, name and
browser/viewport/locale: above the threshold the case is FAILED with baseline, screenshot and diff as evidence;
without a baseline it is NEEDS_REVIEW and the screenshot is proposed. By default this command accepts the proposed
screenshots; `--include-failed` also accepts changed ones (an intended design change). Every screenshot is checked
against the evidence manifest first. Agents and the healer can never change a baseline.

- `--run <id>`: run id (default: latest run of the ticket)
- `--cases <ids>`: comma-separated case ids (default: every case)
- `--include-failed`: also accept screenshots that differ from their baseline (an intended change)
- `--key <key>`: only this screenshot, by its baseline key (`TC-01/S2-name.browser-viewport`); the console accepts
  image by image with it
- `--yes`: do not ask for confirmation

Exit codes: `0` accepted (or nothing to accept), `2` not confirmed, `3` a screenshot does not match the manifest, or
errors.

### `qajitsu bug <ticket>`

Reports FAILED cases as bugs in Jira (REQ-PUB-07). Statuses and gates are computed exactly as for `publish`. For each
case it first searches for similar open bugs (same project and components, words from the case title and the failed
field) and shows them; then you create a new bug, link the failure to an existing one, or skip. The report is
written by code: steps from the approved plan with what the runner recorded, expected values from the plan and
actual values from the runner, the tested environment and commits, the browser, evidence files by SHA-256, the
failure hint (labelled as a suggestion) and the command to reproduce. Everything is masked and scanned for secrets.
A new bug is labelled `qajitsu` and linked to the tested ticket; the run records which bug belongs to which case, so a
case is never reported twice. With `jira.type: file` bugs are written to `<run>/report/bugs/`.

- `--run <id>`: run id (default: latest run of the ticket)
- `--cases <ids>`: comma-separated FAILED case ids (default: every FAILED case)
- `--link <key>`: link the failure to this existing bug instead of creating one (one case)
- `--yes`: create without asking when no similar open bug is found
- `--force-new`: with `--yes`, create even when similar open bugs exist

Exit codes: `0` done, `2` nothing created (declined, or similar bugs exist without `--force-new`), `3` refused or
errors.

### `qajitsu promote <ticket>`

Proposes the run's PASSED cases as a pull/merge request to the project's tests repository (`repos.<alias>.role:
tests`), so the work on a ticket becomes regression tests (REQ-PUB-08, REQ-CTX-06/AC4). Statuses and gates are
computed exactly as for `publish`; only PASSED cases are promoted, and only when their spec is byte for byte the one
that passed (hash recorded by the runner and in the journal). The pack in `<promote_dir>/<TICKET>/` holds the
unchanged specs as `<TC>.qajitsu.ts`, `expectations.yaml` (the approved plan's cases, its SHA-256, approver and run)
and a README; it is scanned for secrets. The branch is `qajitsu/<ticket>-<run-id>`; nothing is pushed without
confirmation.

- `--run <id>`: run id (default: latest run of the ticket)
- `--cases <ids>`: comma-separated case ids, e.g. `TC-01,TC-03` (default: every PASSED case); any non-PASSED case
  in the list refuses the promotion
- `--repo <alias>`: the tests repository when the project has several
- `--dry-run`: write the pack to `<project-home>/exports/<TICKET>/promote/<run-id>/`; push nothing
- `--yes`: push and open the pull request without asking

Exit codes: `0` promoted (or written with `--dry-run`), `2` not confirmed, `3` refused or errors.

## Exploratory testing

### `qajitsu regression`

Runs the regression packs `qj promote` put in the tests repository again (REQ-EXEC-17), without any agent or model.
The packs come from the tests repository (`repos.<alias>.role: tests`) at its `default_ref` or `--ref`, checked out
for this command only, or from a folder (`--from`). Every pack becomes a run of its ticket: the pack's cases are the
approved plan (approved in the name of the pack's original approver), its specs run unchanged with the same sandboxed
runners, and nothing is written, healed, audited or triaged by a model. Before running, every spec is checked against
its SHA-256 in `expectations.yaml` and the expected values against `cases_sha256`; a mismatch makes the case BLOCKED
with the reason. The suite report goes to `exports/regression/<time>/` (`regression.md`, `report.html`,
`junit.xml`) and names as regressions the cases that passed when promoted and fail now; packs that cannot be read are
listed and never count as passed.

- `--env <profile|url>`: environment profile from `.qa/envs` or a URL (default: `environments.default`)
- `--packs <tickets>`: only the packs of these tickets, e.g. `SHOP-482,SHOP-490`
- `--from <dir>`: a folder with packs instead of the tests repository
- `--ref <ref>`: branch, tag or commit of the tests repository (default: its `default_ref`)
- `--publish <ticket>`: after a preview, post the report as a comment on this ticket
- `--yes`: publish without asking

Exit codes: `0` every case passed, `1` at least one regression (FAILED), `2` otherwise (BLOCKED, NOT_RUN, a pack that
could not run, no packs found, or publishing not confirmed), `3` errors.

### `qajitsu retest`

Runs every case that FAILED in the latest full run of each ticket again on the version deployed or installed now
(REQ-VER-25), without any agent or model. The approved steps and expected values are the same, and the spec is byte for
byte the one that failed: its hash is checked against the run's journal, and a case whose spec cannot be proven is
BLOCKED. Each ticket gets a run with only its failed cases; the ticket's latest run stays the full one, `qj publish`
refuses the retest and `qj release` ignores it.

Code decides the outcome of each case:

| Outcome       | Meaning                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| FIXED         | Failed before, passes now, and not on the version it failed on; an unknown version is noted            |
| STILL FAILING | Fails again                                                                                            |
| RETURNED      | Passed in an earlier retest of the same run, fails now                                                 |
| NOT VERIFIED  | Anything else, with the reason: BLOCKED, FLAKY, NEEDS_REVIEW, or it passes on the version it failed on |

The report goes to `exports/retest/<time>/` (`retest.md`, `report.html`) and lists each case with its bug keys and its
status on every version it was tested on. The version comes from the app file (SHA-256 and version) and from the
environment's version check; when neither is known the report says so.

- `--tickets <keys>`: only these tickets, e.g. `SHOP-482,SHOP-490` (default: every ticket of the project)
- `--env <profile|url>`: environment profile from `.qa/envs` or a URL (default: `environments.default`)

Limits: a mobile app that has to be built or downloaded for a change needs a run with fetched changes, so configure the
new app as a file for a retest, otherwise its cases are BLOCKED. Findings of `qj explore` are retested once they are
cases of a run.

Exit codes: `0` every case fixed, or no case had failed, `1` a case fails, `2` something could not be verified, `3`
errors.

### `qajitsu release-check`

Checks the package of an Android release (REQ-VER-26), described in `mobile.android.release`
([guides/mobile.md](../guides/mobile.md)). No model takes part and no test status changes.

| Check             | OK when                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| Clean build       | the release builds from committed files only, with a throwaway home folder                     |
| App id            | the file is the project's app                                                                  |
| Signature         | valid, and not the Android debug key                                                           |
| Not debuggable    | the manifest does not allow debugging                                                          |
| Permissions       | nothing outside `permissions`                                                                  |
| Backup            | the manifest matches `backup`                                                                  |
| Server            | the address of `server` is in the app                                                          |
| Developer address | none of `forbidden_addresses` is in the app                                                    |
| Start             | installed on an emulator QAJitsu starts, still in front without a crash after `start_s`        |
| Links             | every link answers with a page over HTTPS; redirects only to hosts of `environments.allowlist` |

Every check is `OK`, `PROBLEM` or `NOT CHECKED` with what was observed and expected. A missing tool, an unreadable
answer or a setting left out is NOT CHECKED. The verdict is NOT READY with any problem, READY only when every check is
OK, INCOMPLETE otherwise.

- `--build`: build the release from a clean checkout; this runs the repository's code on this machine
- `--ref <ref>`: branch, tag or commit to build (default: the repository's `default_ref`), or `@working-tree` for a
  frozen copy of a local folder with its uncommitted files
- `--apk <file>`: check this file instead; the clean build is then NOT CHECKED

The report goes to `exports/release-check/<time>/`: `release-check.md` and `.json` (file SHA-256, version, commit),
`start.png`, `crash.log` and the built file.

Limits: the addresses are searched as text, so an address the app puts together while it runs is not found. Links are
opened from this machine, not from the app.

Exit codes: `0` READY, `1` NOT READY, `2` INCOMPLETE, `3` errors.

### `qajitsu release <name>`

Release readiness over every ticket of a fix version or sprint (REQ-PUB-09). The tickets come from the ticket
source: Jira searches `project = <jira.project_key> AND fixVersion = "<name>"` (or `sprint = "<name>"`); a file
source matches the tickets' `fixVersions` and `sprint` fields. For each ticket the latest executed run (not closed by
`qj work reset`) is evaluated by the same code as `publish`. The report shows per ticket the status counts, the open
cases (FAILED, FLAKY, BLOCKED, NEEDS_REVIEW, NOT_RUN), tickets without a run and runs whose publish gates fail
(untrusted). Every number is computed from structured results; a ticket is ready only when its run is trusted and
every case PASSED, and a ticket without a run is never ready. The report is written to
`exports/releases/<name>.md` (`sprint-<name>.md` for a sprint), with the release's ticket keys next to it in
`<name>.tickets.json` for the console's cost view per release.

- `--sprint`: the name is a sprint, not a fix version
- `--publish <ticket>`: after a preview, post the report as a comment on this ticket (ADF on Cloud, wiki markup on
  Data Center; files with `jira.type: file`); publishing the same release to the same ticket again updates the comment
- `--yes`: publish without asking

Exit codes: `0` every ticket ready, `1` not ready (or no tickets), `2` publishing not confirmed, `3` errors.

### `qajitsu explore <ticket>`

An exploratory session (REQ-EXEC-15): the explorer agent explores the application towards a goal through browser
actions that QAJitsu performs and records (a screenshot after each action, video, trace, network and console, all in
the evidence manifest). It reports observations with steps to reproduce for a person to assess, never statuses, and
writes `explore/<session>/report.html` and `report.md` for review. Needs a fetched run (`qajitsu fetch`). The terminal
shows each action, rejected answer and observation as it happens.

- `--goal <text>`: what to explore (required), e.g. "checkout around the terms change"
- `--run <id>`: run id (default: latest run of the ticket)
- `--env <profile|url>`: environment profile from `.qa/envs` or a URL (default: the environment `qajitsu env up`
  started for this run when it answers, else `environments.default`); an `env up` environment listens on 127.0.0.1 and
  needs no allowlist entry for its random port
- `--time-box <minutes>`: stop after this many minutes (default 10), enforced by code
- `--max-steps <n>`: stop after this many actions (default 40), enforced by code
- `--cli <tool>`: explore a command-line tool instead of the application (REQ-EXEC-24, see below)
- `--mobile`: explore the app of the project's `mobile` section on its first device instead of a browser
  (REQ-EXEC-70, see [mobile testing](../guides/mobile.md#exploring-the-app-req-exec-70))
- `--build`: with `--mobile`, the app may be built from the analysed branch (it runs the branch's code)
- `--headed`: show the browser or the emulator, to watch the agent explore live (needs a display)
- `--slow-mo <ms>`: wait this many milliseconds before every action, to follow it
- `--check <item>`: one item of the goal's checklist (repeatable, up to 30); without it the explorer splits the goal
  into its own checklist, which the report marks as written by the explorer

Exit codes: `0` the session ran (whatever it observed), `2` the environment is not healthy or, with `--mobile`, the
device or app could not be prepared, `3` errors.

The explorer's answer is checked by code, not trusted (REQ-EXEC-15/AC8, REQ-EXEC-25). It must act before it answers;
it reports every checklist item, in order, as done with the actions that did it or as not done with the reason;
each finding cites actions; an action id that was not recorded is refused. While the step budget lasts, items left
undone are sent back once to be done. In command-line sessions every flag named in an item, a finding or the comment
must be in the arguments of an action that ran; text the explorer quotes ('…', "…") is a quote of output, not a
claim. Refused answers are journaled (`explore.answer_rejected`). A finding or comment code cannot confirm is sent back
once; if the explorer insists, it is dropped and journaled (`explore.claim_dropped`). An explorer that keeps making
checklist claims code refuses gets its last answer corrected by code instead of losing the session: refused claims
become "not done", items an action ran get that action, each marked "corrected by code" in the report and journaled
(`explore.claim_corrected`). A session
that ends by the time box, the step budget or an error before an accepted answer lists every `--check` item as not
reached. The report shows the checklist, the findings and the explorer's comment last; the terminal says how many
items were done and names those that were not:

```bash
qj explore DEMO-1 --cli qj --goal "doctor and init" \
  --check "qj doctor" --check "qj init without a slug" --check "qj init --qa-dir does-not-exist"
# Session S05 ended: finished; 4 actions, 1 observation(s).
# Checklist: 3 of 3 item(s) done.
```

### `qajitsu explore review <ticket>`

Exploratory sessions can run before the plan. `qajitsu explore review <ticket>` lists every item of the run's sessions,
observations (`O1`), findings (`F1`) and not-done checklist items (`C2`), with their actions and whether a person
accepted, rejected or has not reviewed them yet. In a terminal it asks for each one not reviewed yet; nothing is
accepted by default and an agent cannot accept.

- `--run <id>`: run id (default: latest run of the ticket)
- `--session <id>`: one session (needed with the options below when the run has several sessions)
- `--accept <items>` / `--reject <items>`: decide without prompts, e.g. `--accept O1,C2 --reject F1` (CI, scripts)
- `--note <text>`: why, kept with the decisions
- `--keep <items>`: keep accepted observations or findings in the project's knowledge base (a note per item in the
  project's `explore-notes/`, tagged `exploration`), so planners of later tickets find them like any document

Decisions are kept in `explore/<session>/review.json` with who, when and the SHA-256 of the session file, and
journaled (`explore.reviewed`); if the session file changes, they no longer count. `qajitsu plan` then gives the
planner only the accepted items, as untrusted data. A case may cite one as `{"kind": "explore", "session": "S01",
"item": "O1"}`; code refuses items that do not exist or were not accepted. Exploration says what is worth testing,
never what the result must be: a case citing only exploration becomes an open question, and so does an accepted
not-done item no case covers. The plan output and `plan.vN.md` show the accepted items, the cases from them and what
no case covers.

```bash
qj explore DEMO-1 --goal "cart around the discount change"
qj explore review DEMO-1 --session S01 --accept O1,C2 --reject F1 --keep O1
qj plan DEMO-1     # Exploration: 2 accepted item(s) offered to the planner (S01: O1, C2)
```

Exit codes: `0` listed or recorded, `3` errors (unknown session or item, `--keep` of an item not accepted).

#### Command-line tools (`--cli`, REQ-EXEC-24)

`qajitsu explore <ticket> --cli <tool> --goal "<text>"` explores any command-line tool described under `explore.cli`
in `.qa/qa.project.yaml`, QAJitsu's own `qj` included. Each session runs in a throwaway sandbox: a copy of the tool's
fixture folder with its own HOME and TMPDIR, only PATH, LANG, TERM and the configured variables (secrets by
`secret://`, `{{sandbox}}` and `{{home}}` templates), and an HTTP proxy that lets the tool reach loopback and its
allowlist only. The agent asks for commands (`cli_run` with prompt answers, `cli_start`, `cli_send`, `cli_signal` for
Ctrl+C, `cli_wait`, `cli_read`, `cli_list`, `cli_leftovers`); QAJitsu runs only the configured program, with
argument arrays and never a shell, refuses arguments that name paths outside the sandbox, and records each action's
exit code, changed files and masked output with SHA-256. When the session ends, also after a time-out or an error,
the teardown commands run and every process or container the session left is stopped; the report lists what was left
running, what was stopped and the hosts the proxy refused. A tool that ignores proxy variables is not stopped by the
proxy. The check of arguments that name paths (`/abs`, `~`, `..`, `file:`, `-o/x`, `--out:/x`, `@/x`, links out of
the sandbox) is a guardrail against the agent, not an operating-system boundary: the tool runs with your rights.
`.env`, `.env.*` (except `.env.example`) and `.qa-runs` of the fixture are never copied into the sandbox and cannot be
read. Ctrl+C or SIGTERM stop the session the same way as the time box: what it started is stopped and the sandbox
removed. Output shown live, recorded or put in the report is masked and stripped of terminal escape sequences.

```yaml
explore:
  cli:
    mytool:
      command: [./bin/mytool] # program and fixed arguments; ./ and ../ are from .qa/
      description: Deploys the shop to a test cluster.
      fixture: fixtures/mytool-sandbox # copied into every sandbox
      setup: [[git, init]] # or { command: [...], ok_exit_codes: [0, 2] }
      teardown: [[./bin/mytool, down]]
      env:
        MYTOOL_TOKEN: { secret: secret://env/MYTOOL_TEST_TOKEN }
        DOCKER_CONFIG: { value: "{{home}}/.docker" }
      allowlist: [https://staging.example.com]
      timeout_s: 120
```

**Watching a session live (REQ-EXEC-24/AC9-AC11).** Every session prints one line per action as it ends (command,
exit code or state, duration), each answer of the explorer that code rejected and each observation. `--headed` turns
the terminal of `qj explore` into a live view of the tool: every command as `$ <tool> <args>`, its output as it arrives,
typed answers, Ctrl+C, and the output of background commands prefixed with their id (`[B1]`). `--slow-mo <ms>` waits
before every command, typed line and signal. Everything shown is masked like the evidence. The terminal is always
recorded as `evidence/recordings/terminal.cast` (asciicast v2: `asciinema play evidence/recordings/terminal.cast`) and
`terminal.txt`, both in the manifest with SHA-256, and `report.html` shows the transcript. From a second terminal,
`qj logs <ticket> --follow --stage explore` follows the journal while the session holds the run.

```bash
qj explore DEMO-1 --cli qj --goal "doctor and init" --check "qj doctor" --headed --slow-mo 1000
```

The demo shop configures `qj` itself: `qj explore DEMO-1 --cli qj --goal "qj env up and qj explore on the same run,
with Ctrl+C in the middle"`.

### `qajitsu explore promote <ticket>`

Turns an observation into a draft web case in a new plan version, with the observation as its source and the recorded
actions as steps. It runs only after the plan is approved. For a command-line session it writes a regression test
proposal instead, `explore/<session>/promotions/<observation>.md`: the commands that reproduce it, what happened, what
was expected and the steps as JSON; nothing runs until someone adds it to a test suite.

- `--session <id>`: exploratory session, e.g. `S01` (required)
- `--observation <id>`: observation, e.g. `O1` (required)
- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` plan version written, `3` unknown session or observation, approved plan, or other errors.

### `qajitsu explore bug <ticket>`

Reports an observation of a browser exploratory session as a bug (REQ-WEB-14/AC3), with the confirmation of
`qajitsu bug`: similar open bugs first, then create, link or skip. The report is rendered by code from the session:
what the exploring agent described, labelled as its words and not a test result, the actions it cites as the session
recorded them, the tested version and their screenshots by SHA-256; it is masked and refused if a secret is left. A
created bug is linked to the ticket. Reporting an observation changes no status. A command-line session's observation
becomes a regression test proposal with `explore promote` instead.

- `--session <id>`: exploratory session, e.g. `S01` (required)
- `--observation <id>`: observation, e.g. `O1` (required)
- `--run <id>`: run id (default: latest run of the ticket)
- `--link <key>`: link the ticket to this existing bug instead of creating one
- `--yes`: create without asking when no similar open bug is found
- `--force-new`: with `--yes`, create even when similar open bugs exist

Exit codes: `0` filed or already reported, `2` nothing filed (skipped, or similar bugs exist without a terminal), `3`
unknown session or observation, a secret in the report, or other errors.

## Results and evidence

### `qajitsu evidence <ticket>`

Shows statuses, failed assertions, evidence files and cURL commands; opens the report, videos or a trace.

Screenshots marked by code for failed web and mobile steps (`<step>-annotated.png`, REQ-EVD-08) come first, with
what each numbered red box marks (field, expected, actual); `--failed` also opens them.

The first line names the tool and model versions the run used (REQ-OBS-10).

- `--run <id>`: run id (default: latest run of the ticket)
- `--failed`: only cases that did not pass
- `--case <id>`: only this case
- `--trace <case>`: open the Playwright trace of a case
- `--no-open`: print only, do not open the report, videos or traces
- `--serve`: serve the run's `report/` and `evidence/` on 127.0.0.1 until Ctrl+C (never `env/`, `repos/` or the
  journal; REQ-PRJ-10/AC4)
- `--port <n>`: with `--serve`, the port (default: a free one)

Exit codes: `0` shown, `3` errors.

### `qajitsu watch <ticket>`

Prints a one-time sign-in address (valid 60 seconds) of the run's live view in the console running on this machine
(REQ-WEB-05/AC8, REQ-OBS-09, ADR-0020): every case of the approved plan, the step running now with its action, the
latest masked screen of web and mobile cases (`<run>/live/`, written by the trusted runner, not evidence) and the
outcome of each finished attempt, marked preliminary. When the run finished the view shows the statuses computed by
QAJitsu; a run that is neither running nor finished is shown as stopped. Start the console first with
`qajitsu console`; `watch` has no server of its own.

- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` the address was printed, `3` no console runs, or errors.

### `qajitsu logs <ticket>`

Shows the structured event log of a run.

- `--run <id>`: run id (default: latest run of the ticket)
- `--follow`: keep printing new events while the run is running, or while another `qj` process holds it (an
  exploratory session, `env up`); stops when it ends
- `--stage <stage>`: only this stage, e.g. `run` or `plan`
- `--agent <role>`: only this agent, e.g. `planner`
- `--case <id>`: only events of this case

Exit codes: `0` shown, `3` errors.

### `qajitsu pull <ticket>`

Downloads the evidence zip of a run (e.g. from CI) from the ticket and verifies it.

- `--run <id>`: run id (required)

Exit codes: `0` pulled and verified, `2` pulled but the hashes differ, `3` errors.

### `qajitsu export <ticket>`

Writes pipeline artifacts of a run: `report.html`, `junit.xml`, the matrix and the evidence zip. It ends with the
statuses, what the exit code means, and the GO / NO-GO decision (REQ-PUB-10; also a `qajitsu.decision` property in
`junit.xml`).

- `--run <id>`: run id (default: latest run of the ticket)
- `--out <dir>`: output folder, e.g. `qa-artifacts` (default: `<project-home>/exports/<TICKET>/<RUN>/`)

Exit codes: the run's code (`0`, `1`, `2`) so a pipeline step can fail on it, `3` errors.

### `qajitsu map`

Application map over every run: tested and never-tested screens and endpoints (`map.json`, `map.html`).

- `--out <dir>`: output folder (default: `<project-home>/exports/qa-map`)
- `--openapi <file>`: OpenAPI document of the known endpoints (default: from the newest worktree)

Exit codes: `0` written, `3` errors.

## Knowledge base

Documents a project adds on demand, searched by the analyst and planner with cited sources (REQ-KNOW, ADR-0007). One
knowledge base per project in `<project-home>/knowledge/`: a LanceDB store, `sources.yaml` and `index.json`.
Documentation that fits `knowledge.full_context_tokens` is used without embeddings; above it retrieval is hybrid
(vectors from `knowledge.embedding` plus keywords). Content is masked before it is stored; `.env` files, keys and
certificates are never indexed.

### `qajitsu knowledge add [paths...]`

The store is a plugin: LanceDB (`qj plugin add knowledge-lancedb`) or Chroma. Without it the command stops with exit
code `3` and the install command (REQ-GEN-11/AC2).

Registers files and folders (recursive) as sources and indexes them: Markdown, text, HTML, DOCX, PDF (with a text layer) and OpenAPI (one chunk
group per operation); other files are skipped and listed. Adding a registered path again only processes new or
changed files and prints counts of added, updated, unchanged, skipped and removed files (REQ-KNOW-02).

- `--include <glob>`: only files matching this glob (repeatable)
- `--exclude <glob>`: skip files matching this glob (repeatable)
- `--tag <tag>`: tag the documents of this source (repeatable)
- `--qa-knowledge`: add the project's `.qa/knowledge/` folder (REQ-KNOW-01/AC2)
- `--yes`: confirm sending document text to a cloud embedding model (REQ-KNOW-09/AC2)

Exit codes: `0` indexed, `3` errors or no confirmation for a cloud model.

Online sources (REQ-KNOW-12) instead of paths: `confluence:<SPACE>` (a whole space) or `confluence:<SPACE>/<page id>`
(a page and its descendants), from `knowledge.confluence` (on Jira Cloud by default `<jira.base_url>/wiki` with the
Jira credentials); `jira:bugs` or `jira:bugs/<component>` (resolved bugs of the project, tagged
`component-<name>`). They sync by page version or issue update time: only changed documents are downloaded.

### `qajitsu knowledge sync`

Re-processes changed files (by content hash), removes chunks of deleted files and adds new files of every registered
source (REQ-KNOW-04).

- `--dry-run`: only show what would change
- `--yes`: confirm sending document text to a cloud embedding model

Exit codes: `0` synced, `3` errors.

### `qajitsu knowledge remove <source-or-file>`

Removes a source and all its chunks, or one file, which is then excluded from its source so `sync` does not bring it
back (REQ-KNOW-03/AC1).

Exit codes: `0` removed, `3` unknown source or file.

### `qajitsu knowledge reset`

Empties the knowledge base after confirmation (REQ-KNOW-03/AC2).

- `--keep-sources`: keep the registered sources for a later `sync`
- `--yes`: do not ask for confirmation

Exit codes: `0` emptied, `3` not confirmed or errors.

### `qajitsu knowledge reindex`

Stores every chunk again with the configured embedding model and retrieval mode; needed after changing
`knowledge.embedding` (REQ-KNOW-08/AC2).

- `--yes`: confirm sending document text to a cloud embedding model

Exit codes: `0` rebuilt, `3` errors.

### `qajitsu knowledge list`

Sources with file and chunk counts, tags and last sync, plus the embedding model, retrieval mode, store and size on
disk (REQ-KNOW-05/AC1, REQ-KNOW-07/AC3).

Exit codes: `0` listed, `3` errors.

### `qajitsu knowledge search <query>`

Prints the ranked chunks agents would get, with source path, section, date and chunk id, to check retrieval quality
(REQ-KNOW-05/AC2).

- `--tag <tag>`: only documents with this tag (repeatable)
- `--limit <n>`: number of results (default 5)

Exit codes: `0` searched, `3` errors.

## Environment

### `qajitsu env check`

Lists every missing or invalid variable of the environment profile and the `--build` configuration (every account of
a pool included); starts nothing. Warns (`! accounts:`) when an account pool is smaller than the number of cases that
can need it at once (REQ-ENV-09/AC5); those cases wait for a free account, which is not an error.

- `--env <profile>`: environment profile (default: `build.profile` or `environments.default`)

Exit codes: `0` complete, `3` something is missing or invalid.

### `qajitsu env up <ticket>`

Starts the application from a fetched run's worktree exactly as `run --build` would, without agents or tests, and
prints the service URLs. Ctrl+C stops it; the worktree stays for a later `run`.

- `--run <id>`: run id (default: latest run of the ticket)
- `--set <service.VAR=value>`: override an overridable service variable (repeatable)
- `--detach`: leave the containers running (containers only); remove them with `qajitsu clean`

Exit codes: `0` started and stopped (or detached), `2` the environment did not start (the service logs are named),
`3` configuration errors.

### `qajitsu env render <ticket>`

Recreates the per-service `.env` files of a run (0600; they contain secrets and are removed by `clean`).

- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` written, `3` errors.

## Runs

### `qajitsu runs <ticket>`

Lists the runs of a ticket with stage, status, results and retention.

Below the table, the tool and model versions each run recorded (REQ-OBS-10).

- `--keep <id>`: mark a run keep: `gc`, `clean --project` and `work reset --delete` never remove it or its evidence
  (REQ-PRJ-10/AC6)
- `--unkeep <id>`: let a run follow the retention policy again

Exit codes: `0` listed (also when there are none), `3` errors or an unknown run.

### `qajitsu console`

Options: `--port <n>`, `--signin-url`, `--max-jobs <n>`, `--team <file>` (a team console, below).

The local web console (REQ-WEB-01, ADR-0019): every registered project, its tickets and runs, a run with the statuses
it computed, its matrix, plan versions, report and evidence (by SHA-256), read from the files the CLI writes; the
console computes no status of its own. It listens on 127.0.0.1 until Ctrl+C, under a random path, and prints a start
address whose token signs in one browser once; requests that name another host are refused, pages run no script and
run files are shown in a sandbox. Only a run's `report/` and `evidence/` are served.

The plan review of a run (REQ-WEB-07) shows two plan versions side by side with added, removed and changed cases, the
coverage matrix computed by code and the "changed but not tested" list, and has three buttons: approve (with the same
confirmations as `qajitsu approve` and the project's approval flow), revise (an instruction to the planner, as
`qajitsu plan --revise`) and edit (the plan's YAML, checked like an edit in `qajitsu plan`). They are recorded as the
person who started the console; a change needs the console's own page and the session's form token.

A team console (REQ-WEB-17, ADR-0023): `qajitsu console --team <file>` starts the same console for a team on a
server, behind a TLS reverse proxy. The file (example: `templates/team-console.yaml`) names `public_url` (https; http
only on a loopback address), where it listens, the OIDC provider (`issuer`, `client_id`, `client_secret` as a
`secret://env/` reference, `scopes`, `groups_claim`) and the roles: rules of a project (or `*`), a user (e-mail or
subject) or a group, and a role; the highest matching rule wins. Nothing is served without a session: the sign-in goes
through the provider (authorization code with PKCE, state and nonce; the ID token is verified with the provider's
keys), the session cookie is HttpOnly, SameSite=Lax and Secure on https and lasts `session_hours` (at most 12).
A project without a matching rule does not exist for that person. `viewer` reads; `tester` starts and cancels work and
answers manual steps; `approver` also approves, revises and edits plans, publishes, promotes, accepts baselines,
answers publish previews and removes knowledge documents; `admin` also changes settings, environments and secret
values. Code decides the role of each change before it runs, and jobs, approvals and answers are recorded with the
signed-in person. A team console never installs tools (`qajitsu setup`) or adds projects, never shows a secret value
and answers only requests that name its public host. With `console_url` in a project's configuration, its Jira comments
link the run in the console (notifications fall back to it too).

A running console writes `console.json` into the QAJitsu home (its port, path and process id, readable by its owner
only, no token) and removes it when it stops. `qajitsu console --signin-url` prints a new sign-in address for that
console, for a second browser: it works once and for 60 seconds, and being the same user of the machine is what lets
you make one (ADR-0020).

A ticket's page starts work (REQ-WEB-12, ADR-0020): fetch (with a `repo=ref` or a pull or merge request), plan, run
(with an environment) and resume, each as the matching `qajitsu` command in the background, under the person who
started the console. Every page lists the jobs that run and the latest that ended, a running run with a link to its
live view; a job's page shows its command, its state in words ("running", "waiting for you", "ended (exit 0)", "failed
(exit 3)", "interrupted") and its log, masked again for display. A run or resume whose process died (after a crash or a
restart of the machine) shows as interrupted with a Resume button, which starts `qajitsu resume` on that run as a new
job. A running job's page has a Cancel button: a run, resume or explore is asked to stop through its run's
`control/cancel.json` (its cases end cancelled, nothing is published; see `qajitsu cancel`) and its process group gets
SIGTERM if it still runs after 60 seconds, SIGKILL 15 seconds later; fetch, plan, publish and bug are stopped with
SIGTERM at once. Only a job alive by its own pid and start time is signalled; one that does not respond asks first.
The home page lists every project with what waits for a person (a plan to review, results to publish), its
latest results (the decision each run computed, never raw statuses) and this month's spending against its limit
(REQ-WEB-13/AC1); every page has a project switcher. A ticket's page starts with its pipeline: fetch, plan, approve, run, audit and publish, each with its state read from
the latest run's records ("done", "waiting", "running", "interrupted", "cancelled", "not run", "not needed" for a
regression, "not allowed" for publishing a cancelled run), and one next step: a button that starts the next job, the
link to the plan review, the job that runs, or Publish. Approving and publishing stay a person's decision on their own
page. What the CLI asks a person becomes a form: a job waiting for an answer shows what it printed (the publish
preview, the bug and similar open bugs) with the answers it takes (Publish / Do not publish; Create, Link to a key or
Skip), and only the question the job waits on is answered. Publish and bugs start from the ticket's page as jobs that
always ask first (never `--auto-publish` or `--yes`). Once a ticket has runs (REQ-WEB-15/AC2+AC4), its page also adds a note (`qajitsu note`, one
line, never read as an option), records feedback on a FAILED case or an escaped defect (`qajitsu feedback`), promotes
PASSED cases (`qajitsu promote`, optionally a dry run; the push waits for "yes" in the console, never `--yes`),
verifies a run's certificate (`qajitsu verify-report`) and reproduces a certified run without agents
(`qajitsu reproduce`, optionally on another environment). Verify and reproduce name one run, and the console passes
that run's own folder; no path comes from the browser. The ticket's page also exports a run's files (`qajitsu export`).
A run's Visual baselines page (REQ-WEB-15/AC3) shows each screenshot of the run without a baseline or different from
it, next to the current baseline from `.qa/baselines/` and the difference image; each has its own Accept button, which
runs `qajitsu baseline accept --key <key>` for that one image (with `--include-failed` for a changed one) and still asks
for a confirmation on the job's page. A project's page (REQ-WEB-15/AC1) runs the regression packs (`qajitsu regression`
with an environment, packs, a ref and an optional ticket to publish the report to after its preview), release readiness
(`qajitsu release`, a fix version or a sprint), the application map (`qajitsu map`) and the knowledge base
(`qajitsu knowledge search`, `add` of a file or folder or of `.qa/knowledge`, and `remove`); free text always follows
`--`, and sending documents to a cloud embedding model or publishing a report asks first. A run waiting for a manual step shows it on the run's page with
Passed and Failed and a note, which runs `qajitsu answer` as the person who started the console. A run's page links its
live view (REQ-WEB-05): every case with its state, the step running now, the outcome (labelled preliminary until the run
has computed its statuses, which come from the verdict computed from its files) and the latest masked screen of web and
mobile cases, with a details panel closed by default. It follows the run over Server-Sent Events with the console's one
script (`assets/live.js`, from its own origin; the page allows no other script) and refreshes itself without it.
Watching reads only; it changes nothing in the run. Everything the console shows of a project is masked with
credential patterns and with the values of the project's own secrets that live in the environment or `.env.local`;
the console never calls a secret manager (jobs mask their own output with every secret they resolve). While a web or mobile case runs, its screen is shown live
(REQ-WEB-05/AC6): masked screenshots of the page about twice a second, with the same masks as the step screenshots
and none taken while an account secret is typed (a mobile case, whose device screenshots cannot be masked, gets no
live frame once a secret was typed); without a live frame the latest step screenshot is shown, labelled
"latest screenshot". Live frames are never evidence and are deleted when the run's cases end. The live view's details list the API calls of each case as
they return (method, masked URL, status, time; REQ-WEB-05/AC2), the requests of each case's page (documents, XHR and
fetch, marked page, with the step they happened in; a request that failed says failed), and the spec output: the
latest whole lines each case's test code printed, masked line by line, per case and labelled untrusted (terminal escapes,
control characters and direction overrides removed), at most 1 MB per attempt; never part of the record. A ticket's Explore form (REQ-WEB-14) starts `qj explore` as a job with its goal (one line), environment, run and time
box (1 to 240 minutes). A session's page shows, while it runs, the latest screenshot (labelled as such), the agent's
current action and each observation as it is recorded, refreshed every 3 s; Cancel on its job's page stops it with its
report. Once it ended, each observation shows its details and the screenshots of its steps; Propose as a case runs
`qj explore promote` as a job, and Report as a bug runs `qj explore bug` as a job that shows the report and similar
open bugs and waits for the person's create, link or skip on its page. A project's Exploratory sessions page lists every session with its goal, ticket, start,
duration, how it ended and its number of observations; observations never carry a status. A project's Cost page (REQ-WEB-11) computes everything from the project's spend ledger (`qj budget`): this month
against `budget.month.max_cost_usd`, the period's totals (the last 7 days, this month or all time, optionally one
model), the tickets and test cases from the most to the least expensive and the cost per model, role and stage, each
row linking the runs behind it; a ticket's page breaks its cost down by stage and role (models, tokens, price), by case
(an auditor's review split equally) with its healing calls and runs. A paid call without a price makes a cost unknown,
never zero, and ranks it first. The view filters by model, by label and component (the ticket's as each run saw it,
from the run's ticket snapshot; a run without one matches no label) and by release (the tickets `qj release` recorded; a sprint shows as `sprint <name>`; labels and components are read
for the newest 2000 runs, and the page says when older runs were left out),
and compares the same filtered spending over the last 8 weeks, the last 6 calendar months (in `budget.time_zone`) or
the recorded releases; each project has its own view. This month against the budget always counts the whole project.
CSV and XLSX export the same rows with the same filters, plus the comparison; a ledger that does not parse shows how
to rebuild it.
The page only describes: changing a budget is a settings change. A run's Agent activity page (REQ-WEB-16) lists the agents' tool calls in order from its journal: stage, agent role,
tool, arguments, outcome (the result summary, or the rule that denied the call) and duration, with a filter that shows
only denials; every string is masked before it becomes text, and nothing there is a result. The run's
`live/` folder holds these previews (0600); it is never evidence and is not published. A run's logs page shows QAJitsu's log, the
services' and the hooks' logs, filtered by level, case and text, with each one downloadable, masked (REQ-WEB-05/AC3). While a run runs, the live view also has step controls
(REQ-WEB-05/AC7): Pause holds a run of one case before its next step and a run of several cases before its next case
(never inside one), Next step lets exactly one step or case through, Resume goes on, and a pace waits between them. They are written to the run's `control/step.json`, which the run reads before
every step; a hold is not counted against the attempt's time, a cancel ends it, and no control changes a result. A
run starts unpaused (a pause left from before is removed), a hold longer than 30 minutes stops the case (never PASSED),
a held case is not healed, and the verdict names each held case with how long it was held. A running exploratory
session's page has the same controls for its actions (Pause, Next action, Resume, a pace): the session reads them
before every action, starts unpaused, adds the time it was held back to its time box (at most 30 minutes over the whole session, so pausing never keeps
a session and its browser and environment much past its box), and ends as cancelled when a
pause is left longer than 30 minutes. Only a console with buttons offers the controls. A project's page has a Health section (REQ-WEB-13/AC5, AC6): Check the project,
Recommendations and Test connections run `qajitsu doctor`, `doctor --recommend` and `doctor --online` as jobs (the
connection test refuses hosts outside the allowlist and production hosts as the CLI does), and Check tools runs
`qajitsu setup --check`. Tools are installed only from the page of a finished tool check, after the person ticks that
they read its plan: the install runs `setup --yes --plan-hash=<hash>` with the hash that check printed, so nothing is
installed if the plan changed since. Steps that need sudo cannot ask for a password in a job. A project's Secrets page
(REQ-WEB-13/AC4) lists every `secret://` reference of its `.qa/` files with where it is used and whether it resolves
(the console reads only the environment and `.env.local`, never a secret manager), and never shows a value. An `env`
secret not set in the console's environment can be replaced: the value goes into the project's `.env.local`
(atomically, mode 0600, its other lines kept), only when git ignores that file and it is not a link. A value is one line
without a single quote (Compose, which also reads the file, would end it there), and variables that change how
programs run (`PATH`, `NODE_*`, `LD_*`, `QAJITSU_*` and similar) are never written from the console. A project's Settings
page (REQ-WEB-13/AC3) edits `.qa/qa.project.yaml` by section: the ticket system, code hosts and repositories, models
and roles, and mobile as their YAML block (written as typed, comments included), the budget, test types and browsers
as fields. A change is shown as a diff first and checked with the schema `qj` uses; Save asks for a confirmation and
writes exactly the previewed change, only if the file is unchanged since, leaving every other key, line and comment of
the file as it was. The preview names a change that reaches a new host, runs a new command or uses another credential
reference. A
change holding a value that looks like a secret is refused (write it as a `secret://` reference), and a section that
already holds one is shown read-only. Plugins follow from the settings; Check tools installs the missing ones. Add a project on the home page
(REQ-WEB-13/AC2) works as `qj init`: a name and the repository folder on this machine, then what init finds there
(code host, test types, Compose services, OpenAPI) with its questions as a form (Jira address and key, test
environment; none when the folder has a `.qa/` already), then `qj init <name> --yes` runs in that folder as a job. Its
page then offers the new project's checks: doctor, its recommendations with what to install, and the tools. A taken
name, a folder that does not exist, lies in QAJitsu's home or is `/` or the home folder starts nothing; the job runs
with `--no-use`, so the terminal's active project stays as it is. A project's Environments page (REQ-WEB-06) lists
the profiles of `.qa/envs/` with their mode (built locally or provided), address, whether runs may reach them (the
allowlist and the production ban, with the reason when not), test account aliases, login and the setup and teardown
hooks; credentials appear only as `secret://` references, replaced on the Secrets page. Check now asks an environment's
health path and version path, only when runs may reach it, and shows the outcome, the deployed version and the time of
the check. Watch (a button, for that signed-in session, for an hour; a link alone never starts it) re-checks every
environment runs may reach every 30 seconds while the page is open (it reloads itself; overlapping reloads share one
check), and Compare with the change of a ticket shows whether each deployed version runs that ticket's change (its
latest run's repositories, the comparison a run makes; unknown without a `version_path`). Watching needs the same role
as Check now, and a console without buttons never checks on its own. A profile is edited as its YAML with a diff, the schema check and a confirmation, like a settings section; a
profile holding a value that looks like a secret is read-only, a new secret-like value is refused, and a production
profile stays production from the console. When a profile is built locally, the page's Built locally section starts
`qj env up <ticket> [--run <id>]` as a job held in the foreground (never `--detach`), shows each start as starting, up
(with its address), stopped or BLOCKED with the reason and the logs `qj env up` named, links to the job's start-up
output and the run's masked service logs, and offers Stop (cancels the job, which tears the environment down) and
Restart (stops it, waits for it to end, then starts the same `qj env up` again); provided profiles offer only Check
now. Starting, stopping and restarting need the tester role in the team console. A job's state describes its process; results and statuses stay on the run's pages. Starting the
same work twice, a run another process holds, or more jobs than the machine allows (two that drive a browser or a
device, six in all by default) is refused with the reason, never queued.

- `--port <n>`: port to listen on (default: a free one)
- `--signin-url`: print a one-time sign-in address (60 s) for the console already running
- `--max-jobs <n>`: jobs this machine runs at once from the console (default 6; at most two drive a browser)
- `--team <file>`: run a team console with OIDC sign-in and roles per project from this file (REQ-WEB-17); see below

Exit codes: `0` stopped with Ctrl+C (or the address printed), `3` errors or no console running.

### `qajitsu status`

The active project at a glance (REQ-PRJ-05): configuration readiness, default environment, knowledge base, and every
ticket with unfinished work, its state ("plan v2 waiting for approval", "results not published", "interrupted during
run") and the command that continues it, with the ticket's latest notes, then the environments still running for its
runs (`run --build`, `env up --detach`) with their URLs and `qajitsu clean` to stop them. Computed from the run
folders; `context.json` in the project home is only an index of it.

With ticket or month budgets (REQ-FLOW-06) it adds the month's spend against its limits and the tickets at 80% or
more of their budget.

- `--all`: every project
- `--rebuild`: rebuild `context.json` from the run folders

Exit codes: `0` shown, `3` errors.

### `qajitsu budget`

Spend against the ticket and month budgets (REQ-FLOW-06/AC9), from the project's spend ledger
(`<project runs>/budget/spend.jsonl`, written by code at every model call and when a command ends): cost, tokens and
active minutes of the month against every limit with the percent, the most expensive tickets and cases, and the calls
of models without a price. A cost that misses such calls is shown as "at least", never as $0 or within budget. The
auditor's calls are shared equally by the cases it reviewed.

- `--month YYYY-MM`: another calendar month, in `budget.time_zone` (default: this month)
- `--ticket <key>`: the ticket's versions (a new summary, description or acceptance criteria starts a new budget
  window), its cases, its shared work (analysis, plan, approval) and its spend by role, model and stage
- `--json`: the same as JSON, with any mismatch against the journals
- `--rebuild`: regenerate the ledger from the run journals; runs no longer on disk keep their entries, so cleaning
  runs never lowers a total. Refused while a run is active.

The run journals are the authority: a ledger that does not parse, or whose model calls differ from the journals of the
runs on disk (deleted, cut or edited), stops new runs (`LEDGER_INVALID`, `LEDGER_MISMATCH`) until `--rebuild`.

Exit codes: `0` shown, `2` the ledger does not match the journals, `3` errors.

### `qajitsu ticket new <key>`

Writes a local requirement (REQ-CTX-21) for a project that takes tickets from files (`jira: { type: file,
tickets_dir: <folder> }`): `<tickets_dir>/<KEY>.md` from a template, ready to edit and fetch. A ticket that exists in
either format is never overwritten. A Markdown ticket has a front matter between `---` lines (`key`, `summary`,
optional `status`, `type`, `labels`, `components`) and the sections `## Description` and `## Acceptance criteria`;
each list item of the criteria is one criterion, AC1, AC2, ... in order. A file without a key, a summary or a
criterion, a key that is not the file's name, or both a `.json` and a `.md` for one key is an error naming the file.
The template is an example of the format.

- `--title <summary>`: the requirement's summary, one line (required)

Exit codes: `0` written, `3` errors (an invalid key, a ticket that exists, a project that takes tickets from Jira).

### `qajitsu note <ticket> <text>`

Attaches a note to a ticket; `status` shows it next to the ticket's work. Known secrets in the text are masked.

Exit codes: `0` stored, `3` empty note or errors.

### `qajitsu resume [ticket]`

Continues a run from its last checkpoint; stops at plan approval and publishing. Without a ticket it lists the
resumable work of the project with the command for each. When the environment or a secret changed after the plan was
approved, the run does not continue silently: interactively it asks for confirmation, otherwise it stops with
`RUN_CONTEXT_CHANGED` (REQ-PRJ-06/AC3).

- `--run <id>`: run id (default: latest run of the ticket)
- `--env <profile|url>`: environment for the run stage
- `--build`: build the environment for the run stage

Exit codes: the code of the stage it continued (`plan` or `run`); `0` when the run is complete, `2` when it waits for
a person (approval or publish), `3` errors.

### `qajitsu clean [ticket]`

Removes containers, volumes, networks, worktrees and `.env` files of a run; results, evidence and reports stay.
With `--project` it applies retention (`cleanup.keep_last`, `cleanup.max_age_days`) to every run of the project and
removes git mirrors not fetched within `max_age_days` (REQ-PRJ-07/AC2).

- `--run <id>`: run id (default: latest run of the ticket)
- `--all`: every run of the ticket
- `--project`: every run and git mirror of the project instead of one ticket
- `--dry-run`: with `--project`, only list what would be removed

Exit codes: `0` cleaned (runs in use by another process are skipped and listed), `3` errors.

### `qajitsu work reset <ticket>`

Closes the open work of a ticket (REQ-PRJ-07/AC1): `status` and `resume` stop offering it, commands without `--run`
refuse the closed run with `RUN_CLOSED`, and the next `fetch` starts a new run. Old runs stay and can still be named
with `--run`.

- `--delete`: also remove the ticket's runs (except runs marked keep); journals are archived first

Exit codes: `0` closed, `3` errors.

### `qajitsu gc`

Applies retention (`cleanup.keep_last`, `cleanup.max_age_days`) to every ticket; journals are archived first.

- `--dry-run`: only list the runs that would be removed

Exit codes: `0` done, `3` errors.

## Models and integrity

### `qajitsu bench`

Benchmarks a model on the seeded-bug cases: detection, false FAILED, BLOCKED, plan acceptance, time and cost.
Makes real model calls; never in PR CI.

- `--model <ref>`: the model to measure, e.g. `ollama/qwen2.5-coder:32b` (required)
- `--role <role>`: only this role uses the model (default: every role)
- `--cases <file>`: benchmark cases (default: `.qa/bench.yaml`)
- `--out <dir>`: where the JSON report goes (default: `<project-home>/exports/bench-results`)
- `--knowledge <mode>`: `on` (default; the knowledge base when the project has one), `off`, or `compare`: every case
  runs without and then with the knowledge base, and the report shows the difference in detection, false FAILED,
  BLOCKED and plans accepted without edits (REQ-KNOW-11)
- `--context <policies>`: every case runs once per context policy, comma-separated: `default`, `full`, `compact`,
  `range=<tokens>` (a working range of at least 1000 tokens for every model), or a combination joined by `+`
  (`compact+range=16000`). The report compares detection, false FAILED, plan acceptance, criterion coverage, tokens,
  cost and time per policy and names the cheapest policy that keeps the best quality (REQ-CTX-18/AC2)

Exit codes: `0` the benchmark completed (whatever the scores), `3` configuration errors.

### `qajitsu feedback <ticket>`

Records what a person found after a run (REQ-PLAN-16): what a FAILED case really was, or a defect found later on a
ticket the run passed. It feeds the project's plan and test quality metrics (`qj status`, `qj metrics`) and never
changes a status, the results or the certificate. The note is masked before it is stored.

- `--run <id>`: run id (default: latest run of the ticket)
- `--case <id>` with `--is <kind>`: a FAILED case is a `product-bug`, `test-bug`, `environment` or `data` problem
- `--escaped <bug>`: a defect found later, e.g. `SHOP-512`
- `--note <text>`: why

Exit codes: `0` recorded, `3` errors (a case that is not FAILED, an unknown kind, a run without results).

### `qajitsu workflow poll`

Pull mode of picking tickets up (REQ-FLOW-01), for workers behind a firewall. Every `workflow.pickup.interval_s`
seconds (default 300) it finds the project's tickets in `workflow.statuses.start` (or runs `workflow.pickup.jql`) and
picks up at most `workflow.pickup.batch` of them, one after the other: `qj fetch` (one active run per ticket, daily
limit), the ticket moves to `in_testing` with a "QAJitsu started run ..." comment, `qj plan` with the readiness gate,
and with `approvers_group` the plan is posted for approval (`qj workflow sync`). A ticket that comes back to the start
status after "needs info" is checked again the same way. Every pick-up is logged in `<runs>/pickup.jsonl`.

- `--once`: poll once and stop (for cron or a CI schedule)

Exit codes: `0` polled (Ctrl+C stops the loop), `3` errors (no `workflow` section).

### `qajitsu workflow serve`

Push mode (REQ-FLOW-01): listens for `POST /jira` from a Jira Automation rule ("When: issue transitioned to Ready for
QA" → "Send web request" with the body `{"ticket": "{{issue.key}}"}`) or a Jira webhook (`{"issue": {"key": ...}}`).
Requests must carry the shared secret `workflow.pickup.secret` as the `X-QAJitsu-Token` header or an HMAC-SHA256 of
the body as `X-Hub-Signature: sha256=<hex>`; without a configured secret the server does not start. Unauthenticated,
oversized (over 64 KB), malformed or foreign-project requests are refused and logged in `<runs>/pickup.jsonl` without
their body. Accepted tickets are picked up one after the other as in `poll`; the same ticket queued twice is picked up
once. It listens on `127.0.0.1:8787` by default; put a TLS proxy in front to reach it from Jira Cloud.

- `--host <host>`: address to listen on (default `workflow.pickup.host`)
- `--port <port>`: port (default `workflow.pickup.port`)

Exit codes: `0` stopped with Ctrl+C, `3` errors (no secret, port in use).

### `qajitsu workflow sync <ticket>`

The plan approval loop in the ticket (REQ-FLOW-03), for projects with a `workflow` section and
`workflow.approvers_group`. Run it from a scheduler or a Jira automation; every call does what is due:

- posts the plan version waiting for approval as a ticket comment (cases, exclusions, what no case covers, what code
  cannot check, the change list against the version before) and moves the ticket to `waiting_for_approval`;
- acts on new comments with `/qj approve v<N>` (freezes exactly that version; another version is refused),
  `/qj revise <what to change>` (the planner writes and posts the next version; after `max_revisions` rounds a person
  edits the plan directly) and `/qj reject <reason>` (no testing; the ticket moves to `needs_info`);
- answers commands from people outside the approvers group and ignores them;
- reminds after `remind_after_h` hours without an answer. Silence never approves.

Every version, command, author and time is in the ticket, in `run.json` (`ticketFlow`) and in the journal. Comment
text is untrusted: only an approver's revise instruction reaches the planner. QAJitsu's own comments start with
"QAJitsu" and are never read as commands.

- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` the loop ran, `2` no plan yet, `3` errors (no `workflow.approvers_group`, tracker errors).

### `qajitsu review-spec <ticket>`

Reads and decides on the generated specs that wait for a person (REQ-VER-24). Without a decision it shows each spec
next to its planned steps and expectations. A decision is recorded with the reviewer, the spec's SHA-256 and the time
in `run.json` and the journal, and counts only for exactly that spec: a spec changed afterwards waits again. The
report lists which specs a person reviewed. A review can only stop a spec, never set a status.

- `--run <id>`: run id (default: latest run of the ticket)
- `--case <id>`: the case whose spec to show or decide on (needed for a decision)
- `--accept`: accept the spec as it is now; `qj run` runs it
- `--send-back <reason>`: the next `qj run` has the author write it again once with the reason

Exit codes: `0` shown or decided, `2` no spec to review, `3` errors (also after the run was executed).

### `qajitsu audit collect <ticket>`

Collects the audit a run sent to the provider's batch API (`verification.auditor_delivery: batch`, REQ-VER-06/AC4).
While the batch is not answered the run's PASSED cases show as NEEDS_REVIEW ("audit pending") and nothing is
published. Once collected, the findings are checked and applied as an immediate audit's are, and the statuses and
reports are computed again. A failed, expired or invalid answer is a failed audit under the configured mode.

- `--run <id>`: run id (default: latest run of the ticket)
- `--wait`: wait until the batch is answered
- `--interval <seconds>`: with `--wait`, how often to ask (default 60)
- `--timeout <seconds>`: with `--wait`, how long to wait at most (default 86400)

Exit codes: `0` collected or nothing queued, `2` still pending, `3` errors (also a changed request or record).

### `qajitsu audit verify [ticket]`

Checks the hash chain of run journals, also archived ones. For a live run it also checks the approval records and
rebuilds the input of every model call from its context snapshot and the fragment texts the run kept, naming each
fragment that changed or is missing (REQ-CTX-17/AC4).

- `--run <id>`: run id (default: latest run of the ticket)
- `--all`: every run of the ticket
- `--file <journal>`: verify this journal file instead

Exit codes: `0` every journal intact, `1` a chain is broken or a record or model input differs, `3` errors.

### `qajitsu audit trail <ticket>`

Lists everything that influenced the verdict of a run, with the SHA-256 of every file (REQ-VER-16): the ticket
snapshot, commit and diff, every plan version and its approval, the generated tests, tool versions, container image
digests, the tested environment, raw runner output, evidence, checks, reports, the event journal and the agent
transcript (`journal/agents.jsonl`: every prompt, answer and tool call, masked). Writes `audit/trail.json` and lists
the gaps: a missing file, a hash that does not match, a model call without its stored prompt and answer. The trail is
always recomputed from the files; an edited `trail.json` changes nothing.

- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` the trail is complete, `1` it has gaps, `3` errors.

### `qajitsu audit export <ticket>`

The audit trail of a run as one zip for an external auditor, readable without QAJitsu: the files, `audit/trail.json`,
`SHA256SUMS` (check with `sha256sum -c SHA256SUMS`) and a `README.txt`. Every file is secret-scanned first; a secret
value stops the export. `env/` is never included; Playwright traces stay with the run and are named in the README.

- `--run <id>`: run id (default: latest run of the ticket)
- `--out <file>`: zip to write (default: the project's exports folder)

Exit codes: `0` written from a complete trail, `1` written but the trail has gaps, `3` errors.

### `qajitsu audit certify <ticket>`

Issues the signed certificate of a run without publishing it (REQ-VER-15). The reports are rendered again by code
first, so a hand-edited report is never certified. A run whose audit trail has gaps gets no certificate; neither does a
run whose results, evidence, plan or journal changed after its certificate was issued. A valid certificate of the same
files and key is kept, so its id stays the same. `qj publish` issues the certificate the same way whenever
`certificate.signing_key` is set.

- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` issued (or still valid), `1` no certificate (gaps listed), `3` errors or no signing key.

### `qajitsu audit archive <ticket>`

Keeps a certified run in the configured write-once storage (`archive`, S3 Object Lock, REQ-VER-19), for example after
the storage was unreachable when the run ended. Stores the audit export and the certificate locked until the date the
certificate states, and reads each object back to confirm the lock.

- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` archived, `1` not archived (the reason is printed), `3` errors (no archive configured, no certificate
stating storage).

### `qajitsu audit timestamp <ticket>`

Timestamps the run's certificate at the configured time-stamping authority (`certificate.timestamp.url`, RFC 3161,
REQ-VER-17), for a certificate issued while the TSA was unreachable, or to stamp it again. Only the SHA-256 of the
signed statement is sent; the token is checked before it is kept in `certificate/timestamp.tsr`.

- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` timestamped, `1` not timestamped (the reason is printed), `3` errors (no TSA configured, no
certificate).

### `qajitsu audit keygen`

Creates an Ed25519 signing key. The private key is written with mode 0600 into the project home and never printed; put
it into the secret provider (`certificate.signing_key: secret://...`, PEM or base64 PEM) and delete the file. The
public key goes to `.qa/keys/<id>.pub` to be committed; keep older public keys there after a rotation so the
certificates they signed keep verifying.

Exit codes: `0` created, `3` errors.

### `qajitsu reproduce <path>`

Runs a certified run again and compares (REQ-VER-20). The certificate of the run folder or audit export is checked
first: only a run whose certificate verifies, with no file changed, is reproduced. A new run of the ticket gets the
certified ticket snapshot, the frozen plan byte for byte (the same SHA-256) and the generated tests, and runs them
without any agent; it gets its own certificate. Each case is `same`, `different` or `not reproducible` (BLOCKED or
NOT_RUN now); tool versions and container images that differ from the certificate are named. The comparison is kept in
the new run (`run.json`, `reproduction`); the original run never changes.

- `--env <profile|url>`: environment to run against (default: `environments.default`)
- `--build`: build the application from the code at the certified commits
- `--key <file>`: trusted public key in PEM, repeatable; inside a project `.qa/keys/*.pub` are trusted too

Exit codes: `0` every case the same, `1` a case differs, `2` a case could not be reproduced, `3` errors (no
certificate, a certificate that does not verify).

### `qajitsu verify-report <path>`

Checks the certificate of a run folder or of an audit export zip (REQ-VER-15/AC3): the signature with a trusted public
key, the format, the Merkle root, and every covered file (journals and logs up to the size they had). Lists every
changed or missing file. Works offline, without the run's project.

- `--key <file>`: trusted public key in PEM; repeat for rotated keys. Inside a project `.qa/keys/*.pub` are trusted too.
- `--tsa-ca <file>`: trusted CA certificate of the time-stamping authority (PEM or DER); repeatable. Inside a project
  `.qa/keys/tsa/*.pem` are trusted too. A timestamp token present is checked (REQ-VER-17): a token for another hash,
  a broken signature or a certificate claiming to be issued after its stamp fails the check; an untrusted TSA is
  named.

Exit codes: `0` valid, `1` a file changed or is missing, or the key is not trusted, `3` no certificate or an
unreadable path.

## Observability

### `qajitsu telemetry export <ticket>`

Sends journal events not exported yet as OTLP traces, logs and metrics.

- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` exported, `3` telemetry not configured or the export failed.

### `qajitsu metrics`

Metrics over every run, as Prometheus text or JSON, for dashboards and alerts. Context usage per role and model
(REQ-CTX-18/AC1): `qajitsu_context_input_tokens` by fragment kind, `qajitsu_context_reductions` by action,
`qajitsu_context_calls`, `qajitsu_context_reads`, `qajitsu_context_searches` and `qajitsu_context_cache_hit_ratio`.

- `--format <format>`: `prometheus` (default) or `json`
- `--out <file>`: write to a file atomically, e.g. for the node_exporter textfile collector

Exit codes: `0` written, `3` errors.

### `qajitsu data clean [ticket]`

Removes the test data that crashed or kept runs left in an environment (REQ-EXEC-53/AC2). Every record a case
creates carries the marker `qj-<ticket>-<run>-<case>-a<attempt>` in `test_data.marker_field`; the project's
`test_data.cleanup` request (`DELETE /path?marker={marker}`) or its data hook removes what matches.

- `--run <id>`: only this run of the ticket (default: every run of the ticket)
- `--all`: everything QAJitsu created (marker `qj-`), instead of a ticket
- `--env <profile>`: environment profile from `.qa/envs` (default: `environments.default`)

Exit codes: `0` cleaned, `3` errors.

## CI

### `qajitsu ci detect`

Works out the trigger: a labelled PR/MR, a `/qa` comment, a manual run or a Jira dispatch; writes `$GITHUB_OUTPUT`.

- `--label <name>`: PR/MR label that starts QAJitsu (default: `qa-agent`)
- `--paths <glob...>`: only when a changed file matches one of these globs
- `--format <format>`: `json` (default) or `env` (shell-safe export lines)

Exit codes: `0` detected (also "nothing to do"; read the output), `3` errors.

### `qajitsu ci comment <ticket>`

Posts the plan or the results to the PR/MR as one updatable comment and sets the status check.

- `--change <url>`: the PR/MR (required)
- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` posted, `3` errors.

### `qajitsu ci publish-plan <ticket>`

Posts the latest plan version to the Jira ticket as one updatable comment.

- `--run <id>`: run id (default: latest run of the ticket)

Exit codes: `0` posted, `3` errors.
