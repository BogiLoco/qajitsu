# @qajitsu/adapter-notify-webhook

## 0.7.0

### Patch Changes

- Updated dependencies [309d9eb]
- Updated dependencies [ff4d5af]
  - @qajitsu/core@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [bca9c5f]
- Updated dependencies [7264318]
- Updated dependencies [199f95d]
- Updated dependencies [6765aa2]
  - @qajitsu/core@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [471a9cd]
  - @qajitsu/core@0.5.0

## 0.4.0

### Minor Changes

- 2fe5564: Notifications (REQ-PUB-12, ADR-0022): `notifications:` in `qa.project.yaml` names Slack, Microsoft Teams or webhook
  channels (`url: secret://...`). A plan waiting for approval, a manual step, a publish preview from the console, questions
  for the ticket's author and every run's end are written by core code into an outbox (masked, counts from the computed
  results, a link into the console) and delivered by the new `notify-webhook` plugin, by the command and by `qj console`
  every minute. A channel that fails is retried with backoff and never changes or delays a run.

### Patch Changes

- Updated dependencies [d144201]
- Updated dependencies [5a6d2d6]
- Updated dependencies [bf0daac]
- Updated dependencies [9099bbc]
- Updated dependencies [d45199f]
- Updated dependencies [2b8d9e0]
- Updated dependencies [bb47de9]
- Updated dependencies [9138364]
- Updated dependencies [139750e]
- Updated dependencies [c06c070]
- Updated dependencies [a3368b0]
- Updated dependencies [75e25c5]
- Updated dependencies [cadb4b8]
- Updated dependencies [46bfe4d]
- Updated dependencies [0521d91]
- Updated dependencies [2fe5564]
- Updated dependencies [6ed19d2]
- Updated dependencies [930d976]
- Updated dependencies [b47e6a4]
  - @qajitsu/core@0.4.0
