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

```sh
CONSOLE_SELFTEST_HOME=<home A> QAJITSU_HOME=<home B> qj --project selftest regression --from packs \
  --env "http://127.0.0.1:48123/<the console's path>"
```

Status: the first run (2026-12-09) ended BLOCKED with "health check answered HTTP 404". A `base_url` with a path (the
console's random path) is not kept for paths that start with `/`: health checks, `ui.goto` and API requests go to the
root of the host. That is finding C3 in `docs/demo/command-pass.md`; until applications under a sub-path are
supported, this self-test cannot pass.
