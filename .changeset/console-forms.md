---
"@qajitsu/cli": minor
---

`qj console` turns what the CLI asks a person into forms (REQ-WEB-12/AC6): a job's question shows what the command
printed with the answers it takes (the publish preview's Publish / Do not publish, a bug's Create, Link or Skip), and
only the question the job waits on can be answered. Publish and bugs start as jobs from the ticket's page and always
ask first. A manual step a run waits for is answered from the run's page with Passed or Failed and a note, as
`qj answer`.
