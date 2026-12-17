---
"@qajitsu/verifier": patch
"@qajitsu/cli": patch
"@qajitsu/agents": patch
---

A mobile plan may name elements of later screens when only the app's first screen could be recorded: an element expected to be present is a warning to confirm instead of a refusal; one expected to be absent still blocks. `qj plan --draft` and `qj approve` now show the warnings that do not block, the console shows them before its approve button, and a model-only approval flow hands such a plan to a person.
