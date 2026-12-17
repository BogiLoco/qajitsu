# The web console

`qj console` opens everything the CLI does in a browser: projects, tickets, runs, plans, reports and evidence, and the
buttons that start the work. It is for people who would rather review a plan side by side than in a terminal, and for
teams who want one place to see what waits for whom. It shows only what the run files say; it computes no status of
its own.

How it is built and secured: [architecture/console.md](../architecture/console.md). Command:
`qj console [--port <n>] [--team <file>]` ([cli/commands.md](../cli/commands.md)).

## Starting it

**How it works.** `qj console` listens on 127.0.0.1 and prints an address that signs in the browser that opens it, once.
`qj console --signin-url` prints a one-time address, valid for 60 seconds, for another browser on the same machine.
Pages work without JavaScript; live views use a small script served by the console itself.

**Why.** A local tool with a web page is an easy target for other web pages. Signing in exactly one browser, and
listening only on the loopback address, keeps the console as private as the terminal it was started from.

## Tickets and the pipeline

**How it works.** A ticket's page shows its pipeline (fetch, plan, approve, run, audit, publish) with the one next step,
and starts fetch, plan, run, resume, publish and bugs as background **jobs**. Each job shows its state and log; a
running job can be cancelled, and a run whose job died can be resumed. Questions the command would ask in a terminal
(the publish preview, bugs after similar open ones, manual steps) appear as forms that wait for a person. The page
also adds notes, records feedback on a FAILED case or an escaped defect, promotes PASSED cases (confirming before the
push), verifies a run's certificate, reproduces a certified run and exports a run's files.

```mermaid
stateDiagram-v2
    [*] --> running: console starts a detached qj process
    running --> waiting: the command asks a question
    waiting --> running: a person answers the form
    running --> finished: exit code recorded
    running --> cancelling: Cancel writes control/cancel.json
    cancelling --> finished: the run stops cooperatively
    cancelling --> stopped: still running after 60 s, SIGTERM
    running --> interrupted: process gone, no exit record
    interrupted --> running: Resume
    finished --> [*]
    stopped --> [*]
```

**Why.** The pipeline has several steps that wait for a person. A page that shows the next step, and turns each
question into a form, means nobody has to remember the command or keep a terminal open.

**Use cases.** A tester starts a run before lunch, closes the laptop's terminal, and answers the manual step on their
phone's browser through the team console when the run reaches it.

## Plan review

**How it works.** The review page shows plan versions side by side with coverage (which acceptance criteria and
endpoints each case covers, and what is not covered), the checks code flagged, and the open questions. It approves,
asks for a revision with reasons, or edits the plan, with the same rules and records as the CLI.

**Why.** Reviewing a plan means comparing versions and checking coverage. Seeing both versions and what each case
covers at once makes a careful review faster than scrolling YAML in a terminal.

## Runs and evidence

**How it works.** A run's page shows the computed statuses, the report and the evidence. Its live view follows a run as
it runs, with its API calls, page requests and spec output. Its agent activity page lists every tool call of the
agents with every denial and the rule that denied it. Its Visual baselines page shows each new or changed screenshot
next to its baseline and the difference, and accepts one image at a time.

**Why.** Debugging a failed case means jumping between the report, the evidence and the agent's actions. One place for
all of them, and a live view while it runs, shortens that.

## Exploratory sessions

**How it works.** Explore on a ticket starts a session as a job. Its session page follows it live and can pause it,
step one action at a time or slow it down; past sessions are listed per project
([exploration.md](exploration.md)).

**Why.** A session is only as useful as a person's trust in it, and watching it live, with the controls to stop
and inspect, builds that trust.

## Project pages

**How it works.** Each project has pages for:

- **Regression, release and the map**: runs the regression packs, release readiness, the application map and the
  knowledge base (search, add, remove) as jobs.
- **Health**: doctor, recommendations, a connection test and tools; installs tools only after a confirmed plan.
- **Secrets**: `secret://` references and whether they resolve; replaces an `.env.local` value without ever showing
  it.
- **Settings**: edits `.qa/qa.project.yaml` by section, with a diff, the schema check and a confirmation.
- **Environments**: lists the profiles, checks or watches their health and deployed version, compares it with a
  ticket's change, edits a profile, and starts, stops or restarts a locally built environment
  ([environments.md](environments.md)).
- **Cost**: the month against the budget, the most and least expensive tickets and cases, the cost per model, role and
  stage, filtered and compared over weeks, months or releases, exported as CSV or XLSX
  ([models-and-cost.md](models-and-cost.md)).

Add a project runs `qj init` from a form.

**Why.** Configuration and housekeeping are where new users get stuck. Forms with a diff and a schema check make them
hard to get wrong.

## The team console

**How it works.** `qj console --team team-console.yaml` runs the console for a team on a server, behind TLS. People sign
in through the company's OIDC provider and see only the projects they have a role in:

| Role       | Can                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------- |
| `viewer`   | read                                                                                                |
| `tester`   | also start and cancel work, add notes and feedback, answer manual steps                             |
| `approver` | also approve, revise and edit plans, publish, file bugs, promote, accept baselines, answer previews |
| `admin`    | also change settings, environments and secret values                                                |

The role is checked on every request, and every action is recorded with the person's name. The team console never
installs tools and never shows a secret value. A project's `console_url` makes Jira comments and notifications link
into it. Template: [templates/team-console.yaml](../../templates/team-console.yaml)
([ADR-0023](../adr/0023-team-console.md)).

**Why.** Approvals and manual-step answers are only meaningful if they are tied to a real person with the right to
give them. Company sign-in and per-project roles give a team that without sharing a machine.

**Use cases.** Testers start runs, the QA lead approves plans and publishes, developers have viewer access to see why
their ticket failed, and the platform team administers settings and secrets.
