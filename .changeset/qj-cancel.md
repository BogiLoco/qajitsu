---
"@qajitsu/cli": minor
"@qajitsu/verifier": patch
"@qajitsu/adapter-runner-api": patch
---

`qj cancel <ticket>` stops a running run (REQ-WEB-12/AC4): the case in progress ends with "cancelled by <user>", the rest
is NOT_RUN, no retry, heal or canary starts, a manual step stops waiting, and the cancel goes to the journal before the
run's end. A cancelled run fails its gate (the journal or the run's `control/cancel.json`), is never published, never
reads GO and gets no certificate. The sandbox no longer crashes the runner when it is stopped mid-operation.
