# Everyday flows

The other feature pages explain one area each. This page shows how they fit together in the situations people
actually meet when they use QAJitsu: setting up a project, testing a ticket from the terminal, from the console,
hands-off from Jira or in CI, exploring first, verifying a bug fix, working out why a run failed, and getting from tickets
to a release. Each flow is a diagram, followed by the commands it uses.

Legend used in the diagrams: **person** steps are what someone does, **QAJitsu** steps are code, **agent** steps are
model work that code checks before it counts.

## 1. Setting up a project

```mermaid
flowchart TD
    A["Install qj"] --> B["qj init shop<br/>creates or links .qa/"]
    B --> C["Edit .qa/qa.project.yaml<br/>ticket system, repositories, models"]
    C --> D["Add an environment profile<br/>.qa/envs/staging.yaml"]
    D --> E["Put secrets in .env.local<br/>or a secret provider"]
    E --> F["qj setup<br/>browsers, Docker, Android tools, plugins"]
    F --> G["qj doctor and qj env check"]
    G --> H{"Everything ready?"}
    H -- "no: missing tool, plugin or variable" --> I["Follow the printed command"]
    I --> G
    H -- "yes" --> J["Optional: qj knowledge add docs/"]
    J --> K["Test the first ticket"]
```

1. `qj init shop` detects what it can and asks for the ticket system; `--qa-dir` links an existing `.qa/` folder.
2. Configuration in `.qa/` is committed and never holds a secret; secrets are `secret://` references.
3. `qj setup` installs only what the project needs, at tested versions; `qj doctor` names anything still missing with
   the command that fixes it. Details: [operations.md](operations.md).

## 2. Testing one ticket from the terminal

The flow most people use every day.

```mermaid
flowchart TD
    F["qj fetch SHOP-482<br/>ticket, PRs, diffs, repos at the change's commit"] --> P["qj plan SHOP-482"]
    P --> AN["agent: analyst and planner<br/>write plan v1"]
    AN --> CK["QAJitsu: checks sources,<br/>checkable values, coverage"]
    CK --> R{"person: review"}
    R -- "revise: what should change" --> AN
    R -- "edit in $EDITOR" --> CK
    R -- "accept" --> AP["QAJitsu: plan frozen<br/>plan.approved.yaml + SHA-256"]
    AP --> RUN["qj run SHOP-482 --env staging"]
    RUN --> RES["QAJitsu: statuses, gates,<br/>report.html, matrix"]
    RES --> D{"All PASSED?"}
    D -- "yes" --> PUB["qj publish SHOP-482<br/>preview, confirm, Jira comment"]
    D -- "FAILED" --> T["Triage: flow 7"]
    T --> PUB
    PUB --> OPT["Optional: qj bug, qj promote"]
    OPT --> CL["qj clean SHOP-482"]
```

| Step     | Command                                      | Waits for a person?         |
| -------- | -------------------------------------------- | --------------------------- |
| fetch    | `qj fetch SHOP-482`                          | no                          |
| plan     | `qj plan SHOP-482`                           | yes: accept, revise or edit |
| approve  | accepting in the review, or `qj approve`     | it is the person's decision |
| run      | `qj run SHOP-482 --env staging` or `--build` | only for manual steps       |
| publish  | `qj publish SHOP-482`                        | yes: the preview            |
| clean up | `qj clean SHOP-482`                          | no                          |

Details: [planning.md](planning.md), [running-tests.md](running-tests.md),
[results-and-publishing.md](results-and-publishing.md).

## 3. The same ticket from the web console

Every long step is a background job; every question becomes a form; the person can close the tab at any time.

