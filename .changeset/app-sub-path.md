---
"@qajitsu/core": minor
"@qajitsu/steps": patch
"@qajitsu/adapter-env-remote": patch
"@qajitsu/adapter-runner-web": patch
"@qajitsu/cli": patch
---

Applications under a sub-path (REQ-ENV-14): with `base_url: https://host/shop` every path a plan, spec or profile names
(health, version, login, `ui.goto`, API, GraphQL, stream and test data requests) is resolved under `/shop/`; a path
that would leave it is refused. Console pages let the browser send their own origin with a form (buttons were refused
in real browsers), and a regression run no longer waits for an auditor record it cannot have.
