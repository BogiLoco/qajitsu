---
"@qajitsu/cli": patch
---

The console also masks the values of the project's own secrets that live in the environment or `.env.local` (account
passwords, tokens), in the live view, job logs, job questions and manual steps; it never calls a secret manager.
