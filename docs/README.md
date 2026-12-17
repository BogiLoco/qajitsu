# QAJitsu documentation

| Document                                                               | What it is for                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [features/](features/README.md)                                        | **What each feature does, how and why**, with use cases and diagrams: one page per area                 |
| [features/flows.md](features/flows.md)                                 | **Everyday flows as diagrams**: setup, a ticket from the terminal, console, Jira, CI, triage, release   |
| [architecture/overview.md](architecture/overview.md)                   | Components, agents, run workspace, statuses, and the index of the architecture pages                    |
| [architecture/pipeline.md](architecture/pipeline.md)                   | One ticket through every stage: commands, checkpoints, the order of a run, publish gates                |
| [architecture/trust-model.md](architecture/trust-model.md)             | What is trusted, the twelve invariants, the code and adversarial tests that enforce them                |
| [architecture/console.md](architecture/console.md)                     | The web console: jobs, live views, local security, team mode                                            |
| [architecture/context-manager.md](architecture/context-manager.md)     | How every model call is built, budgeted and journaled                                                   |
| [architecture/plugins.md](architecture/plugins.md)                     | Every integration, what stays in core, how plugins are installed and guarded                            |
| [cli/commands.md](cli/commands.md)                                     | Every command with its options and exit codes; topic pages in [cli/](cli/)                              |
| [requirements/](requirements/README.md)                                | **Source of truth**: numbered requirements (`REQ-AREA-NN`) with acceptance criteria and status          |
| [roadmap.md](roadmap.md)                                               | Ten build stages, "done when" criteria, requirements per stage (generated)                              |
| [STATUS.md](STATUS.md)                                                 | Where the project is right now                                                                          |
| [adr/](adr/)                                                           | Architecture decision records (`ADR-nnnn`)                                                              |
| [glossary.md](glossary.md)                                             | Terms used across code and docs                                                                         |
| [guides/getting-started.md](guides/getting-started.md)                 | Set up the repo and make a first change                                                                 |
| [guides/models-and-verification.md](guides/models-and-verification.md) | Models per role, prices and budgets, the auditor, the canary, benchmarks                                |
| [guides/certificates.md](guides/certificates.md)                       | Audit trail, signed test certificates, their format and what they prove                                 |
| [guides/jira-workflow.md](guides/jira-workflow.md)                     | Status mapping, transitions after a run, plan approval by ticket comment, one run per ticket            |
| [guides/web-actions.md](guides/web-actions.md)                         | Web actions and checks: uploads, downloads, frames, pop-ups, drag and scroll, Shadow DOM, dialogs, time |
| [guides/mobile.md](guides/mobile.md)                                   | Android on an emulator, iOS on a device farm, devices in parallel                                       |
| [guides/ci-cd.md](guides/ci-cd.md)                                     | GitHub Actions, GitLab CI, Jenkins, the Docker image, triggers and approval in CI                       |
| [guides/observability.md](guides/observability.md)                     | OpenTelemetry, the Grafana stack, metrics and alerts                                                    |
| [guides/stack.md](guides/stack.md)                                     | The Compose stack: QAJitsu with its models and stores in containers                                     |
| [releasing.md](releasing.md)                                           | How packages are versioned and released from CI                                                         |
| [plan.md](plan.md)                                                     | Original planning document (Polish): rationale, alternatives, risks                                     |

For contributors and AI agents: the binding rules are in [`CLAUDE.md`](../CLAUDE.md) and [`.claude/rules/`](../.claude/rules/).
Every change references the requirement ids it implements; see [requirements/README.md](requirements/README.md#working-with-requirements).
