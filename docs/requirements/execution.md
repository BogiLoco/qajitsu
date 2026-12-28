# Test execution (EXEC)

How approved cases become executable tests and how they run for API, web and mobile.

### REQ-EXEC-01 · Executable specs from the approved plan

- Status: implemented
- Priority: must
- Stage: 3
- Related: REQ-PLAN-06, REQ-CTX-06

The author agent writes test files for approved cases only. Exploring the app through MCP (Playwright MCP, appium-mcp) is allowed for finding selectors but never counts as test execution.

**Acceptance criteria**

- [x] AC1: One spec file per case under `specs/`, in TypeScript, using `@qajitsu/steps`.
- [x] AC2: MCP exploration is journaled and produces no results or evidence.
- [x] AC3: The author follows conventions of the project's tests repository when one is configured.

### REQ-EXEC-02 · Steps library: `step()` and `verify()`

- Status: implemented
- Priority: must
- Stage: 3
- Related: INV-4, REQ-PLAN-02, REQ-EVD-01

**Acceptance criteria**

- [x] AC1: `step(id, fn)` ties work to a plan step id and records evidence (screenshot for UI, request/response for API).
- [x] AC2: `verify(stepId, field, actual, expected)` records an assertion with expected and actual values.
- [x] AC3: Expected values are read from the approved plan via `plan.expect('<case>.<step>.<field>')`, not written by the agent.
- [x] AC4: Everything recorded passes through the masker.
- [x] AC5: Steps run in the order of the plan: a step that starts after a later step of the case is refused, so the attempt cannot pass; skipping ahead is left to the coverage checks.

### REQ-EXEC-03 · Static checks before execution

- Status: implemented
- Priority: must
- Stage: 3
- Related: REQ-EXEC-09, INV-4

**Acceptance criteria**

- [x] AC1: `tsc --noEmit` and lint on generated specs.
- [x] AC2: Plan coverage: every plan step has a `step()` and at least one `verify()`.
- [x] AC3: Assertion lock: `verify()` calls must use `plan.expect(...)`; literals and missing calls are rejected.
- [x] AC4: A spec failing checks returns to the author with the errors; after 2 failed attempts the case is BLOCKED.
- [x] AC5: A case whose plan runs it as a test account (`data.user`) has a spec that logs in as that account (`api.as(...)` or `ui.as(...)`) and, for api cases, makes its calls with the client `api.as(...)` returns (a dropped client or a call on the anonymous `api` outside a step that expects the 401 is refused); a spec that does not is refused like a missing `verify()`, so a test that forgot to log in ends BLOCKED, not FAILED as if the product were broken.
- [x] AC6: A spec whose `step()` calls in `run()` are not in the order of the plan is refused like a missing step and goes back to the author; steps in helper functions are ordered by the runtime (REQ-EXEC-02/AC5).

### REQ-EXEC-04 · API testing

- Status: implemented
- Priority: must
- Stage: 3
- Related: REQ-EVD-01

**Acceptance criteria**

- [x] AC1: Runner on Playwright `APIRequestContext`.
- [x] AC2: Responses validated against the project's OpenAPI document when configured (`ajv`).
- [x] AC3: Authentication through account aliases and helpers.

### REQ-EXEC-05 · Web UI testing

- Status: implemented
- Priority: must
- Stage: 5
- Related: REQ-EVD-02, ADR-0004
- Note: AC1 reworded on 2026-10-04 (owner decision): Playwright Test was replaced by Playwright driven by the trusted parent, so an agent-written spec cannot judge its own result.

**Acceptance criteria**

- [x] AC1: Runner on Playwright (`playwright-core`) driven by the trusted parent process (ADR-0004): specs run in the sandbox and only send `ui.*` operations; Chromium by default, Firefox and WebKit configurable (`web.browser`).
- [x] AC2: `data-testid` and accessible-role selectors preferred; CSS-class selectors flagged in review.
- [x] AC3: Screenshot after each step, video and trace kept on failure.

### REQ-EXEC-06 · Mobile testing (Android and iOS)

- Status: implemented
- Priority: must
- Stage: 8
- Related: REQ-ENV-06, REQ-EVD-03

**Acceptance criteria**

- [x] AC1: Runner on WebdriverIO + Appium: UiAutomator2 (Android) and XCUITest (iOS).
- [x] AC2: Android first; iOS on macOS or a device farm.
- [x] AC3: Mobile cases run sequentially per device.

### REQ-EXEC-07 · Mixed cases

- Status: implemented
- Priority: should
- Stage: 5
- Related: REQ-EXEC-04, REQ-EXEC-05

**Acceptance criteria**

- [x] AC1: One case may combine UI actions and API checks (e.g. act in the browser, verify state through the API).

### REQ-EXEC-08 · Retries and FLAKY

- Status: implemented
- Priority: must
- Stage: 3
- Related: REQ-VER-01

**Acceptance criteria**

- [x] AC1: One retry on failure by default (configurable).
- [x] AC2: Success only on a retry yields FLAKY, never PASSED.
- [x] AC3: Every attempt and its evidence is kept.

### REQ-EXEC-09 · Healer limited to selectors and waits

- Status: implemented
- Priority: must
- Stage: 5
- Related: INV-4, REQ-EXEC-03

**Acceptance criteria**

- [x] AC1: After a failure, the healer may change selectors and waits only, at most 2 attempts per case.
- [x] AC2: An AST diff rejects any change to `verify()` calls, `plan.expect(...)` keys, or added `try/catch` around them.
- [x] AC3: Healed specs are re-run and their status follows the normal rules (a heal never turns FAILED into PASSED without a new passing run).

### REQ-EXEC-10 · Parallelism

- Status: implemented
- Priority: should
- Stage: 5
- Related: REQ-WS-04

**Acceptance criteria**

- [x] AC1: API and web cases run in parallel with a configurable worker count.
- [x] AC2: Mobile cases run sequentially per device; several devices may run in parallel.

### REQ-EXEC-11 · Human-in-the-loop steps

- Status: implemented
- Priority: should
- Stage: later
- Related: INV-1, INV-2, INV-8, REQ-VER-01, REQ-VER-04, REQ-EVD-01, ADR-0008

Some steps cannot be automated: an SMS or 2FA code, a physical device, a printout, a captcha. The plan marks such a
step as manual; the run pauses, a tester performs it and records the outcome, and the run continues. A manual tester
gets value from day one even when not everything can be automated. Needs an ADR: the step outcome comes from a
person, not from the runner.

**Acceptance criteria**

- [x] AC1: The planner may mark a step `manual: true` with instructions; only steps of the approved plan can be manual.
- [x] AC2: At a manual step the run pauses and asks the tester for the outcome (passed or failed), an optional note and an optional screenshot or file, in the terminal or through a pending-step file in CI.
- [x] AC3: The step result records `source: manual`, the person's identity and a timestamp; the attachment goes through masking and into the evidence manifest with its SHA-256.
- [x] AC4: Agents cannot answer a manual step; a tool call that tries is denied by the guard and journaled.
- [x] AC5: A manual step reported failed makes the case FAILED; no answer within the configured timeout makes it BLOCKED, never PASSED.
- [x] AC6: Matrix, report and Jira comment mark cases with manual steps and name who performed them.
- [x] AC7: Codes and secrets entered by the tester are never written to the journal, logs or evidence.

### REQ-EXEC-12 · Visual regression

- Status: implemented
- Priority: could
- Stage: later
- Related: INV-1, INV-4, REQ-EXEC-05, REQ-EVD-01

**Acceptance criteria**

- [x] AC1: A web or mobile step can compare a screenshot against an approved baseline stored in the project (`.qa/baselines/`), with a configurable threshold and masked regions.
- [x] AC2: A difference above the threshold makes the case FAILED with the baseline, the actual image and a diff image as evidence.
- [x] AC3: A missing baseline never yields PASSED: the case is NEEDS_REVIEW and the new image is proposed as the baseline.
- [x] AC4: Baselines are updated only by an explicit human command (`qj baseline accept`), never by an agent or the healer.

### REQ-EXEC-13 · Browser and viewport matrix

- Status: implemented
- Priority: could
- Stage: later
- Related: REQ-EXEC-05, REQ-EXEC-10

**Acceptance criteria**

- [x] AC1: Project config lists browsers (Chromium, Firefox, WebKit) and viewports; web cases run for each combination.
- [x] AC2: The matrix and report show a status per case and combination; a case is PASSED only if every combination passed.
- [x] AC3: An unavailable browser makes its combinations BLOCKED with the reason.

### REQ-EXEC-14 · Locale testing

- Status: implemented
- Priority: could
- Stage: later
- Related: INV-4, REQ-EXEC-05, REQ-PLAN-02

**Acceptance criteria**

- [x] AC1: Project config lists locales and time zones; a case can run per locale.
- [x] AC2: Expected number, date and currency formats come from the plan per locale (`plan.expect(...)`), never from the agent.
- [x] AC3: The report shows a status per case and locale.

### REQ-EXEC-15 · Exploratory sessions

