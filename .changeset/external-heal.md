---
"@qajitsu/cli": minor
"@qajitsu/agents": minor
"@qajitsu/guard": patch
---

`qj run --no-author --external-heal <s>`: a failed web or mobile case waits for a heal handed over with
`qj heal <TICKET> --case <id> --draft <file>`, which `qj heal` and then the run check with the assertion lock, the spec
checks and a secret scan; a healed case is never PASSED (REQ-GEN-07/AC3). `@qajitsu/agents` exports `checkHealDraft`;
the guard keeps agents out of `heal/`.
