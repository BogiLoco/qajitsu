---
"@qajitsu/cli": minor
---

`qj spec <TICKET> --case <id> --draft <file>` takes a spec written by an external agent with the author's checks and a
secret scan, and `qj run --no-author` runs those specs without calling any model: a case without a spec is BLOCKED,
and no author, healer, auditor or failure hints run (REQ-GEN-07/AC3).
