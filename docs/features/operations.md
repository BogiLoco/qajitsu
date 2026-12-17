# Operations: projects, tools, plugins, CI and monitoring

The features on this page keep QAJitsu manageable on a laptop with five client projects, on a CI runner that starts
from nothing, and on a server a team relies on.

Details: [README, Projects](../../README.md#4-projects), [guides/ci-cd.md](../guides/ci-cd.md),
[guides/observability.md](../guides/observability.md), [architecture/plugins.md](../architecture/plugins.md).

## Projects

**How it works.** A project is a name (`shop`, `bank-web`) with two places: its `.qa/` folder in the repository
(configuration you commit, never secrets) and its home in `~/.qajitsu/projects/<slug>/` (runs, git mirrors, code
indexes, knowledge base, exports, logs). `qj init shop` creates or links it. Every command prints the project it uses,
chosen by `--project`, `QAJITSU_PROJECT`, the ticket's key prefix (`--jira-prefix BANK`) or the active project
(`qj use bank`), never by the current directory. The guard keeps projects isolated: a run of one project cannot read
another's files or knowledge base. `qj projects export|import` moves a project to another machine without secrets or
runs; `qj status --all` shows the open work of every project.

```mermaid
flowchart TD
    A["Any qj command"] --> P{"--project given?"}
    P -- "yes" --> USE["Use that project"]
    P -- "no" --> E{"QAJITSU_PROJECT set?"}
    E -- "yes" --> USE
    E -- "no" --> K{"Ticket key prefix<br/>matches a project?"}
    K -- "yes" --> USE
    K -- "no" --> AC{"Active project,<br/>set by qj use?"}
    AC -- "yes" --> USE
    AC -- "no" --> X["Exit 3, says how to pick one"]
    USE --> PR["Printed first: Project: shop"]
```

**Why.** Consultants and QA teams test several systems, often for different clients. Mixing their runs, credentials or
documentation would be a confidentiality problem, not just an inconvenience.

**Use cases.** A contractor tests a bank and a shop from one laptop; `qj fetch BANK-12` lands in the bank project by its
prefix, and the shop's knowledge base never reaches the bank's planner.

## Run management

**How it works.** One folder per run, with `run.json` as its checkpoint and a lock so two processes never write one run.
`qj resume` continues from the last checkpoint and lists resumable work; `qj runs SHOP-482 --keep <run>` protects a
run from retention; `qj clean` and `qj gc` apply `cleanup.keep_last` and `max_age_days`; `qj work reset` closes a
ticket's open work so the next fetch starts fresh. When the environment or a secret changed after approval, a run asks
before continuing (`RUN_CONTEXT_CHANGED` in CI).

**Why.** Runs hold evidence people may need later and environments that cost resources now. Clear retention and
locking make both predictable.

## Tools and versions

**How it works.** `qj setup` installs the browsers, Docker, Java, the Android SDK with emulator and AVD, Appium with its
drivers and Xcode a project needs, at tested versions, checksum-verified, into `~/.qajitsu/toolchain/`, without
touching your own compatible tools or your shell. Mirrors, a proxy, a company CA and offline bundles cover closed
networks. `qj doctor` lists the versions of QAJitsu, the system, Node.js, git, Docker, Playwright and each browser, the
mobile tools, and of the application under test (each repository's mirror and latest run; with `--online` the version
deployed on each environment); a missing tool comes with its install command, and `qj doctor --fix` installs it. Every
run records the tool and model versions it used.

**Why.** "It fails on my machine" is usually a version difference. Pinned, recorded versions make a result
reproducible and a difference visible.

## Plugins

**How it works.** Integrations (Jira, GitHub, GitLab, Vault, the web and mobile runners, knowledge stores, Slack and
e-mail notifications, and the rest) are plugins installed on demand: `qj plugin list|add|remove`. `qj doctor` names a
missing plugin with the command that installs it, and `qj setup` and `qj doctor --fix` install the plugins a project
needs at the release's version, checked against published checksums and without install scripts. Each plugin declares
what it may do (types, network hosts, secrets), and the plugin guard holds it to that manifest before every load
([ADR-0011](../adr/0011-integrations-as-plugins.md), [ADR-0015](../adr/0015-plugin-guard.md)).

```mermaid
flowchart TD
    A["qj doctor"] --> M{"A plugin the project's<br/>config needs is missing?"}
    M -- "no" --> OK["Ready"]
    M -- "yes" --> CMD["Prints: qj plugin add notify-email"]
    CMD --> ADD["qj plugin add, qj setup or qj doctor --fix"]
    ADD --> V["Download the release's version,<br/>check the published checksum,<br/>no install scripts"]
    V --> L["Before every load: plugin guard<br/>holds it to its manifest"]
    L --> OK
```

**Why.** A team that uses GitLab and file-based tickets should not install, update or trust the code for Jira,
Vault and three browsers. Plugins keep the installation small and the attack surface to what is used.

## CI/CD

**How it works.** A GitHub Action and workflow, a GitLab template, a Docker image and a Jenkinsfile run the pipeline in
CI, triggered by a label, a `/qa` comment, a manual job or a ticket. Approval goes through a protected environment, a
manual job, a `/qa approve v<N>` comment or Jenkins `input`. Results come back as a PR/MR comment and a status check,
with JUnit and the run's artifacts. CI jobs use a throwaway QAJitsu home and cache the toolchain by its pinned versions
([guides/ci-cd.md](../guides/ci-cd.md)).

```mermaid
flowchart LR
    T["Trigger: label, /qa comment,<br/>manual job or Jira"] --> PS["Plan step:<br/>fetch, plan, comment, status pending"]
    PS --> AP{"Approval: protected environment,<br/>manual job, /qa approve, Jenkins input"}
    AP -- "/qa revise" --> PS
    AP -- "approved" --> RS["Run step:<br/>approve, run, export"]
    RS --> OUT["PR comment, status check,<br/>JUnit, artifacts, exit code"]
```

**Why.** Testing a ticket should happen where its pull request lives, with the same approval rules as a person running
it locally.

**Use cases.** Adding the `qa` label to a pull request fetches and plans its ticket; a reviewer comments
`/qa approve v1`; the run's result appears as a status check on the pull request.

## Observability

**How it works.** OpenTelemetry traces, logs and metrics (`telemetry.otlp`), masked like everything else; a ready
Grafana stack with the QAJitsu dashboard in `ops/grafana`; `qj metrics` with Prometheus alert examples; `qj logs` with
one line per model call; and the application map (`qj map`) of what the runs reached. Telemetry never changes a result
([guides/observability.md](../guides/observability.md)).

**Why.** A tool that runs unattended in CI and spends money needs the same monitoring as any other service: alerts on
failure rates, cost and duration.

## The Claude Code plugin

**How it works.** `/qa-plan`, `/qa-run` and `/qa-evidence` in a Claude Code chat drive the same commands; approval
always stays with a person. Install with `/plugin marketplace add <path or repo of qajitsu>` and
`/plugin install qajitsu@qajitsu`.

**Why.** Developers who already work in Claude Code can test their ticket without switching tools, and without the
assistant being able to approve its own plan.

## External agents (in this repository)

**How it works.** An agent outside QAJitsu (for example a coding assistant) can work through a QAJitsu MCP server
(`packages/mcp`): read projects, tickets, plans and verdicts (ticket and plan text marked untrusted), submit a plan
draft, a spec or a heal, start or cancel work as jobs, and ask a person for approval. Every draft gets exactly the
checks the built-in agents' work gets (`qj spec` for specs), approval stays with a person, and the agent never touches
the run's files ([ADR-0021](../adr/0021-mcp-server-for-external-agents.md)). The server is
a private tool of this repository for now and is not part of the published CLI.

**Why.** Teams already pay for capable coding agents. Letting them do the writing while QAJitsu keeps the checking
reuses that, without giving up any of the rules on this page.
