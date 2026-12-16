---
"@qajitsu/core": minor
"@qajitsu/cli": minor
"@qajitsu/report": minor
---

Team console (REQ-WEB-17, ADR-0023): `qj console --team <file>` serves the console for a team behind TLS. People sign
in through OIDC (code flow with PKCE; ID tokens verified with the provider's keys), see only the projects they have a
role in, and each change is checked against their role (viewer, tester, approver, admin) and recorded with their name.
It never installs tools or shows a secret value. `console_url` in `qa.project.yaml` makes Jira comments and
notifications link the run in the console. Example: `templates/team-console.yaml`.
