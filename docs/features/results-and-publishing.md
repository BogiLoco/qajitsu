# Results, reports and publishing

After a run, code computes a status for every case and renders every report from those statuses. The features on
this page help people understand a result quickly and get it to where the team works: the ticket, a bug tracker, a
chat channel or an inbox. None of them can change a status.

Commands: `qj evidence`, `qj publish`, `qj bug`, `qj logs` ([cli/publish.md](../cli/publish.md)).

## Statuses and exit codes

**How it works.** Six statuses, all computed by code from runner output (invariant 1):

| Status         | Meaning                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| `PASSED`       | every step ran, every planned expectation was verified and matched, evidence complete, nothing doubted |
| `FAILED`       | an expected value from the plan did not match: a finding (a bug or a wrong expectation)                |
| `FLAKY`        | failed first, passed on a retry                                                                        |
| `BLOCKED`      | could not be tested: environment down, no valid spec, device unavailable, budget spent                 |
| `NOT_RUN`      | in the approved plan but not executed                                                                  |
| `NEEDS_REVIEW` | ran, but a person must look: healed spec, missing evidence, auditor or canary doubt                    |

Exit codes: `0` all passed, `1` any FAILED, `2` otherwise not all passed, `3` configuration or framework error.

```mermaid
flowchart TD
    A["Case in the approved plan"] --> R{"Executed?"}
    R -- "no" --> NR["NOT_RUN"]
    R -- "yes" --> E{"Could it be judged?<br/>environment up, valid spec,<br/>device, budget"}
    E -- "no" --> BL["BLOCKED"]
    E -- "yes" --> M{"Every planned expectation<br/>verified and matched?"}
    M -- "no, also on the retry" --> F["FAILED"]
    M -- "only on a retry" --> FL["FLAKY"]
    M -- "yes" --> EV{"Evidence complete, no heal,<br/>auditor and canary agree?"}
    EV -- "no" --> NRV["NEEDS_REVIEW"]
    EV -- "yes" --> P["PASSED"]
```

**Why.** A status that a model could set would be worth nothing. And "unknown" must never look like "passed": a
crashed runner, missing evidence or a broken environment give BLOCKED, never PASSED.

## Reports

**How it works.** Every run writes `report/report.html` (timeline, transition graph, per-case steps with evidence),
matrices in Markdown, CSV and XLSX, `junit.xml` and an evidence zip. `qj evidence SHOP-482 --failed` opens what a
failure left behind; the console shows the same files. Counts and statuses come from the computed results, and
model-written summary text is checked against them and rejected on a mismatch (invariant 6). Every run records the
versions of the tools and models it used.

**Why.** A report people forward must be right about the numbers, and must let a developer reproduce a failure
without asking the tester.

**Use cases.** A developer opens `report.html` from the Jira comment, finds TC-03's expected and actual values, the
failing request and the screenshot, and fixes the bug without a meeting.

## Failures marked on screenshots

**How it works.** A failed web or mobile step gets a copy of its screenshot with a numbered red box around each
failing element (wrong text, disabled, hidden) and each region that changed against the visual baseline. A missing
element is named in the notes; an element outside the visible screenshot is named instead of drawn. Boxes come from
the plan's element checks and visual checks, scaled to the screenshot. They are drawn by code from the failed checks.

**Why.** "Expected 'Total: 41.00', got 'Total: 45.00'" is precise but slow to find on a busy page. A box makes the
failure obvious at a glance.

## Failure hints and BLOCKED hints

**How it works.** Every FAILED case gets a suggested cause (product bug, test bug, environment, data) citing the steps,
assertions, evidence or logs behind it; code drops hints without real evidence. Every BLOCKED case gets the likely
cause (spec, plan, environment, tooling, configuration) and the next step to take. Both are printed under the result
table of `qj run` and shown in the matrix and report, apart from the statuses.

**Why.** Most of the time spent on a failed run goes into triage. A hint that cites evidence shortens it; a hint
that could change a status would make the status negotiable, so it cannot.

**Use cases.** A BLOCKED case says "environment: the login for `user:admin` returned 401 (S1, request 3); check the
account's password in the secret provider".

## Passive observations

**How it works.** While web cases run, QAJitsu records browser console errors, 4xx and 5xx responses and axe-core
accessibility violations on every visited page. They appear in `report.html` and the ticket comment in their own
section and never change a status or a count. `observations:` in the project config switches checks off or ignores
known entries.

**Why.** A case that passes while the page logs a JavaScript error, or an image without alternative text, is worth
knowing about, but it is not what the plan tested.

## Publishing to Jira

