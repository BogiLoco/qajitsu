---
"@qajitsu/cli": minor
"@qajitsu/core": patch
"@qajitsu/report": patch
---

A running job's page in `qj console` has a Cancel button (REQ-WEB-12/AC4): runs and explore sessions are asked to stop
through their `control/cancel.json` and get SIGTERM, then SIGKILL, if they do not; fetch and plan stop at once. An
exploratory session stops on a cancel too and ends "cancelled" with what it recorded. `pnpm selftest:console` runs
QAJitsu's own console self-test in one command.