```mermaid
sequenceDiagram
    actor T as Tester
    participant C as Console
    participant J as Job: qj process
    participant R as Run files
    participant N as Slack, Teams or e-mail
    T->>C: Fetch, then Plan on the ticket page
    C->>J: start qj fetch, then qj plan
    J->>R: ticket, plan v1
    J-->>N: plan v1 waits for approval
    T->>C: open the plan review, compare versions
    T->>C: Approve v1
    C->>R: plan.approved.yaml and its hash
    T->>C: Run
    C->>J: start qj run
    J->>R: progress, screenshots, results
    C-->>T: live view of the running cases
    J->>C: question: manual step S3
    C-->>T: form with the instructions
    T->>C: answer: done
    C->>J: reply
    J->>R: statuses, report, certificate
    J-->>N: run ended: 4 PASSED, 1 FAILED
    T->>C: Publish
    C->>J: start qj publish
    J->>C: question: preview of the Jira comment
    T->>C: confirm
    J->>R: comment id stored
```

Details: [console.md](console.md).

## 4. Hands-off from Jira

With a `workflow:` section, QAJitsu picks tickets up by itself, posts the plan to the ticket, takes the approval from a
comment and moves the ticket by the computed result.

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant JI as Jira
    participant W as qj workflow poll or serve
    participant Q as QAJitsu
    actor L as QA lead, approvers group
    Dev->>JI: move SHOP-482 to Ready for QA
    W->>JI: find tickets in the start status
    W->>Q: new run: fetch, readiness, plan
    alt ticket not ready
        Q->>JI: move to Needs info, comment why
    else ticket ready
        Q->>JI: comment with plan v1, move to Plan review
        L->>JI: comment /qj revise add an expired code case
        Q->>JI: comment with plan v2 and its changes
        L->>JI: comment /qj approve v2
        Q->>JI: move to In QA
        Q->>Q: run, statuses, gates
        Q->>JI: results comment and evidence
        alt every case PASSED
            Q->>JI: move to QA passed
        else a case FAILED
            Q->>JI: move to In development, assign the change's author
        else BLOCKED, NEEDS_REVIEW or NOT_RUN
            Q->>JI: stay in In QA, attention label, assign the QA assignee
        end
    end
```

Silence never approves: without an answer QAJitsu reminds, and only members of `approvers_group` decide. Details:
[guides/jira-workflow.md](../guides/jira-workflow.md).

## 5. On a pull request in CI

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant GH as GitHub or GitLab
    participant CI as Pipeline
    actor Rev as Reviewer
    Dev->>GH: add the qa-agent label, or comment /qa
    GH->>CI: plan step
    CI->>CI: qj ci detect, qj fetch, qj plan
    CI->>GH: PR comment with the plan, status qajitsu/SHOP-482 pending
    Rev->>GH: approve the protected environment, or comment /qa approve v1
    GH->>CI: run step
    CI->>CI: qj approve, qj run, qj export
    CI->>GH: PR comment with results, status check, JUnit and artifacts
```

A `/qa revise <text>` comment runs the plan step again with a new version. Start with the status check as information
only, and make it required once FAILED results are reliably real bugs. Details:
[guides/ci-cd.md](../guides/ci-cd.md).

## 6. Exploring before planning

For a vague ticket, or an area nobody has looked at for a while.

```mermaid
flowchart TD
    A["qj env up SHOP-482 --detach<br/>or an allowlisted environment"] --> B["qj explore SHOP-482 --goal ... --check ..."]
    B --> C["agent explores, QAJitsu performs<br/>and records every action"]
    C --> D["Session report: observations O1..,<br/>findings F1.., checklist C1.."]
    D --> E{"person: qj explore review"}
    E -- "reject" --> X["Dropped"]
    E -- "accept" --> F["Accepted items"]
    F --> G["qj plan: cases cite<br/>kind: explore"]
    F --> H["--keep: project knowledge base"]
    F --> I["qj explore promote:<br/>draft plan case"]
    F --> K["qj explore bug:<br/>bug after a duplicate search"]
```

Details: [exploration.md](exploration.md).

## 7. Working out why a run did not pass

