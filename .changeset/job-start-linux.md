---
"@qajitsu/cli": patch
---

A console job records its start time as the system reports it (`ps`), the reading the console compares with: on Linux,
where that reading drifts seconds from the wall clock, a live job was shown as interrupted (REQ-WEB-12/AC4).
