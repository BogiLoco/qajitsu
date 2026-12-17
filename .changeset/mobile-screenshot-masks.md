---
"@qajitsu/steps": patch
"@qajitsu/adapter-runner-api": patch
"@qajitsu/adapter-runner-web": patch
---

Mobile step and failure screenshots now black out the fields an account secret or a code was typed into (REQ-EXEC-67/AC4):
the device screenshot ignored the masks, so the trusted runtime paints the fields over from their boxes, and keeps no
screenshot when it cannot.
