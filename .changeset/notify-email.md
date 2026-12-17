---
"@qajitsu/adapter-notify-email": minor
"@qajitsu/core": minor
"@qajitsu/cli": minor
---

E-mail notifications (REQ-PUB-12/AC1): a `type: email` channel in `notifications.channels` sends the core's messages
as plain-text mail over SMTP through the new `notify-email` plugin, with STARTTLS or TLS and the password as a
`secret://` reference.
