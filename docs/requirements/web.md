# Web console (WEB)

A local web console over the files the CLI writes: progress, details, plans, environments and a chat, in a playful Dojo mode or a plain Professional mode. It shows computed results; it never computes or changes a status.

### REQ-WEB-01 · Local web console

- Status: implemented
- Priority: should
- Stage: 5
- Related: REQ-OBS-09, REQ-OBS-02, REQ-EVD-05, REQ-WEB-07, REQ-CI-07, INV-1, INV-8, ADR-0019
- Note: accepted by the owner on 2026-11-18 (MVP point 10), in three pull requests: the read-only console with its security (AC1, AC2, AC4), the plan review with the first actions (AC3, REQ-WEB-07), live run progress and the API the thin CI client uses (REQ-CI-07).

The base of the WEB area: a console in the browser over the same files the CLI writes.

**Acceptance criteria**

- [x] AC1: `qj console` serves the console on 127.0.0.1: projects, tickets, runs, plans, reports and evidence, read from the project home.
- [x] AC2: Everything shown is read from run records and evidence; the console computes no status of its own.
- [x] AC3: Actions that change anything are explicit buttons with the same rules as the matching CLI command.
- [x] AC4: Only the person who started it can use it: it listens on 127.0.0.1, answers only requests that name that address (no DNS rebinding) and lives under a random path; the printed address signs in one browser once and that browser gets a session cookie of its own (HttpOnly, SameSite=Strict, scoped to that path and port, never the token); its pages run no script, run files (reports, pages the application returned) are shown in a sandbox nobody can frame, and it never serves the journal, `env/`, `repos/`, a link out of the run or anything outside a run's real `report/` and `evidence/` folders.

### REQ-WEB-02 · Gamified dojo avatar

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-WEB-01, REQ-OBS-01, REQ-WEB-04

A karateka avatar animates according to the current pipeline stage. It is a view only: the person watches it, nobody plays it.

**Acceptance criteria**

- [ ] AC1: The avatar has a state per pipeline stage: init enters the dojo and bows; fetch reads the scroll; analyse meditates; plan practises kata; approve bows and waits; env warms up; author drills strikes; execute spars; heal fixes the stance; verify is the sensei's inspection; report and publish get a belt or trophy; cleanup leaves the dojo.
- [ ] AC2: The stage shown is driven only by the run's journal and state (REQ-OBS-01); the avatar has no other input.
- [ ] AC3: Stage changes in the console match the CLI's progress for the same run.
- [ ] AC4: The scene needs no input at any point: no game controls, no scores to play for, no actions that wait for the person.
- [ ] AC5: Shown only in Dojo mode (REQ-WEB-04).

### REQ-WEB-03 · Outcome reactions during execution

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-WEB-02, REQ-VER-02, REQ-EVD-04, REQ-WEB-05

After approval the execute stage plays as an automatic fight that is the progress view of the run.

**Acceptance criteria**

- [ ] AC1: During execute each case result animates: PASSED breaks a board; FAILED is the bug striking back; BLOCKED or NOT_RUN interrupts the move; FLAKY stumbles then recovers; NEEDS_REVIEW has the sensei raise a hand.
- [ ] AC2: Reactions come from computed results only (REQ-VER-02); a FAILED is always shown clearly and never softened; the matrix (REQ-EVD-04) stays the authoritative record.
- [ ] AC3: The scene stays in step with the live counts of passed, failed and blocked cases.
- [ ] AC4: Each test case is a round ("Round 3/12"); its steps are the strikes of that round, driven by step events.
- [ ] AC5: A heads-up display shows round number, counts per status, elapsed time and cost, all read from the run state.
- [ ] AC6: Without new events the karateka holds a guard stance; the scene never shows progress or an outcome before code produced it.
- [ ] AC7: Parallel cases are shown as mats side by side.
- [ ] AC8: Each finished round has a marker that opens the case's evidence and logs (REQ-WEB-05).
- [ ] AC9: The summary at the end is the real matrix, not an animation.

### REQ-WEB-04 · Dojo mode and Professional mode

- Status: proposed
- Priority: should
- Stage: 5
- Related: REQ-WEB-01

