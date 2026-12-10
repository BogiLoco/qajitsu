---
"@qajitsu/cli": minor
---

`qj console --signin-url` prints a one-time sign-in address (valid 60 s) for the console already running, for a second
browser; a running console announces its port and path in `console.json` in the QAJitsu home (no token) and removes it
when it stops.