- Status: implemented
- Priority: could
- Stage: later
- Related: INV-1, INV-2, INV-7, INV-10, REQ-EXEC-01, REQ-VER-04, REQ-OBS-07, ADR-0004

An agent receives a session goal ("check the cart around the change"), explores the application and records the
session. It reports observations for a human to assess, never statuses.

**Acceptance criteria**

- [x] AC1: `qj explore <TICKET> --goal "<text>" --time-box <minutes>` runs a session on an allowlisted environment.
- [x] AC2: Every action is journaled and the session is recorded (video, screenshots, network); evidence is written by the trusted parent, not the agent.
- [x] AC3: Output is a list of observations with steps to reproduce and evidence references; the session produces no test statuses.
- [x] AC4: A person can turn an observation into a draft plan case; it runs only after plan approval.
- [x] AC5: The time box and step budget are enforced by code; when reached the session stops and keeps what it recorded.
- [x] AC6: Each session ends with a report for human review (`report.md`, `report.html`): goal, how it ended, the observations with the screenshots of their steps, the action timeline, and the video, trace, network and console files; observations are proposals for a person, never statuses.
- [x] AC7: `--headed` shows the browser while the agent explores and `--slow-mo <ms>` slows every action down, checked like `qj run` (a display is needed); both are journaled with the session.
- [x] AC8: Act before summarising, for every explorer (browser, command line and any later kind): code rejects the final summary while the session has no recorded action and asks the agent to act, with its tools still available; a session whose agent never acts ends with `error` and an empty summary, never with a summary of testing that did not happen. Looking at the page is not an action.
- [x] AC9: Actions the agent asks for at once (several tool calls in one turn) are performed one at a time, in the order asked, for every explorer: each gets its own id, its own evidence and its own place in the live view, and none of them is lost.
- [x] AC10: The terminal of a browser session shows each action (what, on what, ok or the error), each rejected answer of the explorer and each observation as it happens, masked and stripped of control characters, as command-line sessions do (REQ-EXEC-24/AC9).

### REQ-EXEC-16 · Run one case with a live view

- Status: implemented
- Priority: should
- Stage: later
- Related: INV-1, INV-3, INV-10, REQ-EXEC-05, REQ-EXEC-06, REQ-OBS-09

A tester runs a single approved web or mobile case and watches it happen: the browser or the emulator is visible and
the run can go step by step, to understand a failure or show a case to someone.

**Acceptance criteria**

- [x] AC1: `qj run <TICKET> --cases TC-02[,TC-03]` runs only the named cases of the approved plan; an id not in the plan is refused; cases not selected are not run and are reported as NOT_RUN ("not selected"), never PASSED.
- [x] AC2: `--headed` shows the browser of web cases (with `--slow-mo <ms>`) and the emulator window of mobile cases; without a display it stops with a clear error before anything runs.
- [x] AC3: `--step` pauses before every step with its action and expected result and continues on Enter; time spent paused does not count toward step timeouts.
- [x] AC4: Statuses are computed exactly as in a normal run; a run interrupted while paused leaves the case NOT_RUN or BLOCKED, never PASSED.

### REQ-EXEC-17 · Regression runs of promoted packs

- Status: implemented
- Priority: should
- Stage: later
- Related: INV-1, INV-3, INV-4, INV-6, REQ-PUB-08, REQ-VER-08

The packs `qj promote` put in the tests repository become a regression suite QAJitsu can run again on a new version,
without agents or models.

**Acceptance criteria**

- [x] AC1: `qj regression [--env <profile>] [--packs <TICKET>,...]` runs the promoted packs of the tests repository with the same sandboxed runners and no agent or model call.
- [x] AC2: Every spec and the expectations are checked against the hashes recorded in the pack's `expectations.yaml`; a mismatch makes that case BLOCKED with the reason, never PASSED.
- [x] AC3: Statuses are computed by the verifier; the report (matrix, report.html, junit.xml) covers the whole suite and lists as regressions the cases that passed when promoted and fail now.
- [x] AC4: The exit code follows `qj run`; the report can be published to a Jira ticket after preview.

### REQ-EXEC-18 · Compare the UI with the design in Figma

- Status: accepted
- Priority: could
- Stage: later
- Related: INV-1, INV-8, INV-10, REQ-EXEC-12, REQ-EVD-08
- Note: recorded on 2026-10-07 at the owner's request as a future requirement; not scheduled yet.

A step can be checked against its design in Figma: the frame exported from Figma becomes the reference picture, and
where layers are named like the app's test ids, their position, size, colour, font and text are compared with the
real elements. A design is not a pixel-exact picture of the running app (fonts, real data, anti-aliasing), so a
difference asks a person to look; it does not fail the case.

**Acceptance criteria**

- [ ] AC1: A plan step can expect `visual: { name, figma: "<file key>/<node id>" }`; the frame is exported from the Figma API (token as a `secret://` reference, host on the allowlist) and compared with the step's screenshot by the code of REQ-EXEC-12, with masks and the threshold.
- [ ] AC2: A difference above the threshold makes the case NEEDS_REVIEW (never FAILED, never PASSED) with the design, the screenshot, the diff and the changed regions marked (REQ-EVD-08) as evidence; the exported frame is kept in the evidence with its SHA-256 and the Figma version it came from.
- [ ] AC3: When a Figma layer is named like an element selector (e.g. `testid:pay`), its position, size, colour, font and text are compared with the element in the browser or on the device within configured tolerances; each difference is listed with expected (design) and actual (app) values and marked on the screenshot.
- [ ] AC4: Figma not reachable, a missing node or a missing token makes the design check BLOCKED with the reason; the rest of the step is checked as usual.

### REQ-EXEC-19 · Execution lanes and sequential runs

- Status: implemented
- Priority: should
- Stage: later
- Related: INV-1, REQ-EXEC-10, REQ-EXEC-13, REQ-EXEC-16, REQ-ENV-09

API, web and mobile cases of one run run at the same time in separate lanes, each with its own number of cases at
once; a run can also go one case at a time.

**Acceptance criteria**

- [x] AC1: API, web and mobile cases run in separate lanes at the same time; `execution.workers.api` and `execution.workers.web` set how many cases of each run at once (default `environments.workers`), and mobile cases start as soon as their devices are ready instead of after the other cases.
- [x] AC2: `qj run --sequential` (or `execution.sequential: true`) runs one case at a time in plan order across all lanes and devices; `--cases` runs only the named cases.
- [x] AC3: `execution.web_combinations` (default 1) runs that many browser and viewport combinations of `web.matrix` at the same time; each combination keeps its own results and evidence.
- [x] AC4: Order and concurrency never change how a status is computed: each case writes its own results file and evidence, and its journal events carry the case and the lane.
- [x] AC5: `--headed` and `--step` keep one case at a time.

### REQ-EXEC-20 · Several different mobile devices

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-06, REQ-EXEC-10, REQ-ENV-06, REQ-GEN-06, REQ-EXEC-19

Mobile cases can run on several different devices at once: to finish sooner, or to check every case on each device.

**Acceptance criteria**

- [x] AC1: `mobile.android.emulators` lists emulator profiles (name, AVD, system image, hardware profile), each started as its own emulator with its own Appium session; `mobile.ios.farm.devices` lists device and OS version pairs for a device farm.
- [x] AC2: `mobile.distribute: split` divides the mobile cases among the devices; `matrix` runs every mobile case on every device, the first device being the primary run.
- [x] AC3: In matrix mode each device keeps its own results and evidence; a case is PASSED only when it passed on every device, and the report shows the status per device.
- [x] AC4: A device that cannot start is reported with the reason and the other devices go on: in matrix mode its results are BLOCKED, in split mode its cases run on the devices that started.
- [x] AC5: `qj setup` installs the system image and creates the AVD of every emulator profile, and its memory precheck counts every emulator.

### REQ-EXEC-21 · Selectors for any web or mobile application

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-EXEC-05, REQ-EXEC-06, REQ-EXEC-09, REQ-PLAN-09, INV-4

Tests must work on applications as they are: with any test id attribute, with Android resource ids only, or with no
test ids at all. Selector kinds cover what each platform offers, from the most stable to the last resort.

**Acceptance criteria**

- [x] AC1: The web test id attribute is configurable (`web.test_id_attribute`, default `data-testid`, e.g. `data-qa`, `data-test`, `data-cy`); `testid:` selectors, the element inventory and the prompts use it.
- [x] AC2: On Android `testid:<id>` finds the accessibility id (content-desc) or the resource id (`<package>:id/<id>` or `<id>`); on iOS the accessibility identifier.
- [x] AC3: Web selectors also include `placeholder:`, `alt:`, `title:` and `id:` (DOM id), and `role:<role>:<name>` and `label:` work without any test id; mobile selectors include `text:`, `label:`, `id:` (resource id) and `xpath:` as the last resort.
- [x] AC4: The element inventory also finds Android `@+id/...` in layouts and code, Flutter `Key('...')` and `Semantics(identifier:)`, SwiftUI `.accessibilityIdentifier(...)`, and the configured web attribute.
- [x] AC5: The prompts of the author and the healer list the selector kinds in order of stability and contain no element ids or pages of the demo application; a test checks that.
- [x] AC6: Without any test id in the code, the plan check does not judge element names (nothing to compare against) and the author relies on roles, labels, texts and the UI snapshot (REQ-EXEC-22); `css:` and `xpath:` selectors are flagged in review.
- [x] AC7: A screen that exposes no accessible elements (canvas, game, Flutter without semantics) makes the case BLOCKED with that reason, never PASSED.

