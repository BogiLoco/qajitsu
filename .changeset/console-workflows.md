---
"@qajitsu/core": minor
"@qajitsu/cli": minor
---

Console workflows (REQ-WEB-15/AC2+AC4): a ticket's page adds notes, records feedback on a FAILED case or an escaped
defect, promotes PASSED cases to the tests repository (the push still waits for a confirmation), verifies a run's
certificate and reproduces a certified run without agents, each as a background job running the matching `qj` command
on the run folder the console resolved.