**How it works.** `qj publish SHOP-482` recomputes everything from disk, renders the comment from the computed results
only (run id, environment and deployed commit, tested commits, plan version, summary and matrix, every failure with
expected versus actual, and the command that reproduces it), attaches the evidence zip and failure media, runs the
secret scan and the publish gates, and shows a preview that needs a confirmation (`--auto-publish` in CI). Publishing
the same run again updates its comment; a new run adds a new comment. Jira Cloud, Jira Data Center, or files for
offline use; oversized attachments can go to S3-compatible storage with expiring links. Details:
[cli/publish.md](../cli/publish.md), gates: [architecture/pipeline.md](../architecture/pipeline.md#publishing).

```mermaid
flowchart TD
    A["qj publish SHOP-482"] --> B["Recompute statuses from disk,<br/>re-hash evidence and the approved plan"]
    B --> G{"Publish gates pass?"}
    G -- "no" --> X["Nothing published, the failed gate is named"]
    G -- "yes" --> S{"Secret scan clean?"}
    S -- "no" --> X
    S -- "yes" --> PV["Preview of the comment"]
    PV --> C{"person confirms?<br/>or --auto-publish in CI"}
    C -- "no" --> X2["Exit 2, nothing published"]
    C -- "yes" --> J["Post or update the Jira comment,<br/>attach the evidence zip"]
    J --> T["Workflow: move the ticket by the computed result"]
    PV -.-> N["Notification: a publish preview waits for a person"]
```

**Why.** The ticket is where the decision to ship is made. Putting a computed, gated, reproducible result there, and
nothing a gate refused, is the point of the whole pipeline.

## Your Jira workflow

**How it works.** Map your status names to roles, and QAJitsu moves the ticket by the computed result after publishing,
sends a ticket that is not ready to "needs info", keeps one run per ticket and a daily limit, and takes plan approval
from ticket comments (`/qj approve v2`, `/qj revise`, `/qj reject`) by members of a Jira group only, with reminders.
Silence never approves. `qj workflow poll` or `qj workflow serve` follow the tickets
([guides/jira-workflow.md](../guides/jira-workflow.md)).

**Why.** Teams already run their process in Jira. Moving tickets by the computed result, and taking approvals
only from the right people, fits QAJitsu into that process instead of adding a second one.

**Use cases.** Tickets that reach "Ready for QA" are fetched and planned automatically; the plan waits for a QA lead's
`/qj approve v1` comment; a run with a FAILED case sends the ticket back to "In Progress".

## Bug reports from failures

**How it works.** `qj bug SHOP-482` searches for similar open bugs first, then creates a bug written by code from the
run (steps from the plan and the runner record, expected versus actual, tested version, environment, evidence by hash)
and links it to the ticket, or links the failure to an existing bug. Always after a confirmation. `qj explore bug` does
the same for an exploratory observation.

**Why.** A bug report written from the run record is complete and reproducible, and searching first avoids five
duplicates of the same defect.

## Notifications

**How it works.** `notifications.channels` sends messages to Slack, Microsoft Teams, e-mail (SMTP) or any webhook when
a plan waits for approval, a manual step or a publish preview waits for a person, the plan has questions for the
ticket's author, and when a run ends. Each channel chooses its events. The text is written by code, with counts from
the computed results and a link into the console, and every value is masked. Messages wait in an outbox
(`notifications/` in the runs folder) and are delivered after the command's work, or every minute by a running
console; a failed delivery is retried with backoff and never changes or delays a run. Channel URLs and SMTP passwords
are `secret://` references ([ADR-0022](../adr/0022-notifications.md)).

```yaml
notifications:
  console_url: https://qa.example.com
  channels:
    - { name: qa-team, type: slack, url: secret://env/SLACK_WEBHOOK_URL, on: [plan-approval, run-ended] }
    - name: qa-mail
      type: email
      host: smtp.example.com
      username: qa-bot
      password: secret://env/SMTP_PASSWORD
      from: qa-bot@example.com
      to: [qa-team@example.com]
```

```mermaid
sequenceDiagram
    participant CMD as qj command or console job
    participant O as Outbox
    participant D as Delivery
    participant PL as notify plugin
    participant CH as Slack, Teams, webhook or SMTP
    CMD->>O: message written by code, masked, one per channel
    Note over CMD: the command goes on, it never waits
    D->>O: due messages, after the command or every minute from a console
    D->>PL: send, with a time limit
    PL->>CH: post or mail
    alt delivered
        D->>O: move to sent
    else failed
        D->>O: keep with the error and the next attempt, backoff up to an hour
        Note over D,O: after ten attempts it moves to failed and is logged
    end
```

**Why.** Most delays in QA are waiting: for an approval, an answer, a person to notice a run finished. A message at
the right moment removes the wait without anyone watching a terminal.

**Use cases.** A plan is ready at night; the QA lead sees the Teams message in the morning, opens the link and
approves it in the console.
