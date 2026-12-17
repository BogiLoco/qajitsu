---
"@qajitsu/cli": patch
---

`qj plan` no longer starts a browser to record the environment's pages when neither the change nor the project involves the web (API-only and mobile-only projects); a mobile app's first screen is still recorded, and `--snapshot` or `--build` still record everything.
