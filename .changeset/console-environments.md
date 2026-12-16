---
"@qajitsu/cli": minor
"@qajitsu/core": patch
---

Console: a project's Environments page lists its profiles (mode, address, whether runs may reach them, account aliases,
login, hooks), checks an environment's health and deployed version on request, and edits a profile with a diff, the
schema check and a confirmation. Credential masking treats HTML-escaped quotes as quotes, so template references such
as `"{{password}}"` stay readable on console pages.
