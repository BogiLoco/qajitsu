# Console self-test: QAJitsu testing its own web console

The web console plan (`docs/architecture/console-a1-plan.md`) asks every console pull request to be tested by QAJitsu
itself. This project does that without a model: its cases are written by hand (`packs/<ticket>/cases.yaml` and the
specs), `scripts/build-pack.mjs` turns them into regression packs, and `qj regression --from packs` runs them in a real
browser against a running console.

- The console under test has its own QAJitsu home (home A) with the demo project registered as `demo`, and runs with
  `qj console --port 48123`.
- This project is registered in another home (home B). Its account `user:console-owner` signs in through
  `.qa/auth/console-signin.mjs`, which makes a one-time sign-in link in home A (`CONSOLE_SELFTEST_HOME`) and hands
  the session cookie to the browser; the token never reaches a plan, a spec or a log.

One command does all of it (temporary homes, the demo app, the console, a model address that never answers so a
Plan job runs until it is cancelled, then the packs):

```sh
pnpm build && pnpm selftest:console      # KEEP=1 keeps the lab folder
```

By hand: `CONSOLE_SELFTEST_HOME=<home A> QAJITSU_HOME=<home B> qj --project selftest regression --from packs --env
"http://127.0.0.1:48123/<the console's path>"`.

Packs: SELF-1 starts Fetch from a ticket's page and expects its job to end with exit 0; SELF-2 starts Plan, presses
Cancel on the job's page and expects the job's process gone ("interrupted"); SELF-3 opens a ticket's page and expects
its pipeline (fetch to publish) and one next step. SELF-4 to SELF-6 use DEMO-21, a copy of DEMO-1 that the lab plans,
approves and hands specs to without a model (REQ-GEN-07), against the demo shop the lab starts: SELF-4 presses Pause
and Resume in the run's live view (REQ-WEB-05/AC7); SELF-5 runs the approved plan from the ticket's page, opens the
run's live view from its job, expects the console's script to follow the run ("live updates on") and the computed
statuses at the end; SELF-6 previews the results to publish, expects the question as buttons and declines it, so the
job ends with exit 2 and nothing is published (REQ-WEB-12/AC6). CI runs all of them on every pull request
(`console-selftest`).

Status: SELF-1 to SELF-6 pass (2026-12-12); SELF-6 found a console page that asked an answered question again, fixed
since. SELF-1 passed first on 2026-12-09. Its first runs found three defects, fixed since: applications under a sub-path
(C3, REQ-ENV-14), console forms refused in real browsers (C4) and regression runs that could not pass with the auditor
on (C5); see `docs/demo/command-pass.md`.
