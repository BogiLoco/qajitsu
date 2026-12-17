---
"@qajitsu/cli": patch
---

Console: the live view of a run works again. Its script had a line break inside a string (from the spec output
added to the live view), so the browser refused it and the view never followed the run.
