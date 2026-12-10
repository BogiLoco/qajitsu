---
"@qajitsu/cli": minor
---

`qj console` starts work: a ticket's page runs fetch, plan, run and resume as background jobs (the matching `qj`
command), every page lists the running jobs, and a job's page shows its state and masked log. `--max-jobs` sets how
many jobs the machine runs at once (default 6, at most two driving a browser or device).
