---
"@qajitsu/verifier": minor
"@qajitsu/report": minor
"@qajitsu/cli": minor
---

`qj retest [--tickets ...] [--env ...]` runs every case that FAILED again on the version installed or deployed now, unchanged and without models, and says per bug: fixed, still failing, returned or not verified (REQ-VER-25). `qj release` no longer takes a run of a regression pack, a retest or the "before" run of a fix check for the ticket's latest run.