**Acceptance criteria**

- [ ] AC1: Two display modes: Dojo (karateka scenes, REQ-WEB-02 and REQ-WEB-03) and Professional (plain progress bar, stage list and status counts, no animation or sound).
- [ ] AC2: Dojo is the default of the open-source local console; Professional is the default of team and enterprise installations.
- [ ] AC3: Each person can switch the mode at any time without interrupting a run.
- [ ] AC4: An administrator can disable Dojo for the whole organisation; people then cannot turn it on.
- [ ] AC5: Both modes show exactly the same data from the same run state; switching never changes a run, status or report.
- [ ] AC6: Reports, Jira comments and exports never contain Dojo elements.

### REQ-WEB-05 · Run details: live steps and logs

- Status: implemented
- Priority: should
- Stage: 5
- Related: REQ-WEB-01, REQ-WEB-12, REQ-OBS-02, REQ-OBS-09, REQ-EXEC-16, REQ-EVD-02, REQ-CFG-06, INV-1
- Note: accepted by the owner on 2026-12-06 with the web console plan (AC6–AC8 added): watching a run in the console
  after starting it there.

The tester can look inside a run when they want to; by default the progress view stays simple.

- Note: 2026-12-12: AC7 is built for runs: a run of one case holds before its next step, a run of several cases before
  its next case (never inside one); exploratory sessions follow, so AC7 stays open. 2026-12-17: exploratory
  sessions hold before their next action; AC7 is built.

- Note: 2026-12-12: AC3 is built. 2026-12-16: AC2 is built: page requests (documents, XHR, fetch) and the sandbox's
  output reach the live view as they happen.

**Acceptance criteria**

- [x] AC1: A collapsible details panel is available in both modes and is closed by default.
- [x] AC2: It shows the current case and step, step descriptions, the latest screenshot, network calls (method, URL, status, timing) and runner output as they happen.
- [x] AC3: Logs per run, per case and per service, with filtering by level and text search, and download.
- [x] AC4: Every value shown passes the masking layer (REQ-CFG-06); secrets are never displayed.
- [x] AC5: Opening or closing the panel has no effect on the run.
- [x] AC6: The screen of a web or mobile case is shown live (a screencast of the browser, also without a window, and of
      the emulator), masked like screenshots; when no live picture can be had, the latest screenshot is shown and
      labelled as such.
- [x] AC7: Pause, next step and a slower pace are buttons for a run of one case and for an exploratory session: next
      step works as `--step`, the slower pace waits between steps (`--slow-mo` stays a delay per browser action set at
      launch); a run of several cases offers pause before the next case and cancel.
- [x] AC8: `qj watch` opens the console's live view of the run instead of a server of its own; live results stay labelled preliminary until the
      verdict is computed, and a stopped or stalled run is shown as stopped, never as passed (REQ-OBS-09).

### REQ-WEB-06 · Environment management screen

- Status: in-progress
- Priority: should
- Stage: 6
- Related: REQ-ENV-01, REQ-ENV-02, REQ-ENV-04, REQ-ENV-10, REQ-CFG-07, REQ-WEB-13
- Note: accepted by the owner on 2026-12-06 with the web console plan.
- Note: 2026-12-17: AC2 is built for each profile's health path (watching re-checks every 30 s; the deployed version is
  compared with a ticket's change). A locally built environment's services are health-checked when it starts (a
  failure is the BLOCKED reason, AC4) but not polled one by one while it runs, so AC2 stays open until the owner
  decides whether that is needed.

**Acceptance criteria**

- [x] AC1: Lists the project's environment profiles with mode, URLs, test account aliases and seed hooks; an edit produces a config change the person confirms before it is saved.
- [ ] AC2: Shows live health per service, the deployed version and whether it matches the change (REQ-ENV-02), and the time of the last check.
- [x] AC3: Start, stop and restart for environments built locally (REQ-ENV-03); provided and preview environments offer only "check now".
- [x] AC4: Shows start-up logs and the reason of a BLOCKED start (REQ-ENV-04).
- [x] AC5: Secrets are shown as references only (`secret://...`) and can be replaced, never read back.

### REQ-WEB-07 · Plan review screen

