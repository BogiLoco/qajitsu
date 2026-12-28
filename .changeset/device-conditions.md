---
"@qajitsu/core": minor
"@qajitsu/steps": minor
"@qajitsu/agents": minor
"@qajitsu/adapter-runner-api": minor
"@qajitsu/adapter-runner-mobile": minor
"@qajitsu/cli": minor
---

A step of a mobile case can name a condition of the phone in the plan (`device: { do: offline }`): `offline`, `online`, `background`, `lock`, `restart_app`, `reboot`, `advance_clock`, `update_app` or `new_phone`. QAJitsu performs it before the step, checks it on the device and records it as evidence; a condition that did not happen makes the case BLOCKED (REQ-EXEC-71). `mobile.android.previous_app` names the version an update starts from.

The app file of a run is now always installed on the device, also when the same or a newer version is there: before, a run could test the old app while its report named the new file (REQ-ENV-06/AC4).
