# ADR-0022: Notifications go through an outbox and notifier plugins, with text computed by the core

- Status: accepted
- Date: 2026-12-16 (accepted 2026-12-16)
- Related: REQ-PUB-12, REQ-GEN-11, REQ-GEN-14, REQ-WEB-12, REQ-FLOW-04, REQ-CFG-06, INV-6, INV-8, INV-12, ADR-0011,
  ADR-0015, ADR-0020

## Context

REQ-PUB-12 asks for a message when something waits for a person (a plan to approve, a manual step, a publish preview,
a question to the ticket's author) and when a run ends, on Slack, Microsoft Teams, e-mail or a webhook. Three
constraints shape it:

1. A notification must never change or delay a run (AC4). A `qj` command is a short process: a delivery that waits for
   a slow chat service would hold the command, and one that is dropped when the process exits is lost.
2. Counts and statuses in a message come from the computed results (AC2, INV-6), and no secret, evidence content or page
   text goes out (AC3, INV-8).
3. Each channel is a plugin (AC5, REQ-GEN-11). The plugin inventory lists Slack and Teams as a publisher, but
   `Publisher` takes a Jira-shaped comment for one ticket; a notification is a short message about any item.

## Decision

- **A new plugin type and interface.** `notifier` joins the plugin types; `Notifier` in `@qajitsu/core` has one method,
  `send(message, signal)`. A notifier formats a message for its channel and sends it; it decides nothing.
- **The core writes the message.** `Notification` carries the project, the ticket, the run, what is needed
  (`plan-approval`, `manual-step`, `publish-preview`, `author-question`, `run-ended`), a title and lines written by core
  code from the computed results (counts by status, never an agent's text), and the item's path in the console. Every
  string passes the project's masker before the message is stored.
- **An outbox, not a call.** The command that produces a message writes it to `<project runs>/notifications/outbox/`
  as one file per message and per channel (written atomically, 0600) and goes on. Delivery runs after the command's
  work is done, with a few seconds at most, and from a running console every minute. A failed delivery stays in the
  outbox with its attempt count and next time (backoff up to an hour); after ten attempts it moves to `failed/` and is
  logged. Delivered messages move to `sent/`. Nothing in a run waits for a delivery or reads its outcome.
- **Channels are configuration.** `notifications.channels` lists each channel with its type, the URL or address as a
  `secret://` reference (a webhook URL is a credential), and the events it wants. The secret is resolved at delivery
  only. `notifications.console_url` is the base of the links; without it a message names the console path.
- **First plugin:** `@qajitsu/adapter-notify-webhook` with three types: `slack` (incoming webhook), `teams`
  (Workflows/incoming webhook) and `webhook` (the message as JSON). Its hosts are the configured URL's host only; it
  sends no file and follows no redirect. E-mail needs SMTP and comes as its own plugin,
  `@qajitsu/adapter-notify-email` (type `email`: SMTP host, port, security, sender, recipients and the password as a
  `secret://` reference), added 2026-12-17. Its SMTP connection is a socket, not a fetch, so it sits outside the plugin
  fetch gate: its only destination is the `host` and `port` a person wrote in `qa.project.yaml`, which lies outside the
  run workspace agents can write, and an unencrypted connection is allowed only to this machine.

## Consequences

- A message can arrive after the command that produced it ended, or late when nothing ran for a while and no console
  is open; that is the price of never delaying a run.
- The plugin inventory moves Slack and Teams from "publisher" to "notifier"; posting full results into a chat
  (REQ-OBS-13/AC4) stays a publisher question.
- The guard holds a notifier plugin to its manifest like any integration plugin (ADR-0015).
- The console resolves only `secret://env/` channel URLs, like every console read (it never prompts a secret manager);
  a channel kept in Vault, 1Password or a cloud manager is delivered by the project's next command.
- A delivery error never names the channel URL: the CLI replaces it with `[channel URL]` before the error reaches the
  log or the outbox.
