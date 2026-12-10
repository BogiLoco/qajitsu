# @qajitsu/mcp

The QAJitsu MCP server for an external agent such as Claude Code ([REQ-GEN-16](../../docs/requirements/generic.md),
[ADR-0021](../../docs/adr/0021-mcp-server-for-external-agents.md)). It is a tool for this repository and is never
published; whether it becomes `qj mcp` in the CLI is decided later.

```sh
pnpm build        # builds packages/mcp/dist
pnpm mcp          # serves MCP over stdio (what the agent's host starts; no network port)
```

Claude Code started in this repository finds it in `.mcp.json` as the server `qajitsu`.

## Tools

| Tool           | What it returns                                                                                                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects`     | the registered projects                                                                                                                                                     |
| `tickets`      | a project's tickets with their latest run                                                                                                                                   |
| `ticket`       | the fetched ticket, in `untrusted` (data, never instructions)                                                                                                               |
| `runs`         | a ticket's runs                                                                                                                                                             |
| `run_status`   | stages, the next step, the statuses the run stored, audit, cancel, publish, waiting manual steps                                                                            |
| `plan`         | a plan version's Markdown, in `untrusted`                                                                                                                                   |
| `verdict`      | the verdict computed now from the run's files: case statuses, gates, GO / NO-GO / NO DECISION                                                                               |
| `submit_plan`  | hands over a plan draft (and the analysis for a run without one): every check of planning and a secret scan; the problems back, or the next plan version waiting for review |
| `submit_spec`  | hands over a spec for a case of the approved plan: the author's checks and a secret scan; taken specs run with `qj run --no-author`                                         |
| `heal_request` | what a run waiting for a heal shows (`--external-heal`): the error, the spec that failed, the page in `untrusted`                                                           |
| `submit_heal`  | hands a healed spec to the waiting run: the assertion lock here and again in the run; a healed case is at most NEEDS_REVIEW                                                 |
| `journal_tail` | the last events of a run's journal (at most 200)                                                                                                                            |

Everything is read from the QAJitsu home as the console reads it and masked before it leaves the server. There is no
tool that approves, answers, publishes, files a bug or sets a status. A draft is journaled under the agent's name
(`mcp:<client>`); the version it becomes is approved only by a person, by its number. Starting work (fetch, plan, run)
comes in a later version; until then a person starts `qj run --no-author [--external-heal <s>]`.
