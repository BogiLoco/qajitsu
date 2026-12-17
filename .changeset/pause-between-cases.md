---
"@qajitsu/cli": minor
"@qajitsu/adapter-runner-api": minor
---

Step controls for a run of several cases (REQ-WEB-05/AC7): Pause holds the run before its next case, never inside one,
and Next step lets one case through; a hold that runs out or a cancel leaves the case not run, never PASSED.
