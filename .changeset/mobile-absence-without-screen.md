---
"@qajitsu/verifier": patch
"@qajitsu/cli": patch
"@qajitsu/agents": patch
---

An element a mobile plan expects to be absent now blocks when no screen of the app was recorded and no element ids were found in its code, because a misspelled name is always absent: `qj plan --draft` refuses it and `qj approve` needs `--confirm-placeholders`. Once the device is up, `qj plan` in the same run records the app's first screen instead of reusing the recording made without it. Plans approved earlier are not checked again.
