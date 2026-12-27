---
"@qajitsu/core": minor
"@qajitsu/adapter-codehost-local": minor
"@qajitsu/cli": minor
---

`--ref <repo>=@working-tree` tests the uncommitted code of a local repository: it is frozen into a commit with its own SHA, without touching the person's branches, index or files, and files that usually hold secrets stay out. A fetch of another ref warns about uncommitted files (REQ-CTX-22).
