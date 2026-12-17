---
"@qajitsu/cli": minor
"@qajitsu/report": minor
---

`qj explore bug <TICKET> --session S01 --observation O1` reports an observation of an exploratory session as a bug
(REQ-WEB-14/AC3) with the confirmation of `qj bug`: similar open bugs first, then create, link or skip. The report is
rendered by code (`renderObservationReport`), labels the explorer's description as its words and not a test result,
and lists the recorded actions and their screenshots by SHA-256. The console's session page gains Report as a bug.
In a team console filing bugs is an approver's decision. Bug reports are masked line by line before wiki escaping, and
the similar-bug search sends only masked words.
