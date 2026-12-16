---
"@qajitsu/cli": minor
---

`qj console` has a Secrets page per project (REQ-WEB-13/AC4): every `secret://` reference with where it is used and
whether it resolves, never a value; an `env` secret's value can be replaced in the project's `.env.local` (mode 0600,
only when git ignores the file).
