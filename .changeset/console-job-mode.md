---
"@qajitsu/cli": minor
"@qajitsu/core": patch
---

Job mode for work the web console starts (ADR-0020): with `QAJITSU_JOB_DIR` the CLI writes a heartbeat with its pid
and start time, passes one masker to every command so all its output and questions are masked with the secrets the
command resolves, asks its questions through `ask/<n>.json` and takes only the reply to that question, prints errors
without stacks, and records its exit code on every way out. A console job writes a plan and stops (its review is the
console's page), never asks spec by spec, keeps manual steps on `qj answer`, and every run it touches records
`job.start`. A job question may take free text (`answers` empty).
