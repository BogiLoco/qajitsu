# The pipeline: from a ticket to a published verdict

This page follows one ticket through QAJitsu, stage by stage, and names the code that owns each step. The short map
is in [overview.md](overview.md); the rules each stage must keep are in [trust-model.md](trust-model.md).

## Who drives it

There is no orchestrating agent. Each stage is a `qj` command (`packages/cli/src/commands/*.ts`) that reads the run
folder, does its work and records a checkpoint in `run.json` (invariant 9). A person, CI, the web console or the Jira
workflow loop starts the commands; the web console starts them as detached `qj` processes, so a stage behaves the same
whoever started it ([ADR-0020](../adr/0020-console-jobs.md)).

```text
qj fetch ──> qj plan ──> (person or approval flow) ──> approve ──> qj run ──> qj publish
   │            │                                          │            │            │
 ticket/,     analysis.json,                         plan.approved   specs/,      Jira comment,
 repos/,      plan/plan.vN.yaml                      .yaml + hash    results/,    transition,
 imported/,   (+ questions)                          (frozen)        evidence/,   notifications
 map/                                                                report/,
                                                                     certificate/
```

`run.json` (`RunRecordSchema` in `packages/core/src/workspace/run-workspace.ts`) holds the lifecycle
(`created`, `running`, `completed`, `failed`), the current stage, the repository commits the run analysed, and the
ordered `checkpoints` that `qj resume` uses (REQ-WS-04). One process works on a run at a time: `run.lock` names its pid,
and a second process is refused while that pid is alive.

## Phase A: planning (agents, checked by code)

| Stage   | Command                                                | What happens                                                                                                                                                                                                                                                                                        | Owner                                                                 |
| ------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| fetch   | `qj fetch <TICKET>`                                    | Snapshot of the ticket, linked PRs/MRs, diffs and repositories at the change's commit, the tests repository, imported manual cases, the application map near the change. The snapshot is never fetched again during the run (REQ-CTX-01).                                                           | code, ticket and code-host plugins                                    |
| analyse | part of `qj plan`                                      | The analyst agent reads the snapshot and the knowledge base and writes `analysis.json`: test types, risks, affected endpoints and screens.                                                                                                                                                          | `analyst` role, `packages/agents`                                     |
| plan    | `qj plan <TICKET>`                                     | The planner writes `plan/plan.vN.yaml` and a Markdown view: cases, steps, expected values with their sources, test data, waits, manual steps. Code checks every citation (ticket, diff, knowledge quote, imported case, map entry) and flags values it cannot trace; `--depth` keeps cases by risk. | `planner` role, verifier `plan-quality`                               |
| review  | `qj plan` review loop or the console                   | A person (or the configured approval flow) reads the plan, accepts it, asks for a revision with reasons, or edits it. Every version stays on disk.                                                                                                                                                  | person, [ADR-0010](../adr/0010-approval-flow-with-model-approvers.md) |
| approve | `qj approve <TICKET> --version <n>` or the review loop | The chosen version is copied to `plan.approved.yaml` and its SHA-256 is written to `run.json` and the journal. From here the plan is frozen (invariant 3).                                                                                                                                          | code                                                                  |

## Phase B: execution (code and runners)

`qj run` (`runRun` in `packages/cli/src/commands/run.ts`) does the following, in this order:

```mermaid
sequenceDiagram
    participant R as qj run
    participant A as Author agent
    participant E as Environment
    participant P as Trusted parent and runners
    participant V as Verifier
    participant O as Outbox and telemetry
    R->>R: admission: ledger, approved plan, context unchanged
    R->>E: health and readiness, or build it
    alt not healthy or not ready
        R->>V: every case BLOCKED with the reason
    else ready
        R->>E: record what the app shows
        R->>A: approved plan and recorded pages
        A-->>R: specs
        R->>R: static checks, typecheck: a bad spec is BLOCKED
        loop lanes and matrix
            R->>P: run case attempts
            P->>E: calls, browsers, devices
            P-->>R: results and evidence via steps
        end
        R->>V: auditor and canary, downgrade only
    end
    R->>V: compute verdict from files
    V-->>R: statuses, then reports and hints
    R->>V: seal, certificate when a key is set
    R->>E: teardown and cleanup by policy
    R->>O: run ended, telemetry
```

1. **Admission.** The spend ledger must match the journals (REQ-FLOW-06), the approved plan must be the one the
   journal recorded as approved (invariant 3), the environment and secrets must not have changed since approval
   (REQ-PRJ-06), and the chosen cases and live-view options are checked before anything starts.
