# Features: what QAJitsu does, how, and why

One page per area. Each feature answers three questions: **how it works**, **why it exists** (the problem it solves
and the rule it keeps), and **when to use it**, with the command or setting that turns it on. The full flow from
installation to a published result is in the [README](../../README.md#3-the-flow-step-by-step); every flag is in
[cli/commands.md](../cli/commands.md); how it is built is in [architecture/](../architecture/overview.md).

| Page                                                   | Features                                                                                                                                                                            |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [flows.md](flows.md)                                   | **everyday flows end to end**: setting up, one ticket from the terminal, the console, hands-off from Jira, CI, exploring first, triage, bug fixes, release, a team                  |
| [planning.md](planning.md)                             | ticket and change snapshot, tests repository, imported manual cases, knowledge base, regression ideas from the map, traceable plans, test depth, approval flow                      |
| [running-tests.md](running-tests.md)                   | API, web, mixed and mobile cases, real web pages, API bodies, waiting, test data, messages, manual steps, browser matrix, locales, visual regression, parallel lanes, live progress |
| [environments.md](environments.md)                     | environment profiles, built environments, readiness for the ticket, local environments, contract validation                                                                         |
| [exploration.md](exploration.md)                       | exploratory sessions, step controls, reviewing and promoting findings, exploring command-line tools, exploration through MCP                                                        |
| [results-and-publishing.md](results-and-publishing.md) | statuses and reports, failures marked on screenshots, failure and BLOCKED hints, passive observations, publishing to Jira, the Jira workflow, bug reports, notifications            |
| [trust-and-audit.md](trust-and-audit.md)               | tool guard, healer and assertion lock, auditor and canary, secrets and masking, journal, audit trail, signed certificate, reproducing a run                                         |
| [regression-and-release.md](regression-and-release.md) | regression suite from tickets, regression runs, bug fix verification, release readiness                                                                                             |
| [models-and-cost.md](models-and-cost.md)               | any model per role, gateways, benchmarks, the context manager, estimates, run, ticket and month budgets, cost per ticket                                                            |
| [console.md](console.md)                               | the local web console, its pages and jobs, the team console                                                                                                                         |
| [operations.md](operations.md)                         | projects, run management, tools and versions, plugins, CI/CD, observability, the Claude Code plugin, external agents                                                                |

## The idea behind every feature

**Agents plan and write tests; deterministic code executes and judges.** Models read the ticket, propose cases and
write specs. Code runs them, computes every status from the runner's output, and refuses anything it cannot prove.
So each feature below has two halves: what a model may propose, and what code checks before it counts. Where a page
says "never PASSED", that is a rule enforced by code and tested by a scripted lying agent, not a hope
([architecture/trust-model.md](../architecture/trust-model.md)).

Examples use the fictional demo shop (`examples/demo-shop`) and its tickets, such as `SHOP-482`.