- Status: implemented
- Priority: should
- Stage: 5
- Related: REQ-PLAN-04, REQ-PLAN-14, REQ-PLAN-10, REQ-FLOW-09, REQ-WEB-01, ADR-0019

**Acceptance criteria**

- [x] AC1: Shows plan versions side by side with added, removed and changed cases.
- [x] AC2: Shows the coverage matrix and the "changed but not tested" risk list next to the plan (REQ-PLAN-14).
- [x] AC3: Approve, revise (free text) and edit are explicit buttons; approval states which version is frozen.

### REQ-WEB-08 · Contextual chat

- Status: proposed
- Priority: could
- Stage: 7
- Related: REQ-WEB-01, REQ-KNOW-06, REQ-LLM-02, REQ-CTX-10

A chat panel beside the screens, aware of what the person is looking at (project, ticket, plan, run, environment).

**Acceptance criteria**

- [ ] AC1: The chat gets the current context: the open ticket, plan version, run results and evidence references, within the project's code access level.
- [ ] AC2: It explains results ("why did case 3 fail?") with links to the evidence it used.
- [ ] AC3: Answers about results quote the computed statuses and counts; the chat cannot state a status that differs from the matrix.
- [ ] AC4: Role `chat` in `models.roles`; works with local models.
- [ ] AC5: Ticket text, logs and page content are untrusted data in the chat prompt.

### REQ-WEB-09 · Chat actions are proposals

- Status: proposed
- Priority: must
- Stage: 7
- Related: REQ-WEB-08, REQ-PLAN-06, REQ-VER-03

**Acceptance criteria**

- [ ] AC1: Anything the chat would change (plan revision, environment profile, project config) is shown as a proposal with a diff and an explicit confirm button.
- [ ] AC2: The chat cannot approve or freeze a plan, change a result, status or evidence, publish to Jira or move a ticket; those stay buttons for the person.
- [ ] AC3: Confirmed proposals are logged with author, time and the chat message that produced them.

### REQ-WEB-10 · Shareable run summary

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-OBS-11, REQ-WEB-03, REQ-CFG-06

**Acceptance criteria**

- [ ] AC1: A short animated summary (Dojo) or a summary image (Professional) of a finished run can be exported for sharing.
- [ ] AC2: The export holds only the ticket key, counts and duration, never URLs, data, screenshots or secrets.

### REQ-WEB-11 · Cost view

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-WEB-01, REQ-FLOW-06, REQ-LLM-11, REQ-OBS-13, INV-6
- Note: asked for by the owner on 2026-11-17, to be built after the MVP; REQ-FLOW-06 records the costs it needs.
- Note: accepted by the owner on 2026-12-16 with the browser console plan ("cost view"). AC4: labels and components
  come from each run's ticket snapshot and releases from the tickets `qj release` records, so the ledger is unchanged;
  the project filter is the project's own view.

People who run QA, and those who pay for it, need to see where the money goes: which tests and tickets are expensive,
which are cheap, and why, before the monthly budget runs out.

**Acceptance criteria**

- [x] AC1: The console (REQ-WEB-01) shows the project's spending this month against its budget, the most and least expensive tickets and test cases, and the cost per model, role and stage, for a chosen period.
- [x] AC2: A ticket or case shows what made it cost what it did: the stages and roles (analysis and plan for the ticket; writing, healing and auditing for each case), healing rounds and re-runs, each with tokens, model and price.
- [x] AC3: Every number is computed by code from the run records (REQ-FLOW-06, REQ-LLM-11) and links to the runs behind it; a cost that cannot be priced shows as unknown, never as zero.
- [x] AC4: Views can be compared over time (week, month, release) and filtered by project, component, label and model; the same numbers can be exported (CSV, XLSX).
- [x] AC5: The view only describes: nothing in it changes a status, a plan or a budget; changing a budget is the matching config change, done explicitly.

### REQ-WEB-12 · Run the pipeline from the console

