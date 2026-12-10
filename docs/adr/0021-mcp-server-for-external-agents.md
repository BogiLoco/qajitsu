# ADR-0021: An external agent works through a QAJitsu MCP server, never through the run's files

- Status: accepted
- Date: 2026-12-09 (accepted 2026-12-10)
- Related: REQ-GEN-16, REQ-GEN-07, REQ-WEB-12, REQ-PLAN-07, REQ-PLAN-10, REQ-EXEC-03, REQ-LLM-08, INV-1, INV-2, INV-3,
  INV-4, INV-8, INV-10, ADR-0003, ADR-0020

## Context

Testers want to use their own agent, mostly Claude Code on their subscription, to do the agents' work: analysis, plan,
specs and heals. REQ-LLM-08 (a subscription provider inside QAJitsu) is deprecated because of the provider's terms.
That leaves REQ-GEN-07: the tester's session writes drafts and QAJitsu checks and executes them.

REQ-GEN-07 was left "to be reviewed" with three open questions:

1. How is the run protected while the external agent runs without our guard?
2. How do drafts reach QAJitsu?
3. How does a run show that an external agent wrote its drafts?

In the current design, subagents write files into `drafts/` and plugin hooks deny writes elsewhere. But a hook is a
setting of the tester's session. It can be turned off, and a shell command can get around a file-write hook. Writing
straight into the run is the weak spot.

## Decision

QAJitsu ships an MCP server, `qj mcp` (REQ-GEN-16), and it is the only way an external agent gets anything into a run.

- **Transport:** stdio only. The agent's host starts `qj mcp` as a child process with the tester's own rights. There is
  no network listener, so no other machine or user can reach it.
- **Tools are QAJitsu code.** Read tools return what the CLI and the console already show, masked by the project's
  masker. Text from tickets, PRs and pages comes back in an `untrusted` field.
- **Draft tools run the checks.** They apply planning's and authoring's checks (schema, verbatim sources, plan quality,
  static spec checks, assertion lock, plan coverage) and return the problems, so the agent can fix them in a loop. Only
  a clean draft is written, by the server, into `drafts/`, and it is journaled with its SHA-256 and the MCP client's
  name. That answers questions 2 and 3.
- **Work tools reuse console jobs (ADR-0020).** Fetch, plan, run, resume and explore start as detached `qj` processes,
  exactly as from the console. A run needs the approved plan with a matching hash. The tool returns the job id and the
  console link, never a status.
- **Missing tools by design:**
  - approve, answer, publish, bug;
  - set or override a status;
  - write `results/`, `evidence/`, `checks/`, `manual/`, `run.json` or the journal;
  - any control file but a cancel;
  - read secrets, `.env` files or `env/` folders.

  `request_approval` returns the console link or the `qj approve` command, for a person.

- **Defence in depth for question 1.** The agent can still damage files with its own file and shell tools. Nothing can
  stop that from inside QAJitsu, so every gate already assumes it:
  - the approved plan is hashed (INV-3);
  - evidence is in the manifest with hashes (INV-7);
  - the audit trail seals the run;
  - `qj approve` refuses to run inside an agent session (REQ-GEN-07/AC4–AC5).

  The plugin hooks remain a second line, not the protection.

- **No model is called by QAJitsu.** The agent is the model, and MCP sampling is not used. The verdict is computed from
  runner output as always (INV-1). An MCP run and a `qj run` run of the same plan give the same verdict, and an
  adversarial suite checks that.

## Consequences

- **First form (accepted 2026-12-10): a tool for the repository.** The server lives in a private workspace package,
  `packages/mcp`, that is never published. It is started with `pnpm mcp` and wired for Claude Code by the repository's
  `.mcp.json`. Its tool surface can change freely until it moves into the published CLI as `qj mcp`, which is a later
  decision with its own changeset and documentation.

- REQ-GEN-07's subagents stop writing files into the run. They call the draft tools, and AC1 changes accordingly once
  this ADR is accepted.
- New package surface in `packages/cli`: `src/mcp/` with a server on `@modelcontextprotocol/sdk` (a new dependency,
  justified in the PR) and tool handlers over the existing command functions and `startJob`. No new trust code: the
  checks, the masker, the allowlist and the jobs are the ones that already exist.
- The tool surface is a public API. Tool names and schemas are versioned, documented in `docs/cli/mcp.md`, and covered
  by a contract test that lists them, so a new write tool cannot appear unnoticed.
- An adversarial suite drives the server with a lying client, so tools that would approve, publish or set a status
  stay absent, and the guard rules are checked through the server too.
- Other MCP hosts (Cursor, other IDE agents) work the same way. Nothing in QAJitsu is specific to Claude Code but the
  optional subagent and hook files of the plugin.

## Alternatives considered

- **Subagents write files, hooks guard them (REQ-GEN-07 as written).** It is simple, but the protection lives in the
  tester's session settings, and drafts are not checked until the next `qj` command.
- **A subscription provider inside QAJitsu (REQ-LLM-08).** Deprecated because of the provider's terms.
- **An HTTP MCP server inside the console.** It needs a network listener with its own auth for a local, single-user
  flow. It can come later on top of the console sign-in if a remote agent needs it.
