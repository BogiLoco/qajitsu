# The web console

`qj console` serves the same projects, tickets, runs, plans, reports and evidence as the CLI, in a browser, and starts
the same work. `qj console --team <file>` runs it on a server for a team. This page explains how it is built and why
it is safe to point a browser at it. What a person can do with it is in
[features/console.md](../features/console.md).

Decisions: [ADR-0019](../adr/0019-local-console.md) (local console), [ADR-0020](../adr/0020-console-jobs.md) (jobs),
[ADR-0023](../adr/0023-team-console.md) (team console). Requirements: `REQ-WEB-*` in
[requirements/web.md](../requirements/web.md).

## Shape

```text
browser ──HTTP──> console process (node:http, server-rendered HTML)            packages/cli/src/console/
                    │  reads:  run folders, project homes, job folders           read-only views
                    │  short actions in process: approve, revise, edit plan, answer, settings, secrets
                    │  long work: spawns a detached `qj <command>` per job ──> same CLI, same checks
                    └─ every minute: delivers due notifications from the outbox
```

- **No framework, no second code path.** `node:http` and HTML rendered on the server (`pages-*.ts`). Pages show the
  status a run computed and stored; the console never computes a status of its own (invariants 1 and 6).
- **Actions call the CLI's functions.** Approving, revising or editing a plan and answering a manual step run in the
  console process through the same functions as the commands. Everything long (fetch, plan, run, resume, explore,
  publish, bug, regression, knowledge, environments) is a **job**.

## Jobs

A job is a detached `qj` process started with an argument array, never a shell (`jobs.ts`, ADR-0020):

- Its record lives in `<qjHome>/projects/<slug>/jobs/<job-id>/`: `job.json` (command, arguments, who started it,
  pid; never a secret value), `output.log` (shown through the masking layer), `state.json` (heartbeat, waiting,
  exit code) and `ask/` for questions.

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as Console
    participant J as qj child process
    participant F as Job folder and run files
    B->>C: POST Run, with form token
    C->>C: role and concurrency checks
    C->>J: spawn detached, argument array, no shell
    C->>F: job.json
    J->>F: state.json heartbeat, output.log
    J->>F: ask/1.json: publish preview
    C-->>B: form with the question
    B->>C: answer
    C->>F: ask/1.reply.json
    J->>F: exit code in state.json
    C-->>B: job finished, output masked
```

- A question the command would ask in a terminal (the publish preview, a reconfirm, a step pause) is written to
  `ask/<n>.json` and shown as a form; the reply goes back as `ask/<n>.reply.json`. The command does not know it runs
  under the console.
- A console that restarts attaches again to jobs whose process is alive. A job with no exit record and a dead process
  shows as **interrupted**, with Resume.
- Cancel writes the run's `control/cancel.json`; the run stops cooperatively and records what finished. After 60
  seconds the console sends SIGTERM to the job's process group.
- Concurrency comes from the run and environment locks, plus one rule: the same command for the same ticket and run
  is not started twice.

## Live views

The run's live view, the exploratory session page and the environment watch stream through
`text/event-stream` from the run's files: progress events, the latest screenshots, API calls and page requests, spec
output. The script that drives them is served from the console itself (`script-src 'self'`); pages work without it,
and every value in a stream passes the masking layer first. Outcomes in a live view are preliminary until the run
computes its statuses.

## Security of the local console

| Threat                                                                | Defence                                                                                                                                                                                            |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Another machine reaches it                                            | Listens on 127.0.0.1 only.                                                                                                                                                                         |
| A web page rebinds its domain to 127.0.0.1                            | The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`; anything else gets 421.                                                                                                        |
| Another local server (the app under test) gets the cookie             | Everything lives under a random path; the session cookie is scoped to it and named with the port.                                                                                                  |
| The start address leaks (history, terminal log)                       | The printed token signs in one browser once and becomes worthless; `--signin-url` prints a one-time address valid for 60 seconds.                                                                  |
| Another site submits a form                                           | Session cookie `SameSite=Strict`; changing requests need the console's own `Origin` and the session's form token.                                                                                  |
| A run file carries script (a report, an SVG, a page the app returned) | Console pages use a content security policy with no inline script, no framing and nothing from elsewhere; run files are served with `sandbox`.                                                     |
| A path escapes the run folder                                         | Files come only from a run's `report/` and `evidence/`, must be real folders inside the run, and are opened without following links. The journal, `env/`, `repos/` and `checks/` are never served. |
| A secret is shown                                                     | Secret pages show `secret://` references and whether they resolve; replacing a value never shows it. Logs and streams are masked.                                                                  |

## Team mode

`qj console --team team-console.yaml` (template in [templates/team-console.yaml](../../templates/team-console.yaml))
is the same server with sign-in and roles (`team.ts`):

- **Sign-in through OIDC**: authorization code flow with PKCE, state and nonce; the ID token is verified against the
  provider's keys (signature, issuer, audience, expiry, nonce). The person is the token's subject, named by e-mail
  only when the provider verified it. Sessions live on the server, at most 12 hours; a restart signs everyone out.

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as Team console
    participant I as OIDC provider
    B->>C: open a page, no session
    C->>B: redirect with state, nonce, PKCE challenge, state cookie
    B->>I: sign in
    I->>B: redirect back with a code
    B->>C: code and state
    C->>I: exchange the code with the client secret and PKCE verifier
    I-->>C: ID token
    C->>C: verify signature, issuer, audience, expiry, nonce
    C->>B: server-side session cookie, at most 12 hours
    B->>C: a request
    C->>C: role needed for this request vs the person's role in the project
```

- **Roles per project**: `viewer` reads; `tester` starts and cancels work and answers manual steps; `approver` also
  approves and edits plans, publishes, files bugs, promotes and accepts baselines; `admin` also changes settings,
  environments and secret values. Code decides the role a request needs before it runs (`requiredRole`), and a
  project with no matching rule does not exist for that person.
- **Every action names the person**: jobs record who started them; approvals, edits and answers run as that person.
- **Never tools, never secret values**: installing tools and adding projects are refused in team mode; the server's
  operator prepares them.
- Run it behind TLS; `public_url` gives the base of every link, and a project's `console_url` makes Jira comments and
  notifications link into it.

## Where the code is

| Concern                             | Code                                                      |
| ----------------------------------- | --------------------------------------------------------- |
| Routing, sessions, form tokens, CSP | `packages/cli/src/console/server.ts`, `signin.ts`         |
| Team sign-in and roles              | `team.ts`                                                 |
| Jobs and their questions            | `jobs.ts`, `questions.ts`, `packages/cli/src/job-mode.ts` |
| Pages                               | `pages*.ts`, one module per area                          |
| Live views                          | `live.ts`, `pages-live.ts`                                |
| Notification delivery loop          | `notify-loop.ts`                                          |