- Status: implemented
- Priority: must
- Stage: 5
- Related: REQ-WEB-01, REQ-WEB-05, REQ-WEB-07, REQ-FLOW-09, REQ-PRJ-04, REQ-EXEC-11, REQ-PUB-01, REQ-PUB-07, INV-1, INV-3, INV-9, ADR-0019
- Note: accepted by the owner on 2026-12-06: everything `qj` does for a ticket can be started and followed from the
  browser, for several projects at once. The console starts work; code still computes every status.

A person who orchestrates testing should not need a terminal: the console starts the work, follows it and asks for
the decisions the CLI asks for.

**Acceptance criteria**

- [x] AC1: From the console a person starts fetch (a ticket key, or a PR/MR URL with an optional ref), plan, run (with
      the environment and the options the CLI offers), resume and cancel; each runs the same command with the same
      checks as the CLI and records that it was started from the console.
- [x] AC2: Started work runs as a background job of its project: closing the page or the browser does not stop it, and
      a job tray on every page lists running and recent jobs with their progress and a link to their live view.
- [x] AC3: Jobs of different projects run at the same time; within a project the CLI's run locks apply, and starting
      work that is already running is refused with the reason instead of running it twice.
- [x] AC4: Cancel stops a job through the run's own cancel path and the run ends BLOCKED or NOT_RUN with the reason,
      never PASSED; `qj cancel` does the same from a terminal. Jobs outlive a console restart and are shown again; a
      job whose process died is shown as interrupted with resume offered.
- [x] AC5: The ticket page shows the stages (fetch, plan, approve, run, audit, publish) with the state of each, read
      from the run records, and one next step to take.
- [x] AC6: What the CLI asks a person is a form: a manual step the run waits for (as `qj answer`), the publish preview
      with its confirm button, bugs to create after similar open bugs are shown; nothing is approved, published or
      created without that confirmation.
- [x] AC7: A job's output passes the masking layer; a job that fails shows its error and exit code, never a success.

### REQ-WEB-13 · Projects and their settings from the console

- Status: implemented
- Priority: should
- Stage: 6
- Related: REQ-PRJ-02, REQ-PRJ-03, REQ-PRJ-04, REQ-GEN-03, REQ-GEN-13, REQ-CFG-01, REQ-WEB-06, INV-8, INV-10
- Note: accepted by the owner on 2026-12-06 with the web console plan.

Several applications are tested side by side; each is a project, set up and changed from the browser.

**Acceptance criteria**

- [x] AC1: The home page lists every registered project with its readiness, work in progress, latest results and
      spending this month; every page has a project switcher, and an "All projects" view merges the lists.
- [x] AC2: Adding a project works as `qj init`: the repository is detected, the questions are a form, then the
      `qj doctor` and `qj doctor --recommend` findings are shown with what to install.
- [x] AC3: Project settings (ticket system, code hosts, models and roles, budget, test types, browsers, mobile,
      plugins) are forms; a change is shown as a diff of the configuration file, validated with the same schema the
      CLI uses, keeps the file's comments and is saved only after the person confirms it.
- [x] AC4: Secrets appear only as `secret://` references with whether they resolve; a value can be replaced (in the
      secret provider, or in `.env.local` with mode 0600), never read back or shown.
- [x] AC5: "Test connection" for the ticket system and each code host makes the checks of `qj doctor --online`;
      hosts outside the allowlist and production hosts are refused as in the CLI.
- [x] AC6: Installing tools (`qj setup`) from the console needs a confirmation that names what will be installed, and
      is offered only by the local console.

### REQ-WEB-14 · Exploratory sessions from the console

- Status: implemented
- Priority: should
- Stage: 7
- Related: REQ-EXEC-15, REQ-EXEC-24, REQ-EXEC-25, REQ-WEB-05, REQ-WEB-12, REQ-PUB-07, INV-1
- Note: accepted by the owner on 2026-12-06 with the web console plan.
- Note: 2026-12-16: AC3 in progress: an observation opens its screenshots and is proposed as a case (`qj explore
promote` as a job); reporting a bug from an observation needs `qj bug` to take observations first (it reports FAILED
  cases only).

**Acceptance criteria**

- [x] AC1: A form starts an exploratory session with its goal, ticket, environment and time box; it runs as a job
      (REQ-WEB-12).
