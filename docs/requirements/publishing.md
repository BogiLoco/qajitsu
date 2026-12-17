# Publishing results (PUB)

How results and evidence reach Jira and the people who need them.

### REQ-PUB-01 · Jira comment

- Status: implemented
- Priority: must
- Stage: 4
- Related: REQ-EVD-04, REQ-VER-07, REQ-VER-10

**Acceptance criteria**

- [x] AC1: Header: run id, date, environment, tested SHAs and build, executor, plan version.
- [x] AC2: Summary counts and the matrix.
- [x] AC3: Per failure: step, expected vs actual, names of the screenshot and video attachments.
- [x] AC4: A local reproduction command, e.g. `qajitsu evidence SHOP-482 --run <id> --failed`.

### REQ-PUB-02 · Attachments

- Status: implemented
- Priority: must
- Stage: 4
- Related: REQ-EVD-06, REQ-PRJ-10, REQ-GEN-11, REQ-PUB-11, INV-7, INV-8
- Note: on 2026-11-18 the owner moved Azure Blob Storage out of AC3 to REQ-PUB-11 (later): the MVP needs S3 (AWS, MinIO and other S3-compatible stores, plugin `evidence-s3`) only. The S3 link carries the access key id (masked everywhere else), never the secret.

**Acceptance criteria**

- [x] AC1: `<TICKET>_<RUN-ID>_evidence.zip` with the evidence folder, `report.html` and manifest, created in the project's `exports/` (REQ-PRJ-10).
- [x] AC2: Failure screenshots and videos attached individually so they are visible without unzipping.
- [x] AC3: Sizes checked against the instance limit; oversized files go to object storage (S3, MinIO and other S3-compatible stores) with a time-limited link.

### REQ-PUB-03 · Jira Cloud and Data Center

- Status: implemented
- Priority: should
- Stage: 4
- Related: REQ-CTX-01

**Acceptance criteria**

- [x] AC1: Cloud: REST API v3, comments in Atlassian Document Format, attachments with `X-Atlassian-Token: no-check`.
- [x] AC2: Data Center: REST API v2 with wiki markup (later stage).

### REQ-PUB-04 · Idempotent publishing

- Status: implemented
- Priority: must
- Stage: 4
- Related: REQ-WS-01

**Acceptance criteria**

- [x] AC1: The comment id is stored in `run.json`; publishing the same run again updates the comment.
- [x] AC2: A new run adds a new comment; earlier comments stay as history.

### REQ-PUB-05 · Optional integrations

- Status: deferred
- Priority: could
- Stage: later
- Related: REQ-CI-04

Deferred: AC1-AC3 (Xray/Zephyr import, draft bug tickets, ticket transitions) are parked; AC4 is done. Bug drafts continue in REQ-PUB-07.

**Acceptance criteria**

- [ ] AC1: Import results into Xray or Zephyr Scale.
- [ ] AC2: Draft bug tickets for FAILED cases, created only after user confirmation.
- [ ] AC3: Transition the ticket status after a run (configurable).
- [x] AC4: Short result comment on the PR/MR.

### REQ-PUB-06 · Failure videos and evidence for the user

- Status: implemented
- Priority: must
- Stage: 5
- Related: REQ-EVD-02, REQ-OBS-02, REQ-PRJ-10

**Acceptance criteria**

- [x] AC1: `qajitsu evidence <TICKET>` opens `report.html` of the latest run.
- [x] AC2: `--failed` opens failure videos in the system player; `--trace <case>` opens Playwright Trace Viewer.
- [x] AC3: `qajitsu pull <TICKET> --run <id>` downloads evidence of a CI run from Jira or object storage.

### REQ-PUB-07 · Bug reports from failed cases

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-PUB-05, REQ-PUB-03, INV-6, INV-8

Extends REQ-PUB-05/AC2 (draft bug tickets).

**Acceptance criteria**

- [x] AC1: Before drafting, QAJitsu searches Jira for similar open bugs (project, component, key words from the failure) and shows matches; the user can link to an existing bug instead.
- [x] AC2: Steps to reproduce come from the run's journal and results, not from agent text; expected values come from the plan.
- [x] AC3: The draft includes the tested version (commit, build), environment, browser or device, and evidence references by hash.
- [x] AC4: The bug is created only after user confirmation and linked to the tested ticket; nothing is created in CI without an explicit setting.
- [x] AC5: Everything goes through masking before it reaches Jira.

### REQ-PUB-08 · Promote ticket cases to the regression suite

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-CTX-06, REQ-EXEC-01, INV-4

