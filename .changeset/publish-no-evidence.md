---
"@qajitsu/cli": patch
---

`qj publish` no longer fails with a bare `ENOENT` on a run in which no case ran (every case BLOCKED or NOT_RUN): such a
run has no evidence manifest, and its statuses now publish.
