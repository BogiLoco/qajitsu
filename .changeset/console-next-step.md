---
"@qajitsu/cli": minor
---

A ticket's page in `qj console` shows its pipeline (fetch, plan, approve, run, audit, publish) with the state of each,
read from the latest run's records, and one next step: start the next job, review the plan, follow the running job or
the `qj publish` command (REQ-WEB-12/AC5). A cancelled run is never offered for publishing.
