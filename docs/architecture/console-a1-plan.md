# Web console, stage A1: plan

Stage A1 of the web console: start and follow the pipeline from the browser (REQ-WEB-12) and watch runs live
(REQ-WEB-05). Design: [ADR-0020](../adr/0020-console-jobs.md), on top of [ADR-0019](../adr/0019-local-console.md).
Later stages: A2 (home page across projects, project setup and settings, environments: REQ-WEB-13, REQ-WEB-06, and
REQ-WEB-05/AC2 network calls and AC3 logs), A3 (explore, agent activity, other workflows, notifications: REQ-WEB-14,
REQ-WEB-16, REQ-WEB-15, REQ-PUB-12), B (team console, REQ-WEB-17).

Every pull request: failing tests first, titled with the criterion id; `pnpm verify:full`; `pnpm test:adversarial` for
anything that decides, records or publishes a status; a dogfood pass (below).

## Pull requests

| PR  | What                                                                                                                                                               | Ticks                                 | Status                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ----------------------------------------------------- |
| 0   | ADR-0020 decisions settled; this plan                                                                                                                              | –                                     | done                                                  |
| 1   | core: job and control schemas, `jobLiveness`; guard denies agent writes to `control/` (`jobs/` is outside the run workspace, already denied)                       | – (foundation)                        | review                                                |
| 2   | cli: `console.json` discovery and one-time sign-in links (`qj console --signin-url`)                                                                               | hardens WEB-01/AC4                    |                                                       |
| 3   | cli: job mode in the child: heartbeat, file `io.ask`, one masker per job, `job.start` in the journal                                                               | –                                     |                                                       |
| 4   | cli: the console starts jobs; job tray and page; duplicate, lock and machine-limit refusals; re-attach after restart; final scan of the job log; self-test project | WEB-12 AC1 (no cancel), AC2, AC3, AC7 |                                                       |
| 5   | runner-api, core, verifier: cooperative cancel in the run stage; gate that fails every cancelled run                                                               | – (trust core)                        |                                                       |
| 6   | cli: run honours `control/cancel.json`; `qj cancel`; explore stops; publish refused                                                                                | WEB-12/AC4 (terminal)                 |                                                       |
| 7   | cli: cancel from the console with escalation                                                                                                                       | WEB-12 AC1, AC4                       |                                                       |
| 8   | cli: ticket page with stages and one next step                                                                                                                     | WEB-12/AC5                            | review                                                |
| 9   | cli: questions as forms; publish and bug jobs; manual step form                                                                                                    | WEB-12/AC6                            | review                                                |
| 10  | cli: live view (Server-Sent Events, `live.js`); `qj watch` opens the console                                                                                       | WEB-05 AC1, AC4, AC5, AC8             | 10a review (AC1, AC4, AC5); 10b `qj watch` (AC8) next |
| 11  | runner-web, runner-api, cli: masked live screen                                                                                                                    | WEB-05/AC6                            |                                                       |
| 12  | cli, runner-api: step controls through `control/step.json`                                                                                                         | WEB-05/AC7                            |                                                       |

Adversarial tests: PR 1 (agents cannot write control files), PR 4 (a job state never becomes a test status), PR 5 (a
lying executor after cancel, retries after cancel, a cancel record removed from `run.json`), PR 6 (a cancel file cannot
carry a status), PR 9 (a reply without an open question publishes nothing), PR 11 (a secret field is black in every
frame), PR 12 (a malformed step file pauses, never skips a `verify()`).

Reviews: `security-reviewer` for PR 2, 3, 4, 7, 9, 10 and 11; `verification-auditor` for PR 1, 4, 5, 6, 9, 11 and 12.

## Dogfood pass

- Lab: a scratch `QAJITSU_HOME` with a copy of `examples/demo-shop` registered by `qj init`, file tickets, local or real
  models; always the built `packages/cli/dist/bin.js`. From PR 3 on, anything about packaging also runs the clean
  install check (`scripts/release-check.mjs`) and `qj console` from that install.
- Self-test project, created in PR 4: `examples/console-selftest/`, QAJitsu testing its own console. File tickets
  `SELF-n`, one per console feature with its acceptance criteria; an environment profile whose allowlist holds only
  127.0.0.1 and localhost; the account alias `user:console-owner` signs in through a script login that runs
  `qj console --signin-url` (the token and cookie are runtime secrets, never in plans or fixtures); its own home, so the
  testing QAJitsu and the console under test never share one. Clean cases are promoted to a regression pack run by
  `tests/e2e/console-selftest.e2e.test.ts` without a model.
- Findings: a section per pull request in `docs/demo/command-pass.md` (ids C1…), each with a regression test that fails
  without its fix.

## Carried into PR 6 (from the integrity audit of PR 5)

- The run writes `run.cancelled` (core `RUN_CANCELLED_EVENT`) to its journal before the first verdict and before it is
  sealed, certified and anchored; cutting a last line after the anchor would otherwise go unnoticed.
- A second, sealed source of the cancel: `control/cancel.json` stays, is in the seal and the audit trail, and the gate
  fails when either it or the journal event is there (a journal without its chain anchor cannot hide a cancel).
- A cancelled run gets no certificate and no GO decision, whatever the statuses of its finished cases.
- The canary never runs with the cancel, or a cancelled canary is inconclusive.
- An end-to-end CLI test: `control/cancel.json` → journal → gate → exit code and publish refused.

Done in PR 6: the cancel is journaled before the first verdict (the run's last check), `control/cancel.json` is sealed
and fails the gate on its own, a cancelled run gets no certificate and no GO, the canary never runs with the cancel,
and `qj cancel` signals only a qj process. Left for PR 7: explore stops on a cancel (today only its time box ends it).
