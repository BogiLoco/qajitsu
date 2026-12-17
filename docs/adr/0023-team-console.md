# ADR-0023: The team console signs people in through OIDC and checks a role per project on every request

- Status: accepted
- Date: 2026-12-16 (accepted 2026-12-16)
- Related: REQ-WEB-17, REQ-WEB-12, REQ-WEB-13, REQ-CI-07, REQ-SCALE-01, INV-1, INV-8, ADR-0019, ADR-0020

## Context

The local console (ADR-0019) trusts one person on one machine: it listens on 127.0.0.1, a printed one-time address signs
in one browser, and every action is recorded as the person who started it. A team wants one console on a server
(REQ-WEB-17): people sign in with the company's identity provider, see the projects they may see, and only some of them
may approve plans, publish or change settings. Jira comments should link into it.

## Decision

- **A mode of the same server, not a second application.** `qj console --team <file>` starts the console with a team
  configuration (YAML, validated with Zod): `public_url` (https; http only for a loopback address), where it listens,
  the OIDC provider and the roles. Pages, jobs and their rules stay the ones of the local console; the team mode adds
  sign-in, roles and a fixed base path (that of `public_url`) so links stay valid.
- **OIDC authorization code flow with PKCE, state and nonce.** The console reads the provider's discovery document,
  sends the browser to its authorization endpoint and exchanges the code at the token endpoint with the client secret
  (`secret://env/...` only). The ID token is verified with the provider's JWKS (`jose`: signature, issuer, audience,
  expiry, nonce, and `azp` when the token names several audiences). The issuer and its endpoints are https (http only
  on loopback). The person is the token's `sub`, named by `email` only when `email_verified` is true (some providers
  let people set their own e-mail); groups come from a configured claim. The sign-in is bound to the browser that
  started it by a short-lived cookie holding the state's hash, so a code sent to someone else signs nobody in.
  Nothing is served without a session (AC1): the one-time address of the local console does not exist in this mode.
- **Sessions on the server.** A session is a random id in a cookie (HttpOnly, Secure for https, SameSite=Lax so the
  provider's redirect back can set it, a lifetime of at most 12 hours) mapped to the person and a form token in memory;
  a restart signs everyone out. Changing requests keep the console's own `Origin` and the session's form token.
- **Roles per project, highest match wins (AC2).** `viewer` reads; `tester` starts and cancels work (fetch, plan, run,
  resume, explore, notes, feedback, regression, export, answers to manual steps); `approver` also approves,
  revises and edits plans, publishes (including regression and release reports sent to Jira), files bugs (from failed cases or
  exploratory observations), promotes, accepts baselines and answers publish
  previews; `admin` also changes
  settings, environments and secret values. A rule names a project (or `*`) and a user (verified e-mail or `sub`) or a group. No
  matching rule: the project does not exist for that person. Code decides the role needed by each request before it
  runs; a refused request changes nothing.
- **Every action names the person (AC2).** Jobs record `startedBy.user` as the signed-in person; plan approvals,
  revisions, edits and manual-step answers run as that person, as the CLI records them.
- **Never tools, never secret values (AC4).** In team mode tool installation (`qj setup`) and adding projects are
  refused: the server's operator prepares them. Secret pages show references and whether they resolve, never a value,
  as in the local console; replacing a value is an admin's action.
- **Links (AC3).** A project's `console_url` makes the Jira comment link the run and ticket in the console;
  `notifications.console_url` falls back to it.

## Consequences

- A team console must sit behind TLS (a reverse proxy); `public_url` must be https, and the host of every request must
  be the host of `public_url` (no DNS rebinding, no other virtual host).
- Sessions are in memory: one process per team console. Several replicas need a shared session store first.
- `jose` becomes a direct dependency of the CLI (already in the lockfile through other packages; no install scripts).
