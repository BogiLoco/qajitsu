---
"@qajitsu/cli": minor
"@qajitsu/core": patch
---

Console: a project whose environment is built locally gets Start, Stop and Restart on its Environments page. Start runs
`qj env up` for a ticket (and optionally a run) as a job; the page shows the address once it is up, or for a BLOCKED
start the reason with the start-up output and links to the run's masked service logs. Starting, stopping and
restarting need the tester role in the team console.
