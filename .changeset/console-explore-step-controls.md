---
"@qajitsu/cli": minor
---

Console: a running exploratory session's page has Pause, Next action, Resume and a pace. The session reads them before
every action, starts unpaused, and adds the time it was held back to its time box, at most 30 minutes over the session; a pause left longer than 30 minutes
ends the session as cancelled.
