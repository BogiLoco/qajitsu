---
"@qajitsu/models": patch
"@qajitsu/cli": patch
---

A refused API key (HTTP 401/403) now fails with `MODEL_KEY_REFUSED`, naming the model and the secret reference and pointing to `qj doctor --models`, instead of the provider's bare message. `qj init` warns when `.env.local` is not ignored by git. The offline demo shows a recorded failure hint instead of "triage did not produce valid output".