```mermaid
flowchart TD
    S{"Case status"} -- "FAILED" --> F1["Read the hint: product bug, test bug,<br/>environment or data, with evidence"]
    S -- "BLOCKED" --> B1["Read the BLOCKED hint:<br/>spec, plan, environment, tooling, configuration"]
    S -- "NEEDS_REVIEW" --> N1["See why: healed spec, auditor doubt,<br/>canary, missing evidence"]
    F1 --> F2["qj evidence SHOP-482 --failed<br/>expected vs actual, screenshot with boxes, requests"]
    F2 --> F3{"What was it?"}
    F3 -- "product bug" --> F4["qj bug SHOP-482"]
    F3 -- "wrong expectation" --> F5["qj plan: revise the plan,<br/>approve, run again"]
    F3 -- "flaky selector or wait" --> F6["Healed spec in specs/healed/:<br/>check it, the case is NEEDS_REVIEW"]
    F3 -- "any" --> F7["qj feedback: record what it really was"]
    B1 --> B2["Fix the environment, account or config"]
    B2 --> B3["qj resume SHOP-482 or qj run again"]
    N1 --> N2["Look at the evidence and screenshots,<br/>then run again or record feedback"]
    F6 --> B3
```

To debug one case by eye: `qj run SHOP-482 --cases TC-02 --headed --step`. Details:
[results-and-publishing.md](results-and-publishing.md), [trust-and-audit.md](trust-and-audit.md).

## 8. Verifying a bug fix

```mermaid
flowchart LR
    A["Bug ticket SHOP-501<br/>with a fix PR"] --> B["qj fetch, qj plan:<br/>planner marks reproducing cases"]
    B --> C["approve"]
    C --> D["qj run SHOP-501 --build --fix-check"]
    D --> E["Commit before the fix:<br/>reproducing cases must FAIL"]
    D --> G["Commit with the fix:<br/>the same cases must PASS"]
    E --> H{"Both as expected?"}
    G --> H
    H -- "yes" --> I["Fix verified: side by side<br/>in the report and on the ticket"]
    H -- "no: passed before the fix" --> J["The test does not detect the bug:<br/>revise the plan"]
    H -- "no: fails with the fix" --> K["The fix does not work:<br/>back to development"]
```

Details: [regression-and-release.md](regression-and-release.md#bug-fix-verification).

## 9. From tickets to a release

```mermaid
flowchart LR
    subgraph Sprint["During the sprint"]
        T1["Ticket runs<br/>PASSED cases"] --> PR["qj promote:<br/>PR to the tests repository"]
        PR --> M["Team reviews and merges<br/>the regression pack"]
    end
    subgraph Nightly["Every night"]
        RG["qj regression --env staging<br/>no models, hashes checked"] --> RR["Suite report:<br/>regressions named"]
    end
    subgraph Release["Before the release"]
        RL["qj release 2.4.0"] --> RD{"Every ticket<br/>ready?"}
        RD -- "no" --> FX["Open cases, untested tickets,<br/>untrusted runs: fix or decide"]
        RD -- "yes" --> GO["qj release 2.4.0 --publish REL-12"]
    end
    M --> RG
    RR --> RL
    FX --> RL
```

Details: [regression-and-release.md](regression-and-release.md).

## 10. A team on the team console

```mermaid
sequenceDiagram
    actor TS as Tester
    actor AP as Approver
    actor VW as Developer, viewer
    participant TC as Team console
    participant ID as Company sign-in, OIDC
    TS->>TC: open https://qa.example.com
    TC->>ID: sign in
    ID-->>TC: verified identity and groups
    TS->>TC: Fetch and Plan SHOP-482, role tester
    AP->>TC: review and approve plan v1, role approver
    TS->>TC: Run, answer the manual step
    VW->>TC: read the report of the failed case
    VW-xTC: Approve is refused, role viewer
    AP->>TC: Publish after the preview
    Note over TC: every action is recorded with the person's name
```

Details: [console.md](console.md#the-team-console).
