---
"@qajitsu/cli": minor
---

`qj console` shows a run's live view (REQ-WEB-05): cases, the step running now, preliminary outcomes until the run has
computed its statuses, the latest masked screen, and a details panel closed by default. It follows the run over
Server-Sent Events with one script from the console's own origin, and refreshes itself without it.