Work spent on one ticket builds the regression suite instead of being lost.

**Acceptance criteria**

- [x] AC1: `qj promote <TICKET> [--cases TC-01,TC-03]` opens a PR/MR in the tests repository with the selected specs.
- [x] AC2: Only cases that were PASSED in a run of the approved plan can be promoted; others are refused with the reason.
- [x] AC3: Promoted specs keep their expectations from the plan and follow the tests repository's conventions; the PR/MR links the ticket and the run.
- [x] AC4: Nothing is pushed without user confirmation.

### REQ-PUB-09 · Release readiness report

- Status: implemented
- Priority: could
- Stage: later
- Related: INV-6, REQ-VER-08, REQ-PUB-01

**Acceptance criteria**

- [x] AC1: `qj release <fixVersion | sprint>` collects the tickets and their latest runs into one report.
- [x] AC2: The report shows per ticket the status counts, open FAILED and NEEDS_REVIEW cases, and tickets with no run.
- [x] AC3: All numbers are computed from structured results; a ticket without results is never counted as passed.
- [x] AC4: The report can be published to Jira (a version page or comment) after preview.

### REQ-PUB-10 · GO / NO-GO decision computed from the matrix

- Status: implemented
- Priority: should
- Stage: 4
- Related: REQ-EVD-04, REQ-VER-08, REQ-PUB-09, REQ-FLOW-04, INV-1, INV-6
- Note: accepted by the owner on 2026-10-21 and implemented; AC5 holds until the Jira workflow (REQ-FLOW-04) exists: the decision is shown, nothing acts on it.

A decision per ticket; REQ-PUB-09 is the readiness of a whole release.

**Acceptance criteria**

- [x] AC1: Every report ends with a decision: GO, NO-GO or NO DECISION, computed by code from the matrix and a project decision policy.
- [x] AC2: Default policy: GO only if every case is PASSED; any FAILED in a must-have (P0) case is NO-GO; any BLOCKED, NOT_RUN, NEEDS_REVIEW or FLAKY in a P0 case is NO DECISION.
- [x] AC3: The policy (case priorities, tolerated statuses for lower priorities) is versioned project configuration; the version used is recorded in the report.
- [x] AC4: The decision lists the cases that caused it; an agent may explain them in text, and that text is validated against the computed decision (REQ-VER-08).
- [x] AC5: The decision is advisory for the Jira workflow (REQ-FLOW-04) and never overrides a human sign-off rule.

### REQ-PUB-11 · Oversized attachments on Azure Blob Storage

- Status: proposed
- Priority: could
- Stage: later
- Related: REQ-PUB-02, REQ-GEN-11, INV-7, INV-8, INV-12
- Note: split from REQ-PUB-02/AC3 by the owner on 2026-11-18; built when a project keeps its files on Azure. A plugin of its own (`evidence-azure`, REQ-GEN-11/AC11).

**Acceptance criteria**

- [ ] AC1: `publish.oversized` with `type: azure-blob` (account, container, prefix, optional endpoint for Azurite, the account key as `secret://`, `link_hours`) uploads a file over the limit after the preview is confirmed, as REQ-PUB-02/AC3 does for S3.
- [ ] AC2: The comment links the file with a read-only service SAS for that one blob, valid for `link_hours`; the account key never leaves the secret provider and is masked everywhere (INV-8).
- [ ] AC3: The endpoint must be https (plain http only on localhost); a refused upload stops publishing with the storage's error code, never a link to a file that is not there.

### REQ-PUB-12 · Notifications

- Status: implemented
- Priority: should
- Stage: later
- Related: REQ-WEB-12, REQ-FLOW-04, REQ-GEN-11, REQ-CFG-06, INV-6, INV-8
- Note: accepted by the owner on 2026-12-06 with the web console plan: what waits for a person reaches them where they
  are. Slack, Microsoft Teams and webhooks through the notify-webhook plugin, e-mail through the notify-email plugin
  (SMTP), ADR-0022.

**Acceptance criteria**

- [x] AC1: A project can notify Slack, Microsoft Teams, e-mail or a webhook when something waits for a person (a plan
      to approve, a manual step, a publish preview, a question to the ticket's author) and when a run ends.
- [x] AC2: A message names the project, the ticket and what is needed, links to the item in the console, and takes its
      counts and statuses from the computed results.
- [x] AC3: No secret, evidence content or page text goes into a message; every value passes the masking layer.
- [x] AC4: A notification that cannot be delivered is logged and retried; it never changes or delays a run.
- [x] AC5: Each channel is a plugin (REQ-GEN-11) configured per project with `secret://` references.
