---
"@qajitsu/core": minor
"@qajitsu/adapter-runner-api": minor
"@qajitsu/verifier": minor
"@qajitsu/cli": patch
---

Cooperative cancel in the run stage (REQ-WEB-12/AC4, ADR-0020): `AttemptRequest.signal` aborts an attempt (the sandbox
stops its spec at once), `runCases({ cancel })` records an attempt in progress as an error with the reason whatever its
executor returns, starts no retry or heal after the cancel and leaves cases not started NOT_RUN. The new gate
`gateRunNotCancelled` fails every run whose journal records `run.cancelled`, so a cancelled run is never published.