2. **Environment.** `--env <profile|URL>`, `--build` (Docker Compose from the change's worktree), or the environment
   `qj env up` already started. Health, then readiness: the deployed commit must be the change or contain it,
   migrations and feature flags as the profile says (REQ-ENV-02). Not healthy or not ready: every case is BLOCKED with
   the reason and nothing runs.
3. **Specs.** Code first records what the running application shows (each web case's pages, the first screen of a
   native app) and gives it to the author as untrusted data. The author agent then writes executable specs from the
   approved plan (`specs/`); with `--no-author` the specs an external agent handed in through `qj spec` are used
   instead ([ADR-0021](../adr/0021-mcp-server-for-external-agents.md)). Code checks every spec before it runs: they compile, they read expected values only through `plan.expect(...)` (invariant 4), and every planned
   expectation has a `verify()`. A spec that fails these checks makes its case BLOCKED.
4. **Cases.** The trusted parent process performs every API call and drives every browser and device; the spec runs
   sandboxed and only asks it to act ([ADR-0004](../adr/0004-trusted-parent-drives-api-and-browser.md)). Lanes run
   API, web and mobile cases at once; the matrix repeats web cases per browser, viewport and locale. Each attempt
   records steps, checks and evidence through `@qajitsu/steps`. A healer may repair selectors and waits of a broken web
   spec; the assertion lock rejects any change to a `verify()` call.
5. **Verdict.** `computeVerdict` reads `results/` and the evidence manifest and computes every status (invariant 1).
   The auditor model reviews PASSED cases and the canary re-runs one case with an inverted expectation; both can only
   downgrade (invariant 5).
6. **Reports.** Matrix, `report.html`, JUnit and the Jira comment draft are rendered from the computed verdict
   (invariant 6). Failure hints and BLOCKED hints are added next to the results; they never change a status.
7. **Seal and certificate.** Results, specs and the evidence manifest are sealed with their hashes; with a signing key
   the run gets a signed certificate at once, so nothing can change between the verdict and the certificate.
8. **After the verdict.** The teardown hook, cleanup of the environment and its generated `.env` files, the
   "run ended" notification from the outbox, telemetry export. None of these can change the verdict: they run after it
   exists, and their failures are warnings.

A cancel (`control/cancel.json`, from the console or `qj cancel`) aborts the run-wide signal: no new attempt starts,
the attempt in progress is BLOCKED (FAILED when an earlier attempt already failed an assertion), cases not started
are NOT_RUN, finished cases keep their statuses. Gates and the
report still run, publishing is refused and the exit code is never 0.

## Publishing

`qj publish <TICKET>` renders the Jira comment from the computed results, shows a preview, and posts it only after
the publish gates pass and a person confirms. The gates (`packages/verifier`) refuse to publish when any of these
fails:

| Gate                                 | Refuses when                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| `approved-plan-unchanged`            | `plan.approved.yaml` does not hash to the approved SHA-256                        |
| `approval-intact`                    | an approval record in `run.json` or the journal was changed or is missing         |
| `every-approved-case-has-one-status` | a case of the approved plan has no status, or more than one                       |
| `results-valid`                      | a result file does not parse against its schema                                   |
| `passed-is-proven`                   | a PASSED case lacks its verified expectations or its evidence                     |
| `failed-is-explained`                | a FAILED case has no failing expectation behind it                                |
| `evidence-listed`, `manifest-intact` | an evidence file is missing from the manifest, or its hash differs                |
| `journal-intact`                     | the journal's hash chain is broken or does not match the anchors in `run.json`    |
| `run-sealed`                         | the seal of results, specs and manifest does not match the files                  |
| `checks-intact`, `audit-collected`   | an auditor or canary record was changed, or a batched audit was not collected yet |
| `no-secrets`                         | the secret scan finds a secret value in anything that would leave the machine     |
| `run-not-cancelled`                  | a person cancelled the run                                                        |

After publishing, the Jira workflow plugin can move the ticket by the computed result
([guides/jira-workflow.md](../guides/jira-workflow.md)), and notifications tell the people who wait.

## Resuming and re-running

- `qj resume <TICKET>` continues a run from its last checkpoint; an interrupted console job offers the same.
- A new run of the same ticket gets a new `RUN_ID`; earlier runs stay as they were (`qj runs`, retention by
  `qj clean` and `qj gc`).
- `qj reproduce <run or certificate>` runs a certified run's frozen plan and specs again, without agents, and compares
  case by case. `qj regression` does the same for the packs `qj promote` put in the tests repository.

## Where the code is

| Concern                                      | Code                                                                                       |
| -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Run folder, `run.json`, locks                | `packages/core/src/workspace/`                                                             |
| Stage commands                               | `packages/cli/src/commands/{fetch,plan,approve,run,publish,resume}.ts`                     |
| Agent loop and roles                         | `packages/agents`                                                                          |
| Model calls and their context                | `packages/models`, `packages/core/src/context/` ([context-manager.md](context-manager.md)) |
| Tool guard and journal                       | `packages/guard`                                                                           |
| Steps, masking, evidence                     | `packages/steps`                                                                           |
| Statuses, gates, assertion lock, certificate | `packages/verifier`                                                                        |
| Reports                                      | `packages/report`                                                                          |
| Integrations                                 | `packages/adapters/*`, loaded as plugins ([plugins.md](plugins.md))                        |
