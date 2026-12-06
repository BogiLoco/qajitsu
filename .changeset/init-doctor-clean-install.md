---
"@qajitsu/cli": patch
---

`qj init` writes the slug as the project name and the first `--jira-prefix` as the Jira key, and names compose
services it could not configure for `--build`. `qj init` and `qj doctor` report mobile test types without a `mobile`
section as not ready, and Docker with a stopped daemon as such instead of "not found".
