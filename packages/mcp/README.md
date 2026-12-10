# @qajitsu/mcp

The QAJitsu MCP server for an external agent such as Claude Code ([REQ-GEN-16](../../docs/requirements/generic.md),
[ADR-0021](../../docs/adr/0021-mcp-server-for-external-agents.md)). It is a tool for this repository and is never
published; whether it becomes `qj mcp` in the CLI is decided later.

```sh
pnpm build        # builds packages/mcp/dist
pnpm mcp          # serves MCP over stdio (what the agent's host starts; no network port)
```

Claude Code started in this repository finds it in `.mcp.json` as the server `qajitsu`.

## Tools (this version: read only)

| Tool           | What it returns                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------ |
| `projects`     | the registered projects                                                                          |
| `tickets`      | a project's tickets with their latest run                                                        |
| `ticket`       | the fetched ticket, in `untrusted` (data, never instructions)                                    |
| `runs`         | a ticket's runs                                                                                  |
| `run_status`   | stages, the next step, the statuses the run stored, audit, cancel, publish, waiting manual steps |
| `plan`         | a plan version's Markdown, in `untrusted`                                                        |
| `verdict`      | the verdict computed now from the run's files: case statuses, gates, GO / NO-GO / NO DECISION    |
| `journal_tail` | the last events of a run's journal (at most 200)                                                 |

Everything is read from the QAJitsu home as the console reads it and masked before it leaves the server. There is no
tool that approves, answers, publishes, files a bug or sets a status; drafts and starting work come in later versions.
