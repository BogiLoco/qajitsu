---
"@qajitsu/adapter-runner-mobile": minor
"@qajitsu/verifier": minor
---

Android apps built with Flutter (and other frameworks that show texts only in `content-desc`): `text:` finds the
whole description or one of its lines, the `text` property reads the description when the text is empty, and the
screen snapshot offers one `text:` selector per line instead of a merged label as a test id (REQ-EXEC-68).