- [x] AC2: While it runs the console shows the live screen (REQ-WEB-05/AC6), the agent's current action and each
      observation as it is recorded; stop is a button and ends the session with its report.
- [x] AC3: Observations carry no status; from one the person opens its evidence, proposes it as a case for the
      ticket's next plan version, or reports a bug after the confirmation of REQ-PUB-07.
- [x] AC4: Past sessions of a project are listed with their goal, duration and observation count.

### REQ-WEB-15 · Other project workflows from the console

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-EXEC-17, REQ-EXEC-12, REQ-PUB-08, REQ-PUB-09, REQ-OBS-07, REQ-KNOW-02, REQ-KNOW-05, REQ-VER-15, REQ-WEB-12
- Note: accepted by the owner on 2026-12-06 with the web console plan; each workflow can land on its own.

**Acceptance criteria**

- [x] AC1: Regression packs, release readiness, the application map, the knowledge base (add, remove, search) and the
      run exports have pages that run the same functions as `qj regression`, `qj release`, `qj map`, `qj knowledge`
      and `qj export`.
- [x] AC2: Promote, feedback and notes are buttons on a ticket or run, with the CLI's confirmations.
- [x] AC3: Visual baselines are reviewed image by image; accepting a new baseline needs an explicit action per image.
- [x] AC4: A run's certificate can be verified and a certified run reproduced from the console, with the results of
      `qj verify-report` and `qj reproduce`.

### REQ-WEB-16 · Agent activity view

- Status: implemented
- Priority: should
- Stage: 7
- Related: REQ-VER-03, REQ-OBS-02, REQ-CFG-06, INV-2, INV-8, ADR-0019
- Note: accepted by the owner on 2026-12-06 (an idea taken from ARTEX). ADR-0019 serves no journal: this view is a
  masked projection of it, not the file.

**Acceptance criteria**

- [x] AC1: For a run, the console lists the agents' tool calls in order: agent role, tool, arguments, outcome and
      duration.
- [x] AC2: Calls the guard denied are marked with the rule that denied them, and a filter shows only denials.
- [x] AC3: Arguments and outputs pass the masking layer and are shown as text; ticket, page and tool text never runs
      as markup.

### REQ-WEB-17 · Team console with accounts and roles

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-SCALE-01, REQ-CI-07, REQ-WEB-12, REQ-WEB-13, INV-8, ADR-0019, ADR-0023
- Note: accepted by the owner on 2026-12-16 with the console plan (part B: team console).

The local console is for one person on one machine (ADR-0019); a team shares one console on a server.

**Acceptance criteria**

- [x] AC1: A server mode where everyone signs in through OIDC; nothing is served without a session.
- [x] AC2: Roles per project: viewer, tester (starts work), approver (approves plans, publishes), admin (settings and
      secret references); every action is recorded with the person who took it.
- [x] AC3: Links in Jira comments open the ticket or run in the team console.
- [x] AC4: The server mode never installs tools and never shows a secret value.

### REQ-WEB-18 · Readable console layout

- Status: implemented
- Priority: should
- Stage: 7
- Related: REQ-WEB-01, REQ-WEB-12, REQ-WEB-13, INV-1, INV-6
- Note: accepted by the owner on 2026-12-18 before the first real project: the pages were one long column of forms.
  Modelled on the layout of ARTEX (sidebar, cards, status badges, tabs).

The console reads like an application: you see where you are, what the result is, and what to do next.

**Acceptance criteria**

- [x] AC1: Every page has a sidebar with all projects and the current project's sections (tickets, explore,
      environments, settings, cost, secrets), and a top bar with the path to the page.
- [x] AC2: A status is a badge with its name in words and a colour per status, in light and dark mode; colour is never
      the only sign.
- [x] AC3: A run page leads with its result: the decision of the matrix, the counts of cases per status computed from
      the run's results, and tabs to its live view, logs, agent activity, baselines, plan review and report. The
      matrix is shown as a table, and a case's status in it comes from the run's results, never from the matrix text.
- [x] AC4: Actions are grouped in cards with labelled fields; rarely used groups are folded until opened, and the
      next step of a ticket is the most prominent action.
- [x] AC5: The layout needs no script and stays usable on a narrow window (the sidebar moves above the content).
