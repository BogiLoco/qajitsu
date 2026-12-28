---
"@qajitsu/core": minor
"@qajitsu/verifier": minor
"@qajitsu/report": minor
"@qajitsu/cli": minor
---

`qj release-check [--build] [--apk <file>] [--ref <ref>]` checks the package of an Android release without models: it builds from a clean checkout, is signed with a release key, asks only for expected permissions, talks to the release server, starts on an emulator, and its links answer. Code computes READY, NOT READY or INCOMPLETE; what could not be checked is never READY (REQ-VER-26). Configured in `mobile.android.release`.
