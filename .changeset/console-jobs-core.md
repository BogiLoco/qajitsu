---
"@qajitsu/core": minor
"@qajitsu/guard": patch
---

Console job schemas (`JobRecordSchema`, `JobStateSchema`, questions, replies, `RunCancelSchema`,
`StepControlSchema`), `createJobId`, `jobPaths`, `jobLiveness` and `readJobs` for running work from the web console
(ADR-0020). The guard denies agent writes to a run's `control/` folder, so an agent can never cancel, pause or step a
run in a person's place.
