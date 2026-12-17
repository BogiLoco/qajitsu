# @qajitsu/adapter-notify-email

QAJitsu notifier: core-written messages by e-mail over SMTP (REQ-PUB-12).

A [QAJitsu](https://github.com/BogiLoco/qajitsu) plugin (REQ-GEN-11).

## Install

Install it into a QAJitsu installation with `qj plugin add notify-email`; `qj doctor` names it when a project has an
e-mail channel in `notifications.channels`:

```yaml
notifications:
  console_url: https://qa.example.com
  channels:
    - name: qa-mail
      type: email
      host: smtp.example.com
      port: 587 # default
      security: starttls # default; tls for port 465; none only for a server on this machine
      username: qa-bot
      password: secret://env/SMTP_PASSWORD
      from: qa-bot@example.com
      to: [qa-team@example.com]
      on: [plan-approval, run-ended] # default: every event
```

## What it sends

A plain-text e-mail: the core's title as the subject, its lines, and the link to the item in the console. No HTML and
no attachment. The certificate of the SMTP server is checked and TLS 1.2 or newer is required. Addresses are single
mailboxes and every value is put on one line, so a message cannot add a recipient or a header. A message that cannot
be sent stays in the outbox and is retried; the password never appears in an error.

## What it may do

The guard holds the plugin to this manifest at install and before every load (ADR-0015).

- Types: notifier
- Permissions: network
- Hosts: config (the channel's SMTP server)
- Secrets: SMTP password

## Licence

Apache-2.0