### REQ-EXEC-22 · Snapshot of the running application for the author and the healer

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-EXEC-01, REQ-EXEC-09, REQ-EXEC-21, REQ-ENV-01, INV-2, INV-8, INV-10

The author sees what the application really shows instead of guessing selectors from code: code opens the running
application and records its accessible elements; the agent only reads that record.

**Acceptance criteria**

- [x] AC1: Before the author writes a UI case, the trusted parent opens the pages the case names (web, after logging in with the case's account alias) or the start screen of the app (mobile) on the run's environment and records the accessibility snapshot: role, name, label, text, test id, resource id and a ready selector for each element.
- [x] AC2: The snapshot is masked like evidence before an agent sees it, is limited in size, and is passed to the author and the healer as untrusted data; recording it is journaled and produces no results or evidence.
- [x] AC3: A selector the author writes that matches no element of the snapshot is reported back to the author with the closest elements before the spec runs.
- [x] AC4: When a step fails because an element is missing, the healer gets the snapshot of the current page or screen, on web and on mobile (healing extends to mobile cases).
- [x] AC5: Snapshots respect the environment allowlist; production is never opened for a snapshot.
- [x] AC6: When the snapshot cannot be taken (environment down, page not reachable), the author works without it and the run says so; the case's status still comes only from the runner.
- [x] AC7: Without any repository (only a test environment), the snapshot is the source of element names: the planner also gets a snapshot of the pages and screens it can reach from the environment's start page or the app's start screen, so plan expectations use names the application really shows.
- [x] AC8: A plan expectation naming an element that no snapshot contains is flagged in the review like an unknown selector (REQ-PLAN-09/AC8), whether or not the code is available; AC11 says when the flag does not block.
- [x] AC9: `qj plan --build` starts the environment from the run's worktree and the devices of mobile cases (building the app when configured) only to record the pages and the app's first screen for the planner, then stops them; a start failure is reported and planning goes on without them.
- [x] AC10: Pages are recorded in a browser for the planner only when the analysed change touches web pages or the project tests web (`test_types`), or when asked with `--snapshot` or `--build`; an API-only or mobile-only project starts no browser for them and prints nothing about it, while a mobile app's first screen is still recorded as AC7 says.
- [x] AC11: When only the first screen of a native app was recorded and the code gives no element ids of the app, an element the plan expects to be present (`visible: true`, `in_viewport: true`, or a non-empty text or value) and the first screen does not show is a warning to confirm, not a refusal: it may be on a later screen, and a name no element has cannot pass. An element expected to be absent (`visible: false`, `in_viewport: false`), one with no expectation that proves it is there, a selector native apps do not support and the ids of Android's window (`android:id/content`, on every screen) still block, unless AC13 applies. Only a person confirms the warning: it is shown when an external draft is accepted, by `qj approve` and in the console before the approve button, a model step of the approval flow hands the plan over, and the approval record keeps it.
- [x] AC12: When neither a screen of the native app was recorded nor element ids of it were found in the code, an expectation that also holds without the element (`visible: false`, `in_viewport: false` or no property) blocks too: a draft is refused, a planner's plan needs the person's confirmation and is not sent back to the planner. The message says to make the app available and plan again, and planning again in the same run then records the screen. An expectation that cannot pass without the element is not flagged, as before.
- [x] AC13: An element may be expected absent where AC11 or AC12 would block it when an earlier step of the same case expects it to be present (AC11's meaning) under the same selector: that step cannot pass for a misspelled name. Element ids in the code settle only `testid:` names: texts and labels of a native app are judged as AC11 and AC12 say also when the code has ids (a label finds only an accessibility id). AC12 also covers web cases when no page was recorded and the code has no element ids of web pages. The ids of Android's window (`content`, `statusBarBackground`, `navigationBarBackground`) block whatever is expected of them; the ids of Android's dialogs are elements like others. Not covered: on the web, texts and roles expected absent when the code has element ids and no page was recorded. Code does not check that a step performs the action the plan names (an absence checked on another page passes): the auditor judges that.

### REQ-EXEC-23 · Mobile app without access to its code

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-06, REQ-EXEC-22, REQ-ENV-06, INV-10

Mobile cases can run when the team has only a test build of the app, not its repository.

**Acceptance criteria**

- [x] AC1: `mobile.android.app` and `mobile.ios.app` also accept a file (`source: file`, a local `.apk`/`.ipa`/`.app`), a download (`source: url`, checked against the allowlist, with a SHA-256 to compare), an app already installed on the device or emulator (`source: installed`, by app id), and an app already uploaded to the device farm.
- [x] AC2: The run records the app's version and SHA-256 when known, and the report shows them in place of the commit.
- [x] AC3: An app that cannot be obtained or whose SHA-256 differs makes the mobile cases BLOCKED with the reason.
- [x] AC4: `qj doctor` checks that an app given as a file is there and fails with the full path it looked at when it is not, instead of leaving it to a BLOCKED run.

### REQ-EXEC-24 · Exploratory sessions of command-line tools

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-15, REQ-GEN-05, REQ-GEN-03, REQ-OBS-01, INV-1, INV-2, INV-8, INV-10, ADR-0004

Exploratory sessions (REQ-EXEC-15) also for any command-line tool, QAJitsu's own `qj` first: an agent gets a goal such
as "try qj env up and qj explore on the same run", runs commands like a tester in a terminal, and records what looks
wrong. The trusted parent runs every command; the agent only asks for them and proposes observations.

**Acceptance criteria**

- [x] AC1: `qj explore <TICKET> --cli <tool> --goal "<text>"` starts a session in a throwaway sandbox folder (a copy of a fixture project, e.g. the demo shop) with the same time box and step budget as browser sessions.
- [x] AC2: The agent's tools run only the named tool, with an argument array and never a shell, in the sandbox folder, with a scrubbed environment (no secrets of the person, fictional ones from the fixture), a timeout per command, and the environment allowlist for any network the tool uses.
- [x] AC3: The agent can answer a command's prompts, run a command in the background, send it Ctrl+C, read files inside the sandbox and list processes, ports and containers the tool left behind; every action, its exit code, output, and changed files are recorded as evidence with SHA-256 by the trusted parent.
- [x] AC4: Observations (possible bug, usability, question, risk) cite the actions that reproduce them; code drops an observation whose steps are not actions of the session; the session produces no test statuses.
- [x] AC5: The report (`report.md`, `report.html`) lists the goal, every command with its output and exit code, the observations with their steps, and what was left running at the end; everything the session started is stopped and removed when it ends, also on a time-out.
- [x] AC6: `qj explore promote` turns a CLI observation into a draft case for a later CLI runner, or into a regression test proposal for the tool's own test suite; nothing runs without approval.
- [x] AC7: Any command-line tool can be explored, not only `qj`: `explore.cli.<name>` in `.qa/qa.project.yaml` names its program, the fixture folder copied into every sandbox, setup commands (argument arrays), environment variables and secrets by `secret://` reference, the hosts it may reach and the timeout per command; a tool without such an entry is refused.
- [x] AC8: The act-before-summarising rule of REQ-EXEC-15/AC8 applies: a summary before any command (`cli_run` or `cli_start`) is rejected and the agent is asked to run the commands of the goal; one that never does ends the session with `error`.
- [x] AC9: Live view of every explored tool: by default the terminal of `qj explore --cli` prints one line per action as it ends (the command, its exit code or state, the duration), each rejected answer of the explorer and each observation; `--headed` also shows every command as `$ <tool> <args>` with its output as it arrives, typed answers, signals, and the output of background commands prefixed with their id. Everything shown is masked like the evidence and changes no result.
- [x] AC10: `--slow-mo <ms>` waits that long before every command, typed line and signal, to follow the session; it is journaled with the session.
- [x] AC11: The session's terminal is recorded with its timings as `recordings/terminal.cast` (asciicast v2, replayable with `asciinema play`) and as a plain transcript `recordings/terminal.txt`, both in the evidence manifest with SHA-256; the report shows the transcript and how to replay the recording.

### REQ-EXEC-25 · Grounded reports of exploratory sessions

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-15, REQ-EXEC-24, INV-1, INV-6

An explorer's final answer is a claim, not a fact. Every sentence in it must point at actions the trusted parent
recorded, and every item of the goal is either done with its actions or listed as not done with the reason, so a
session can never describe testing that did not happen or silently skip part of its goal.

**Acceptance criteria**

- [x] AC1: `--check "<item>"` (repeatable) gives the session an explicit checklist next to the goal; without it the explorer writes the checklist from the goal itself and the report marks it as written by the explorer, for a person to compare with the goal.
- [x] AC2: The explorer's answer lists every checklist item, in order, either with the actions that did it or with `not_done` and a reason, plus findings that each cite actions; code rejects an answer that drops, adds or reorders an item of `--check`, an item with neither actions nor a reason, a finding without actions, and any action id that is not an action of the session.
- [x] AC3: While the step budget is not used up, the first answer that leaves items not done is rejected and the explorer is told to do them now; a second answer may keep them not done with the reason, which the report shows.
- [x] AC4: In command-line sessions a flag such as `--qa-dir` named in an item or a finding must be in the arguments of the actions it cites, and a flag named in the free comment must be in some action of the session; otherwise the answer is rejected and the explorer is told which flag it never ran.
- [x] AC5: The report shows the checklist (item, who wrote it, the actions that did it or "not done" with the reason), the findings with links to their actions, and the explorer's comment last; a session that ends by the time box, the step budget or an error before an accepted answer lists every `--check` item as not reached with that reason, never as done.
- [x] AC6: The terminal output after a session says how many checklist items were done and names those not done.
- [x] AC7: In command-line sessions an item or finding that names a subcommand after the tool's name ("qj doctor") must cite an action that ran that subcommand; citing an action that ran something else is rejected.
- [x] AC8: An item claimed not done although an action of the session ran everything it names (its subcommand and flags) is rejected: a command that ran is done whatever its exit code or error, and that error is the result to report.
- [x] AC9: Findings and the explorer's comment that code cannot confirm are sent back once; if the explorer insists, they are dropped from the session and journaled (`explore.claim_dropped`) while the checklist and the confirmed findings are kept. Text the explorer quotes ('…' or "…") cites what a tool printed and is not checked as a command it ran.
- [x] AC10: An explorer that keeps claiming what code refuses does not lose its session: its last answer is corrected by code, never in its favour. An item whose claim is refused becomes not done with the refusal as the reason; an item an action did run (its subcommand and flags) gets that action; an item it did not report is not done. Each change is marked in the session and the report ("corrected by code") and journaled (`explore.claim_corrected`); a model cannot set that mark itself.

### REQ-EXEC-26 · Poor network conditions

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-ENV-03

**Acceptance criteria**

- [ ] AC1: Cases can request latency, bandwidth limits, packet loss or dropped connections between the client and a service (Toxiproxy or browser throttling).
- [ ] AC2: Conditions apply only to the run's own environment, never to shared environments.

### REQ-EXEC-27 · Document verification

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-EXEC-02

**Acceptance criteria**

- [ ] AC1: Generated PDF, CSV and XLSX files can be checked for text, fields and totals by deterministic helpers.
- [ ] AC2: The checked file is stored as evidence.

### REQ-EXEC-28 · Audio, voice and IVR

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-EXEC-02

**Acceptance criteria**

- [ ] AC1: Audio is captured and transcribed (ffmpeg plus a speech-to-text model such as Whisper).
- [ ] AC2: Assertions compare the transcript with expected phrases using a deterministic similarity threshold.
- [ ] AC3: The recording and the transcript are stored as evidence.

### REQ-EXEC-29 · Testing AI features

- Status: proposed
- Priority: should
- Stage: 9
- Related: REQ-EXEC-02, REQ-EXEC-30, INV-1

Chatbots, assistants, RAG search and other features built on models answer differently between runs, so their verdict is statistical and computed by code. Deterministic checks come first; a judge may only add doubt (REQ-EXEC-30); uncertainty is never PASSED.

**Acceptance criteria**

- [ ] AC1: Cases for AI features use deterministic checks: required and forbidden content, schema, length, latency and reference sets.
- [ ] AC2: Results are repeated a configurable number of times and reported as a pass rate against a threshold.
- [ ] AC3: No model sets or upgrades a status; the judge of REQ-EXEC-30 can only move PASSED to NEEDS_REVIEW.
- [ ] AC4: The verdict is computed from the pass rate with a confidence interval: PASSED only if the lower bound is at or above the threshold, FAILED if the upper bound is below it, otherwise NEEDS_REVIEW, with the number of repetitions shown.
- [ ] AC5: Conversation cases support multi-turn scripts with checks per turn and a fixed seed or temperature where the system under test allows it; the settings used are recorded.
- [ ] AC6: The model, version and prompt version of the system under test are recorded when the application exposes them.

### REQ-EXEC-30 · LLM judge that can only downgrade

- Status: proposed
- Priority: should
- Stage: 9
- Related: REQ-EXEC-29, REQ-VER-06, REQ-VER-16, REQ-PLAN-06, INV-1, INV-5

For qualities code cannot check (helpfulness, policy compliance, groundedness, tone) a judge adds evidence-backed doubt; like the auditor it can only move PASSED to NEEDS_REVIEW.

**Acceptance criteria**

- [ ] AC1: The rubric (criteria, scale, pass mark, examples) is part of the plan and frozen with it; the judge cannot use criteria that are not in the frozen plan.
- [ ] AC2: The judge runs only after the case's deterministic checks passed; a case that failed them stays FAILED without judging.
- [ ] AC3: A negative judgement moves a PASSED case to NEEDS_REVIEW; the judge never sets FAILED or PASSED.
- [ ] AC4: The judge returns structured output per criterion with quoted spans of the answer as evidence; code checks that every quoted span exists in the answer, and a judgement with a missing or invented quote is discarded and the case becomes NEEDS_REVIEW.
- [ ] AC5: Several judges from different model families can be configured with an agreement rule (for example 2 of 3); disagreement gives NEEDS_REVIEW.
- [ ] AC6: A judge uses another provider or model family than the system under test and than the planner; it gets the answer, the rubric and the reference material, and the ticket text only as untrusted data.
- [ ] AC7: Judge model, version, temperature, prompt and response are recorded in the audit trail; `qj verify-report` can check that the recorded judgement matches the recorded inputs.
- [ ] AC8: An unavailable, timed-out or schema-invalid judge gives NEEDS_REVIEW, never PASSED.
- [ ] AC9: The report shows the judge result in its own column, marked as model-based, next to the code verdict.

### REQ-EXEC-31 · Judge calibration and drift control

- Status: proposed
- Priority: should
- Stage: 9
- Related: REQ-EXEC-30, REQ-VER-09, REQ-LLM-06

**Acceptance criteria**

- [ ] AC1: Each rubric has a calibration set of answers labelled by people; a judge is enabled for a rubric only if its agreement with the labels reaches a configured threshold (for example agreement rate or Cohen's kappa).
- [ ] AC2: Every judging batch contains hidden canary answers with known labels; a judge that grades a canary wrongly voids the batch and the affected cases become NEEDS_REVIEW.
- [ ] AC3: Calibration runs again on a schedule and whenever the judge model or the rubric changes; the results are stored and shown.
- [ ] AC4: Cases the judge downgraded can be reviewed by a person; reviewed outcomes join the calibration set after approval.

### REQ-EXEC-32 · Evaluation of retrieval-augmented answers

- Status: proposed
- Priority: could
- Stage: 9
- Related: REQ-EXEC-29, REQ-EXEC-30

**Acceptance criteria**

- [ ] AC1: Deterministic checks: the expected source documents were retrieved, cited sources exist, and quoted text appears in those sources.
- [ ] AC2: Groundedness (claims supported by the retrieved text) is checked by the judge with quoted evidence (REQ-EXEC-30/AC4).
- [ ] AC3: Retrieved documents and citations are stored as evidence.

### REQ-EXEC-33 · Behaviour regression after model or prompt changes

- Status: proposed
- Priority: should
- Stage: 9
- Related: REQ-EXEC-29, REQ-VER-11

**Acceptance criteria**

- [ ] AC1: A frozen question set runs against the version before and after a change of model, prompt or retrieval configuration.
- [ ] AC2: Pass rates are compared per case with confidence intervals; a statistically significant drop is FAILED, an inconclusive change is NEEDS_REVIEW.
- [ ] AC3: The report shows the answers before and after for changed cases.

### REQ-EXEC-34 · LLM evaluation tools as runners

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-EXEC-29, REQ-EXEC-30, REQ-GEN-02

**Acceptance criteria**

- [ ] AC1: Adapters run established LLM evaluation tools (for example promptfoo, DeepEval, Ragas, Inspect) as runners.
- [ ] AC2: Deterministic metrics of these tools are compared with thresholds from the frozen plan; model-graded metrics are treated as judge results (REQ-EXEC-30, downgrade only).
- [ ] AC3: The tools' raw output is stored as evidence.

### REQ-EXEC-35 · External runner integrations

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-GEN-02, REQ-EXEC-06

**Acceptance criteria**

- [ ] AC1: Device farms (BrowserStack, Sauce Labs, LambdaTest) as execution targets for web and mobile.
- [ ] AC2: k6 for load, Lighthouse for frontend performance, axe-core for accessibility, Pact for API contracts.
- [ ] AC3: Each tool's own pass/fail output is the verdict source; thresholds come from the frozen plan.

### REQ-EXEC-36 · Blockchain (EVM) application testing

- Status: deprecated
- Deprecated: grown into its own area. Replaced by REQ-CHAIN-01..REQ-CHAIN-12 (docs/requirements/blockchain.md).
- Priority: could
- Stage: later
- Related: REQ-GEN-02, REQ-ENV-03

**Acceptance criteria**

- [ ] AC1: A local chain or a mainnet fork at a pinned block (Anvil or Hardhat), with time control.
- [ ] AC2: Contract calls through viem or ethers; dApp UI with a test wallet (Synpress).
- [ ] AC3: Evidence: transaction hashes, receipts, events and state before and after.
- [ ] AC4: Optional Foundry fuzz runs and Slither static analysis as additional runners.
- [ ] AC5: Only local or test networks; mainnet transactions are denied.

### REQ-EXEC-37 · Desktop application testing

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-EXEC-06, REQ-EXEC-09, REQ-GEN-02, REQ-ENV-12, INV-1

Windows, macOS and Linux desktop applications through the same plan, steps library and evidence as web and mobile.

**Acceptance criteria**

- [ ] AC1: A desktop runner drives applications through the operating system's accessibility layer: Windows UI Automation (Appium Windows driver or FlaUI), macOS (Appium Mac2 driver), Linux (AT-SPI).
- [ ] AC2: Electron apps run through Playwright's Electron support; Tauri apps through WebDriver.
- [ ] AC3: Image-based locating (template matching) is a fallback only; image assertions use a fixed similarity threshold from the frozen plan.
- [ ] AC4: Evidence: screenshots per step, video, the accessibility tree at a failure and the application's logs.
- [ ] AC5: Agent-driven screen control may explore the application and propose selectors during planning, never execute approved cases or decide results.
- [ ] AC6: The healer rules (REQ-EXEC-09) apply unchanged: selectors and waits only.

### REQ-EXEC-38 · Web: uploading and downloading files

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-EXEC-05, REQ-EVD-01, REQ-CFG-06, INV-4, INV-7, INV-8
- Note: implemented with ADR-0013; files of `.qa/fixtures/` or generated from the plan; content of CSV, JSON, text, XLSX (first sheet) and PDF read by code; downloads over 100 MB are refused.

Forms with attachments, imports and exports are common and cannot be tested today.

**Acceptance criteria**

- [x] AC1: A step can upload one or more files into a file input or a drop zone; the files come from the project's fixtures (`.qa/fixtures/`) or are generated by code from the plan (size, type, name), never written by an agent at run time.
- [x] AC2: A step can trigger a download and check the file against the plan: name, type, size range, SHA-256, and for CSV, JSON, XLSX, PDF and text files their content (rows, fields, text) through `verify()`.
- [x] AC3: Uploaded and downloaded files are evidence in the manifest with their hashes; their text is masked before it is stored or shown.
- [x] AC4: A file that does not arrive within the step's timeout, or that cannot be read, fails the step or makes the case BLOCKED with the reason; it is never PASSED.

### REQ-EXEC-39 · Web: frames, pop-ups and new tabs

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-EXEC-05, REQ-EXEC-21, REQ-ENV-01, INV-10
- Note: a pop-up to a host outside the allowlist ends the step as BLOCKED with the host named; a payment provider's sandbox is added to the environment's allowlist.

Payment widgets, embedded editors, captchas and many SSO logins live in iframes or pop-ups.

**Acceptance criteria**

- [x] AC1: Selectors can address elements inside iframes, also nested ones (e.g. `frame:<selector> >> testid:pay`).
- [x] AC2: A step can wait for a pop-up or a new tab, act in it and return to the opener; the evidence names which page each action happened in.
- [x] AC3: Frames and pop-ups from hosts outside the environment allowlist are blocked and the step is BLOCKED with the host named; an allowlisted test host of a payment provider can be added per project.
- [x] AC4: The healer may fix frame and page selectors like any other selector (REQ-EXEC-09); it never changes a `verify()`.

### REQ-EXEC-40 · Web: pointer, keyboard and scroll actions

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-05, REQ-EXEC-09
- Note: AC3 for scrolling: `ui.scrollUntil` records the scrolls and the last position, and the step's planned check of the element fails (FAILED), so a broken list is never hidden as BLOCKED; a drag whose target cannot be found ends the step with the reason.

**Acceptance criteria**

- [x] AC1: Steps can hover, double-click, right-click, drag and drop (between elements or by an offset), and type key combinations.
- [x] AC2: Steps can scroll an element or the page, scroll until an element appears (infinite lists) with a limit from the plan, and check scroll-dependent states.
- [x] AC3: A drag or scroll that does not reach its target within the limit fails the step with the last position recorded.

### REQ-EXEC-41 · Mobile gestures

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-EXEC-06, REQ-EXEC-21

Lists, carousels, pull-to-refresh and maps need gestures.

**Acceptance criteria**

- [x] AC1: Steps can swipe (direction, distance, speed), scroll until an element is visible with a limit, long press, double tap, pinch and zoom, and pull to refresh, on Android and iOS.
- [x] AC2: Gestures address an element or the screen in relative coordinates, so they work across screen sizes of the device matrix (REQ-EXEC-20).
- [x] AC3: The evidence shows each gesture's path on the step screenshot; a gesture whose target is not reached fails the step.

### REQ-EXEC-42 · Mobile: hybrid apps and WebViews

- Status: accepted
- Priority: should
- Stage: later
- Related: REQ-EXEC-06, REQ-EXEC-21

**Acceptance criteria**

- [ ] AC1: A step can switch between the native context and a WebView of the app and use web selectors inside it.
- [ ] AC2: A WebView that cannot be inspected (debugging disabled in the build) makes the case BLOCKED with the reason and how to enable it for test builds.

### REQ-EXEC-43 · Mobile: system features

- Status: in-progress
- Priority: should
- Stage: later
- Related: REQ-EXEC-06, REQ-EXEC-11, REQ-EXEC-26, REQ-EVD-03, INV-3

**Acceptance criteria**

- [ ] AC1: Permission dialogs (camera, location, notifications, contacts) can be granted or denied as a plan step, or preset before the case starts.
- [ ] AC2: Deep links and universal/app links can open the app at a screen.
- [ ] AC3: Push notifications can be sent to the emulator or simulator (Firebase test tokens, `simctl push`) and their arrival and tap checked.
- [ ] AC4: Location, network conditions (offline, slow), biometrics (simulated success and failure) and the camera (a fixture image) can be set by a step on emulators and simulators.
- [ ] AC5: A feature the device or farm cannot provide makes the case BLOCKED with the reason; on real devices it can fall back to a manual step (REQ-EXEC-11).
- [x] AC6: A mobile case of the approved plan can preset Android permissions before the app starts (`device.permissions`: camera, microphone, location, notifications, contacts, each `granted` or `denied`); permissions it does not name stay as the fresh install has them, and what was set is recorded as evidence.
- [x] AC7: A mobile case can start the Android app with string extras of its launch intent from the approved plan (`device.launch_extras`, e.g. a debug start route that prepares the app's state); values reach the app unchanged, `?` and `&` included, together with the project's `intent_args`. Values with spaces, quotes or backslashes are refused in the plan; on iOS, or without `mobile.android.activity`, the case is BLOCKED with the reason, never run without its settings.

### REQ-EXEC-44 · iOS on a local simulator

- Status: accepted
- Priority: should
- Stage: later
- Related: REQ-EXEC-06, REQ-GEN-06, REQ-ENV-06

**Acceptance criteria**

- [ ] AC1: On macOS with Xcode, iOS cases run on a local simulator through Appium XCUITest, started and stopped by QAJitsu like the Android emulator.
- [ ] AC2: The app is built or downloaded for the change SHA as for Android (`.app` for the simulator).
- [ ] AC3: Evidence: screen recording, page source and the simulator's system log, masked.
- [ ] AC4: Without macOS or Xcode, iOS cases run on a configured device farm or stay BLOCKED with the reason, as today.

### REQ-EXEC-45 · API: multipart and binary bodies

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-EXEC-04, REQ-EXEC-38, INV-8

**Acceptance criteria**

- [x] AC1: Requests can send `multipart/form-data` (fields and files from fixtures), `application/x-www-form-urlencoded`, raw binary and plain text bodies.
- [x] AC2: Binary responses (files, images, PDF) are kept as evidence with their hash and checked against the plan (type, size, hash, content for readable types).
- [x] AC3: Request and response bodies in evidence are masked; binary bodies are stored as files, never inlined into the report.

### REQ-EXEC-46 · Waiting for asynchronous outcomes

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-EXEC-04, REQ-EXEC-05, INV-1, INV-4

Jobs, queues and eventual consistency: "the status changes within 30 seconds".

**Acceptance criteria**

- [x] AC1: A step can poll an API call or a UI check until the planned expectation holds, with an interval and a timeout from the frozen plan.
- [x] AC2: Every attempt is recorded as evidence; the report shows how long it took.
- [x] AC3: An expectation not met at the timeout fails the step with the last observed value; polling never retries a failed `verify()` after the step ended.

### REQ-EXEC-47 · WebSocket and server-sent events testing

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-04, REQ-ENV-01, INV-1, INV-8, INV-10

**Acceptance criteria**

- [x] AC1: A step can open a WebSocket (with the test account's authentication), send messages and wait for messages matching the plan (fields, order, count) within a timeout.
- [x] AC2: A step can subscribe to a server-sent events stream and check its events the same way.
- [x] AC3: In web cases, the messages of the page's WebSockets can be checked as well as its HTTP traffic.
- [x] AC4: Every frame sent and received is evidence, masked; hosts are checked against the environment allowlist, and a socket to another host is refused.
- [x] AC5: A connection that cannot be opened or closes early makes the step fail or the case BLOCKED with the close code and reason.

### REQ-EXEC-48 · GraphQL testing

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-04, REQ-EXEC-47, REQ-CTX-01, INV-4

**Acceptance criteria**

- [x] AC1: The analyst and planner read the GraphQL schema from the repository (SDL files) or from introspection of an allowlisted test environment, and cite the operations and fields a case covers.
- [x] AC2: Steps send queries and mutations with variables; subscriptions run over WebSocket (REQ-EXEC-47).
- [x] AC3: A response is checked against the schema of the analysed commit, and the `errors` array is part of every result: errors where the plan expects data fail the step, even with HTTP 200.
- [x] AC4: Expectations address response fields by path as for REST.

### REQ-EXEC-49 · gRPC testing

- Status: accepted
- Priority: should
- Stage: later
- Related: REQ-EXEC-04, REQ-CTX-01, INV-4, INV-10

**Acceptance criteria**

- [ ] AC1: The analyst and planner read `.proto` files from the repository (or server reflection on an allowlisted test environment) and cite the services and methods a case covers.
- [ ] AC2: Steps call unary methods and client, server and bidirectional streams, with metadata and the test account's credentials; TLS and plaintext per environment.
- [ ] AC3: Results record the gRPC status code, message, trailers and every streamed message as evidence, masked; expectations check status codes and message fields by path.
- [ ] AC4: A method or message type that does not exist in the analysed commit's protos makes the case BLOCKED before it runs.

### REQ-EXEC-50 · SOAP and XML APIs

- Status: implemented
- Priority: could
- Stage: later
- Related: REQ-EXEC-04, REQ-EXEC-45

**Acceptance criteria**

- [x] AC1: Steps send SOAP 1.1/1.2 and plain XML requests; the planner reads WSDL and XSD files from the repository.
- [x] AC2: Responses are validated against the WSDL/XSD of the analysed commit; SOAP faults are part of every result.
- [x] AC3: Expectations address XML values by path (XPath) as JSON fields are addressed for REST.

### REQ-EXEC-51 · Event-driven APIs (message brokers)

- Status: accepted
- Priority: could
- Stage: later
- Related: REQ-EXEC-46, REQ-ENV-01, INV-8, INV-10

**Acceptance criteria**

- [ ] AC1: Steps can publish to and consume from Kafka, RabbitMQ (AMQP), MQTT and cloud queues (SQS, Pub/Sub) of the test environment; the planner reads AsyncAPI documents from the repository.
- [ ] AC2: A step waits for a message matching the plan on a topic or queue within a timeout, on its own consumer group or queue, so it never takes messages from the application.
- [ ] AC3: Messages sent and received are evidence, masked; brokers outside the environment's allowlist are refused.

### REQ-EXEC-52 · Maestro runner adapter

- Status: accepted
- Priority: should
- Stage: later
- Related: REQ-EXEC-06, REQ-EXEC-41, REQ-GEN-02, REQ-GEN-11, INV-1, INV-4

Maestro runs mobile (Android, iOS, React Native, Flutter) and web flows from YAML; many teams already have Maestro flows.

**Acceptance criteria**

- [ ] AC1: A runner adapter executes mobile cases with Maestro as an alternative to Appium, chosen per project or per case type.
- [ ] AC2: The author writes Maestro flows from the approved plan; every planned expectation is an assertion of the flow, checked by code against the plan before the run (as REQ-VER-23 does for specs), and expected values come from the plan.
- [ ] AC3: The verdict comes from Maestro's own results (JUnit report and exit code); screenshots, recordings and logs Maestro writes are collected into the manifest with their hashes.
- [ ] AC4: Existing Maestro flows in the tests repository are read as a cited, untrusted planner source and can be run as regression cases.
- [ ] AC5: The healer may change selectors and waits in a flow only; a changed assertion is rejected like a changed `verify()`.
- [ ] AC6: Maestro Cloud is supported as a device farm target with its results downloaded as evidence.

### REQ-EXEC-53 · Test data per case

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-ENV-04, REQ-EXEC-19, REQ-PLAN-02, INV-4

Tests need predictable data; on a shared environment what is in the database changes all the time.

**Acceptance criteria**

- [x] AC1: A plan case can declare the data it needs (records, states, quantities); code creates it before the case through the application's API or a project data hook, and removes it afterwards unless the run keeps it for debugging.
- [x] AC2: Created data carries the run marker, so parallel cases and runs never share or delete each other's records; a cleanup command removes leftovers of crashed runs by marker.
- [x] AC3: Data that cannot be created makes the case BLOCKED with the reason, before any step runs.
- [x] AC4: What was created and removed is evidence of the case, masked.

### REQ-EXEC-54 · Shared environments: rate limits and idempotency

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-10, REQ-EXEC-19, REQ-PERF-05

**Acceptance criteria**

- [x] AC1: Requests to one host are limited per project (requests per second, parallel cases), across all lanes of a run.
- [x] AC2: `429` and `503` with `Retry-After` are waited out and retried only for requests marked safe to repeat (GET, HEAD, or with an idempotency key); every retry is evidence.
- [x] AC3: A case still rate-limited after its budget is BLOCKED with "rate limited", never FAILED or PASSED.
- [x] AC4: Mutating requests can carry an idempotency key per step, so a retry after a timeout does not create a second order or payment.

### REQ-EXEC-55 · Automated login: one-time codes, SSO and captcha in test environments

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-ENV-04, REQ-ENV-08, REQ-ENV-09, REQ-EXEC-11, REQ-EXEC-39, INV-8

**Acceptance criteria**

- [x] AC1: Time-based one-time codes (TOTP) are generated by the framework from a `secret://` seed of the test account; the code and the seed are never shown to an agent or stored unmasked.
- [x] AC2: SSO logins (OIDC, SAML, Azure AD, Okta, Keycloak) run as a configured login flow of the environment profile, including pop-ups and redirects, with sessions reused across cases of a run.
- [x] AC3: Codes sent by e-mail or SMS are read through message capture (REQ-ENV-08) when the test environment allows it.
- [x] AC4: Captchas are passed only through mechanisms the application offers for testing (provider test keys, a test bypass header from `secret://`); otherwise the step stays manual (REQ-EXEC-11). QAJitsu never solves captchas.

### REQ-EXEC-56 · Shadow DOM and canvas content

- Status: implemented
- Priority: could
- Stage: later
- Related: REQ-EXEC-05, REQ-EXEC-21, REQ-VER-01
- Note: closed shadow roots are named in Chromium; other browsers report the element as not found.

**Acceptance criteria**

- [x] AC1: Selectors of every kind reach into open shadow roots; a closed shadow root is named in the reason when an element cannot be found.
- [x] AC2: Canvas content (charts, maps, editors, games) can be checked through state the application exposes for tests (a test hook, data attributes, accessibility layer) or, as a fallback, by image comparison against an approved baseline with a fixed threshold from the plan.
- [x] AC3: Without either, the case stays BLOCKED with the reason, as today.

### REQ-EXEC-57 · Security checks of a test environment

- Status: accepted
- Priority: could
- Stage: later
- Related: REQ-EXEC-35, REQ-ENV-01, INV-1, INV-10

**Acceptance criteria**

- [ ] AC1: A plan can include security checks run by a scanner (OWASP ZAP baseline or API scan, dependency and header checks) against an allowlisted test environment only.
- [ ] AC2: Findings come from the scanner's own report with their severity; thresholds per severity come from the frozen plan and decide FAILED or PASSED.
- [ ] AC3: Active scanning needs an explicit project setting and is refused for any host not marked as a test environment.
- [ ] AC4: Scanner reports are evidence, masked.

### REQ-EXEC-58 · Comparing sounds by embeddings

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-EXEC-28, REQ-EXEC-12, REQ-EVD-02, INV-1, INV-4

Applications play sounds (notifications, alerts, games, voice prompts, media) and take audio in (voice input,
calls). Checking them by transcript (REQ-EXEC-28) misses everything that is not speech.

Open topic (2026-10-23): analyse before implementation: which embedding models (for example CLAP, OpenL3, PANNs) and
fingerprints (Chromaprint) separate "same sound" from "different sound" reliably, how stable they are across
platforms and codecs, how to capture audio on web, Android and iOS, and what thresholds mean. Outcome: an ADR and a
benchmark on recorded examples.

**Acceptance criteria**

- [ ] AC1: Audio input can be replaced by an embedded fixture: the browser's microphone fed from a file, the emulator's or simulator's audio input from a file, so voice and sound input is repeatable.
- [ ] AC2: Audio output of a step is captured (browser tab audio, a virtual audio sink, the device's audio) and stored as evidence with its SHA-256.
- [ ] AC3: Code turns the captured sound and an approved reference sound into vectors with a pinned embedding model and computes their similarity; the model, its version and the score are part of the result. No LLM decides.
- [ ] AC4: The plan sets the threshold: at or above it the check passes, below a lower bound it fails, in between it is NEEDS_REVIEW; the reference sound is approved like a visual baseline and changes only through an explicit accept.
- [ ] AC5: Deterministic checks need no model: plays at all or silence, duration, loudness, clipping, and the order and timing of sounds within a step.
- [ ] AC6: No sound captured, a capture device missing or an unreadable file makes the check BLOCKED with the reason, never PASSED.

### REQ-EXEC-59 · Contract testing

- Status: accepted
- Priority: should
- Stage: later
- Related: REQ-EXEC-04, REQ-EXEC-35, REQ-EXEC-48, REQ-EXEC-49, REQ-EXEC-51, REQ-PLAN-14, INV-1, INV-4

Contract tests check that a provider and its consumers agree on an interface without starting the whole system. They are
fast and catch breaking changes before end-to-end tests do, but they do not replace them.

**Acceptance criteria**

- [ ] AC1: Breaking changes: for a change that edits an API description (OpenAPI, GraphQL SDL, `.proto`, AsyncAPI, WSDL), code compares it with the version on the target branch and lists removed or renamed operations and fields, changed types, new required inputs and narrowed enums; each becomes a case or an open question in the plan.
- [ ] AC2: Provider verification: the API of the change is checked against its own description and against the consumer contracts the project has (Pact files or a Pact Broker), with the verdict from the verification tool.
- [ ] AC3: Consumer contracts: when the change is a consumer (a front-end or service calling an API), its expectations of the provider can be written as Pact contracts from the approved plan and published to the broker only after a person confirms.
- [ ] AC4: `can-i-deploy` style checks against the broker can be part of a plan, with the environments from the project configuration.
- [ ] AC5: The planner proposes contract cases when a change touches an API description, a client of an API or a message schema, and says in the plan why a contract case and not an end-to-end case covers an item.
- [ ] AC6: Documentation explains when to use contract tests, API tests and end-to-end tests, where each runs (pull request, before deployment, after deployment) and how QAJitsu combines them, with a worked example on the demo shop.

### REQ-EXEC-60 · Mocks on demand

- Status: accepted
- Priority: should
- Stage: later
- Related: REQ-ENV-05, REQ-EXEC-45, REQ-EXEC-46, REQ-PLAN-02, INV-1, INV-4, INV-10

Stubs today are fixed per environment (REQ-ENV-05). Cases often need a dependency to answer differently: an error, a
timeout, an empty list, a slow response.

**Acceptance criteria**

- [ ] AC1: A plan case can declare mocks for dependencies of the application under test: matching request, response (status, headers, body), delay, fault (connection reset, timeout) and how many times; code sets them up before the case and removes them after it.
- [ ] AC2: Mocks work at the network level of a web or mobile case (the browser's or device's requests) and at the service level for back-ends (WireMock, Mockoon, Prism or the project's own mock server), chosen per dependency.
- [ ] AC3: Mock responses can be generated from the dependency's API description (examples or schema) or replayed from recorded real traffic of a test environment, masked.
- [ ] AC4: Every mocked call is evidence, and the report and Jira comment list per case which dependencies were mocked and how; a result that depends on a mock never reads as a test of the real dependency.
- [ ] AC5: The application under test itself, or the dependency a case is meant to test, can never be mocked; such a plan is refused at approval.
- [ ] AC6: A mock that was declared but never called, or a call that matched no mock where the plan required one, is reported and makes the case NEEDS_REVIEW.

### REQ-EXEC-61 · Web: dialogs, time, permissions and protected environments

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-EXEC-05, REQ-EXEC-38, REQ-ENV-01, REQ-CFG-07, INV-4, INV-8, INV-10
- Note: AC4 is checked as `download.count`.

Found in the critical review of the web gaps (2026-10-24): flows that a browser interrupts or that depend on time or
permissions could not be tested, and staging behind HTTP authentication could not be reached.

**Acceptance criteria**

- [x] AC1: Browser dialogs (`alert`, `confirm`, `prompt`, `beforeunload`) are answered as the step says: accept, dismiss, or accept with a text from the plan; the dialog's type and message are evidence and can be checked with `dialog.*`. A dialog no step expected is dismissed, recorded, and named in the step's result.
- [x] AC2: A web case can run at a fixed or starting time from the plan (`clock`), and a step can move time forward, so countdowns, expiring offers and sessions can be tested.
- [x] AC3: A web case can grant browser permissions (geolocation, notifications, clipboard, camera, microphone) and set a location from the plan; anything not granted stays denied.
- [x] AC4: Every download of a step is evidence; `download.*` checks the last one, `downloads.count` how many there were.
- [x] AC5: An environment profile can give HTTP authentication (`http_auth: { username, password: secret://... }`) for its hosts; the browser and the API client use it, and the values are masked like every other secret.

### REQ-EXEC-62 · Several users in one web case

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-05, REQ-ENV-09, REQ-CFG-07

Chats, shared documents, approvals and auctions need two people at once.

**Acceptance criteria**

- [x] AC1: A web case can open more than one browser session, each as a test account alias, and switch between them by name (`ui.session("buyer")`).
- [x] AC2: Each session has its own cookies and storage; the evidence names the session of every action and screenshot.
- [x] AC3: Accounts come from the pool (REQ-ENV-09) so parallel cases never share a user.

### REQ-EXEC-63 · Mobile web emulation

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-13, REQ-EXEC-05

**Acceptance criteria**

- [x] AC1: The browser matrix can name devices (for example `iPhone 15`, `Pixel 8`) whose viewport, device scale, touch, `isMobile` and user agent are emulated, besides plain viewports.
- [x] AC2: Taps and swipes work in emulated mobile pages (REQ-EXEC-41 gestures on the web).
- [x] AC3: The report names the emulated device; emulation is never presented as a real device test.

### REQ-EXEC-64 · Selectors narrowed by context

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-EXEC-21, REQ-EXEC-39, REQ-EXEC-09, INV-4

Pages repeat the same element: a Delete button in every row, an Edit link per card. A selector that matches several
elements cannot be acted on, so the case was BLOCKED although the page was fine.

**Acceptance criteria**

- [x] AC1: A selector can be a chain of parts separated by `>>`: each part searches inside what the previous one found (`role:row >> role:button:Delete`); frames keep their place in the chain (REQ-EXEC-39).
- [x] AC2: A part `has-text:<text>` keeps only what contains that text, and `nth:<n>` keeps the n-th match (1 is the first): `role:row >> has-text:Anna Smith >> role:button:Delete`, `testid:product-card >> nth:2`.
- [x] AC3: Plans, static checks, the author's and planner's prompts and the healer know the chain; a chain that still matches several elements names how many it found and how to narrow it.
- [x] AC4: Native apps refuse chains until their driver supports them, before anything runs.

### REQ-EXEC-65 · Service workers, offline mode and installable web apps

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-05, REQ-ENV-01, INV-10

QAJitsu blocks service workers because they could reach the network around the allowlist. Progressive web apps and
offline behaviour could therefore not be tested at all.

**Acceptance criteria**

- [x] AC1: A web case can allow service workers (`browser.service_workers: true`); this is accepted only in a browser where QAJitsu still sees and checks every request of the worker against the allowlist, otherwise the case is BLOCKED with the reason.
- [x] AC2: A step can switch the browser offline and back (`ui.setOffline(true|false)`), so offline pages, queued actions and their sync can be tested.
- [x] AC3: The page's web app manifest is read by code and checkable as `manifest.<field>` (name, short_name, start_url, display, icons), and whether a service worker controls the page as `manifest.controlled`.

### REQ-EXEC-66 · Browser channels and versions

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-13, REQ-GEN-06, REQ-GEN-03, REQ-OBS-10, REQ-EXEC-35

Users run Google Chrome, Microsoft Edge and Safari in particular versions; QAJitsu ran only the Chromium, Firefox and
WebKit builds of its Playwright.

**Acceptance criteria**

- [x] AC1: The browser matrix accepts branded channels besides the engines: `chrome`, `chrome-beta`, `msedge`, `msedge-beta`.
- [x] AC2: `qj setup` installs the channels the matrix names (where the platform allows it) and `qj doctor` checks them with their version; a channel that is not installed makes its combinations BLOCKED with the command that installs it.
- [x] AC3: Every attempt records the exact browser name and version it ran in; the report and the matrix name them per combination.
- [x] AC4: Specific older versions and real Safari run on a device farm (REQ-EXEC-35); without one they are refused with the reason, never replaced by another browser.

### REQ-EXEC-67 · Browser sessions from cookies and account secrets typed by the runner

- Status: implemented
- Priority: must
- Stage: later
- Related: REQ-CFG-07, REQ-ENV-09, REQ-EXEC-55, REQ-EXEC-62, INV-2, INV-4, INV-8

`ui.as(alias)` could only put a token into `localStorage` or `sessionStorage`. Applications that keep the session in
an HttpOnly cookie could not be logged in at all, and a login form could not be tested because a spec never knows a
password.

- Note: 2026-12-11: a security review found that mobile step screenshots did not mask the field of `ui.fillSecret`
  (the device screenshot ignored the masks), so AC4 did not hold on mobile. Fixed: the trusted runtime paints the
  fields over from their boxes on the screenshot, and keeps no screenshot when it cannot; covered by
  `packages/steps/src/mask-paint.test.ts`.

**Acceptance criteria**

- [x] AC1: A login (the HTTP login or a script from `.qa/auth/`) can return cookies or a Playwright `storageState`; `ui.as(alias)` loads them into the browser for the application's origin only, so applications with cookie sessions are logged in without a form.
- [x] AC2: `web_session` can be `cookies` (taken from the login response's `Set-Cookie`) besides `sessionStorage` and `localStorage`; a login that returns no session for the browser makes `ui.as` fail with the reason, never continue anonymously.
- [x] AC3: A step can type an account's secret into a field without knowing it: `ui.fillSecret(selector, "user:standard", "password" | "username")`. The trusted parent resolves the value from the account; the spec, the agents, the evidence, the trace and the journal see only the mask.
- [x] AC4: The value typed by `ui.fillSecret` is masked in screenshots of that field, in the DOM snapshot, in the HAR and in the video's metadata; a field whose value would be shown in clear text (not `type=password`) is masked in screenshots too.
- [x] AC5: The healer may change the selector of `ui.fillSecret`, never the alias or the field; the assertion lock compares both. A spec that passes anything but an alias of the case's data and `password` or `username` is refused statically.

### REQ-EXEC-68 · Texts of Flutter and other cross-platform apps on Android

- Status: in-progress
- Priority: must
- Stage: later
- Related: REQ-EXEC-21, REQ-EXEC-22, REQ-EXEC-39, INV-1, INV-4

Flutter (and other frameworks that draw their own widgets) leaves the Android `text` attribute empty and puts what the
screen shows into `content-desc`, often several texts of one card joined with line breaks
(`2\nZa darmo\nStadion miejski\n...`). Found on the first real app (`docs/dogfood/2026-12-23-kickolo-android.md`):
`text:` found nothing and the `text` property of every element was empty, so a plan's expectations could not be met
by a correct app.

**Acceptance criteria**

- [x] AC1: On Android `text:<t>` finds an element whose `text` is `t`, or whose `content-desc` is `t` or has `t` as one of its lines.
- [ ] AC2: In native apps `has-text:<t>` finds an element whose `text` or `content-desc` contains `t` (Android) or whose label or value contains it (iOS), as it narrows matches on the web.
- [x] AC3: The `text` and `value` properties of an Android element are its `text`, or its `content-desc` when `text` is empty; an element that is not found still fails the step, never counts as an empty text.
- [x] AC4: In the screen snapshot, a `content-desc` with line breaks is recorded as the element's text, line by line, not as a test id: the author gets one `text:` selector per line, and the review knows a `text:` selector naming one whole line (never part of a line, and never as `label:`).

### REQ-EXEC-69 · Recorded motion and other files on the device before a mobile case

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-43, REQ-EXEC-38, REQ-EVD-03, INV-3, INV-7

Apps driven by the camera (pose, gestures, scanning) cannot be tested on an emulator: nobody moves in front of it.
Found on the first real app (`docs/dogfood/2026-12-23-kickolo-android.md`): training reads body points from the
camera, so its scores, stars and rankings could only be tested by hand. Such apps can have a debug-only replay of
recorded motion (body points with timestamps) in place of the camera; QAJitsu brings the recording to the device and
starts the app with it, so the same recording gives the same result on every run.

**Acceptance criteria**

- [x] AC1: A mobile case of the approved plan can copy files of the project's `.qa/fixtures/` to the device before the app starts (`device.files`: a file name on the device and the fixture's path, at most 8 files of at most 50 MB each); on Android they land in the app's internal files folder, `files/qajitsu/<name>` of the app's data (copied with `run-as`, so the app must be a debuggable build; a file put on shared storage is not readable by the app on Android 11 and later), after the app is installed and before it runs.
- [x] AC2: Each copied file is evidence of the case with its SHA-256 and size in `device-setup.json`; its content is not stored again.
- [x] AC3: A missing fixture, a path outside `.qa/fixtures/`, a device that refuses the copy (e.g. a release build), iOS, or a runner without file access makes the case BLOCKED with the reason; the case never runs without its files.
- [x] AC4: The mobile guide documents the contract for a camera app's debug replay: the files folder, a launch extra that names the recording (`device.launch_extras`), and that the replay exists in debug builds only; the planner may use `device.files` for a mobile case.

### REQ-EXEC-70 · Exploratory sessions of a mobile app

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-06, REQ-EXEC-15, REQ-EXEC-25, REQ-EXEC-67, REQ-EXEC-68, REQ-EVD-03, REQ-ENV-06, INV-1, INV-2, INV-7, INV-8, INV-10

`qj explore` could only drive a browser or a command-line tool. A mobile app had to be explored by hand before its plan
was written, which is where most defects of the first real app were found (`docs/dogfood/2026-12-23-kickolo-android.md`).

**Acceptance criteria**

- [x] AC1: `qj explore <TICKET> --mobile --goal "<text>"` explores the app of the project's `mobile` section on its first device, with the time box, step budget, checklist, journal, evidence and report of a browser session; the record names the platform, the device and the app. When the device or the app cannot be prepared, no session starts: exit code 2 with the reason.
- [x] AC2: Looking at the screen lists the controls a person can use, each with a selector that finds exactly that control: its id or accessibility id, else one of its text lines, else its position; a control without any label is listed and marked as such, a text field with its hint.
- [x] AC3: The explorer can tap, long press, type, press a key, swipe (the screen or an element), go back and, when `deep_link_scheme` is set, open a path of the app; every action is recorded with a screenshot taken after the screen had time to settle, and the session with a screen recording (up to 30 minutes) and the device log.
- [x] AC4: The explorer logs in on the app's own screens without knowing a password: it names an account alias and a field, QAJitsu types the value. The field is blacked out in screenshots; while a typed password is readable on the screen no screenshot is kept, and a session where that happened keeps no screen recording.
- [x] AC5: The session stays in the app: when another app is in front (the app closed, crashed or opened something else), QAJitsu brings the app back before anything else happens and the action says so; the system's permission dialogs may be answered.
- [x] AC6: An app built from the analysed branch needs `--build`; `--headed` shows the emulator; `--mobile` cannot be combined with `--cli`, and `--build` needs `--mobile`.
- [x] AC7: An observation of a mobile session promoted to a plan case becomes a mobile case.

### REQ-EXEC-71 · Interruptions and conditions of the phone in a mobile case

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-06, REQ-EXEC-43, REQ-EXEC-26, REQ-ENV-06, REQ-EVD-03, INV-1, INV-3, INV-10

On a real phone the network goes away, a call comes in, the screen locks, the phone restarts, the app is updated or moved
to a new phone. On the first real app these moments had to be tested by hand with `adb`
(`docs/dogfood/2026-12-23-kickolo-android.md`), although they lose data more often than a normal flow does.

**Acceptance criteria**

- [x] AC1: A step of a mobile case can name one condition in the approved plan (`device: {do: ...}`): `offline`, `online`, `background`, `lock` (both with `seconds`), `restart_app`, `reboot`, `advance_clock` (with `seconds`, at most 31 days), `update_app` or `new_phone`. The plan shown for approval says it in words; the condition is refused on other case types and on manual steps.
- [x] AC2: QAJitsu performs the condition itself at the start of the step, once, before the step's actions; a spec can neither start, change nor skip it: a case whose spec leaves out a step with a condition does not pass. The time it takes does not count against the case's time limit.
- [x] AC3: Each condition is checked on the device where it can be read (no active network, the clock moved, the phone booted again) and recorded as evidence of the step (`S3-device.json`) with what was observed; a condition that cannot be performed or did not take effect makes the case BLOCKED with the reason, never PASSED or FAILED.
- [x] AC4: `reboot` restarts the phone, connects again and opens the app with its data; the screen recording of the case is kept in parts.
- [x] AC5: `update_app` starts the case on the version of `mobile.android.previous_app` and installs the version under test over it, keeping the data.
- [x] AC6: `new_phone` backs the app up as Android would, removes it, installs it again and restores the backup; the evidence says when Android makes no backup of the app and why.
- [x] AC7: Conditions that change the whole phone (`offline`, `online`, `reboot`, `advance_clock`, `new_phone`) run only on an emulator QAJitsu started, never on a person's connected phone; iOS and device farms are BLOCKED with the reason.
- [x] AC8: After the case the network, the clock and the backup settings are put back, also when it failed or timed out; when that does not work, later cases on the device are BLOCKED instead of running on a changed phone.
