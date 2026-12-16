---
"@qajitsu/core": minor
"@qajitsu/cli": minor
"@qajitsu/adapter-notify-webhook": minor
---

Notifications (REQ-PUB-12, ADR-0022): `notifications:` in `qa.project.yaml` names Slack, Microsoft Teams or webhook
channels (`url: secret://...`). A plan waiting for approval, a manual step, a publish preview from the console, questions
for the ticket's author and every run's end are written by core code into an outbox (masked, counts from the computed
results, a link into the console) and delivered by the new `notify-webhook` plugin, by the command and by `qj console`
every minute. A channel that fails is retried with backoff and never changes or delays a run.
