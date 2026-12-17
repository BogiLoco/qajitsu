---
"@qajitsu/cli": patch
"@qajitsu/core": patch
---

Testing an app without its code is easier to set up: `qj doctor` fails with the full path when the app file of `mobile.android.app` is not there, and `qj fetch` in a project without repositories names `code: { access: none }` instead of suggesting `--pr`, `--mr` or `--ref`.
