# Regression and release

The work spent testing one ticket should keep paying off: the cases that passed become a regression suite, that suite
runs on every new version without models, and the release decision is made from computed results across every ticket.

Commands: `qj promote`, `qj regression`, `qj run --fix-check`, `qj retest`, `qj release-check`, `qj release` ([cli/commands.md](../cli/commands.md)).

## Regression suite from tickets

**How it works.** `qj promote SHOP-482` proposes the run's PASSED cases as a pull or merge request to the project's
tests repository (`role: tests`). Statuses and gates are computed exactly as for publishing, and only a PASSED case
whose spec is byte for byte the one that passed (hash recorded by the runner and in the journal) is promoted. The pack in
`<promote_dir>/SHOP-482/` holds the unchanged specs, `expectations.yaml` (the approved plan's cases with its SHA-256,
approver and run) and a README, scanned for secrets. The branch is `qajitsu/<ticket>-<run-id>`; nothing is pushed
without confirmation, and `--dry-run` only writes the pack locally.

**Why.** Regression suites rot because writing them is extra work after the ticket is done. Promoting what already
passed, with its approved expectations attached, makes the suite a by-product of testing tickets.

**Use cases.** After a sprint, the QA lead promotes the cases of every Done ticket; the tests repository's own review
process decides what to merge.

## Regression runs

**How it works.** `qj regression --env staging` runs the promoted packs again on a new version, without any agent or
model: no writing, healing, auditing or triage. Every spec is checked against its SHA-256 and the expected values
against the plan's hash before it runs; a mismatch makes the case BLOCKED with the reason. Each pack becomes a run of
its ticket with the same sandboxed runners. The suite report (`exports/regression/<time>/`: Markdown, `report.html`,
`junit.xml`) names as regressions the cases that passed when promoted and fail now; packs that cannot be read never
count as passed. The console runs regression packs as a job from the project's page.

```mermaid
flowchart TD
    A["qj regression --env staging"] --> B["Check out the tests repository<br/>at its default ref"]
    B --> C["For each pack: one run of its ticket"]
    C --> H{"Spec and expectations match<br/>their SHA-256 in the pack?"}
    H -- "no" --> BL["Case BLOCKED: changed since promotion"]
    H -- "yes" --> R["Run unchanged, no models:<br/>no authoring, healing, audit or triage"]
    R --> S{"Passed when promoted,<br/>fails now?"}
    S -- "yes" --> RG["Named as a regression"]
    S -- "no" --> OK["Same as before"]
    BL --> REP["Suite report: regression.md, report.html, junit.xml"]
    RG --> REP
    OK --> REP
```

**Why.** A regression suite must be cheap, fast and deterministic, so it runs without models. And it must be the suite
that was approved, so an edited spec or a changed expectation is caught, not run.

**Use cases.** Every night, CI runs `qj regression` against staging; a case that passed for SHOP-482 in March and fails
now is reported as a regression with the original ticket attached.

## Bug fix verification

**How it works.** For a Bug ticket the planner marks the cases that reproduce the defect. `qj run SHOP-482 --build
--fix-check` runs them on the commit before the fix, where they must FAIL, and with the fix, where they must PASS,
with the same approved plan and specs. The report and the ticket comment show both side by side, with the versions that
changed between them.

**Why.** A test that passes after a fix proves nothing if it also passed before it. Seeing it fail first proves the
test actually detects the bug.

**Use cases.** A developer says "fixed"; the fix check shows TC-01 failing on the parent commit and passing on the
fix, which is what the reviewer needs to approve the merge.

## Retest of known failures

**How it works.** `qj retest --env staging` takes the latest full run of every ticket and runs its FAILED cases again on
the version that is there now, with the same approved steps and exactly the spec that failed, without models. The report
says per case: fixed, still failing, returned (it passed in an earlier retest) or not verified with the reason, and
shows its status on every version tested. A case that passes on the same version it failed on is not called fixed. A
retest covers only the failed cases, so it never replaces the ticket's own run in `qj publish` or `qj release`.

**Why.** "All bugs are fixed" arrives as one message about many tickets. Checking them by hand means finding every run,
and a test edited on the way can hide a bug that is still there.

**Use cases.** A new build of the app lands with nine fixes; one command shows seven fixed, one still failing and one
that came back since the previous build.

## Release check of a mobile app

**How it works.** `qj release-check --build` builds the Android release from a clean checkout and reads the file: who
signed it, its permissions, whether it can be debugged, which server addresses are in it, whether Android backs up its
data. Then it installs it on an emulator, checks that it stays open without a crash, and opens the configured links
(terms, privacy policy). Every check is OK, PROBLEM or NOT CHECKED with the observed and expected value, and code
computes READY, NOT READY or INCOMPLETE.

**Why.** Tests run on a debug build. An app can pass all of them while its release build crashes at startup, does not
build on another machine, is signed with the debug key or talks to a developer's laptop.

**Use cases.** Before an upload to the store; nightly on the main branch, so a broken release build shows the next
morning. It says nothing about features: that is `qj release`.

## Release readiness

**How it works.** `qj release 2.4.0` (or `--sprint "Sprint 12"`) lists every ticket of the fix version or sprint with its
latest executed run, evaluated by the same code as publishing: status counts, open FAILED, FLAKY, BLOCKED,
NEEDS_REVIEW and NOT_RUN cases, tickets never tested, and runs whose publish gates fail. A ticket is ready only when its
run is trusted and every case PASSED; a ticket without a run is never ready, and a run on an unconfirmed environment
never counts as verified. The report is written to `exports/releases/` and, after a preview, can be posted to a ticket
with `--publish`. The exit code is `1` when the release is not ready.

```mermaid
flowchart TD
    A["qj release 2.4.0"] --> B["Tickets of the fix version from Jira"]
    B --> C["For each ticket: its latest executed run"]
    C --> D{"Has a run?"}
    D -- "no" --> NR["Not ready: never tested"]
    D -- "yes" --> G{"Publish gates pass and<br/>environment confirmed?"}
    G -- "no" --> NU["Not ready: run not trusted"]
    G -- "yes" --> P{"Every case PASSED?"}
    P -- "no" --> NO["Not ready: open cases listed"]
    P -- "yes" --> RD["Ready"]
    NR --> REP["exports/releases/2.4.0.md,<br/>exit 1 when anything is not ready"]
    NU --> REP
    NO --> REP
    RD --> REP
```

**Why.** "Are we ready to release?" is usually answered from memory in a meeting. A computed answer over every ticket,
with the reasons for every "no", is faster and harder to argue with.

**Use cases.** Before a release meeting, the release manager runs `qj release 2.4.0 --publish REL-12` and the meeting
starts from the list of three tickets that are not ready and why.
