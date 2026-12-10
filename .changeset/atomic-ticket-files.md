---
"@qajitsu/adapter-files": patch
---

Ticket files are written atomically (a temporary file renamed over the ticket), so a poller or the console reading a
ticket while its status changes never sees half a file.
