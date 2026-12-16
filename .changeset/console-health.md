---
"@qajitsu/cli": minor
"@qajitsu/core": minor
"@qajitsu/toolchain": minor
---

`qj console` checks a project's health from its page (REQ-WEB-13/AC5, AC6): `qj doctor`, its recommendations and the
connection test (`--online`) run as jobs, and `qj setup --check` shows what is missing. Tools are installed only from a
finished check's page, after the person confirms they read its plan. Console jobs accept the `doctor` and `setup`
commands.

`qj setup --check` prints the plan's hash, and `qj setup --plan-hash <sha256>` installs only if the plan is still that
one (a changed plan installs nothing, exit 2); the console's Install uses it.
