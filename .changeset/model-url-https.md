---
"@qajitsu/core": minor
"@qajitsu/cli": minor
---

Breaking: a model provider's `base_url` must be `https://`, or `http://` to this machine (REQ-LLM-16). A model server
elsewhere on your network over plain http needs `insecure_http: true` on its provider; the error names the provider and
the flag. `qj doctor` warns about every provider using it, the console's settings preview names a change that turns it
on, and `qj stack init` writes it for the stack's own Ollama (and adds it to a stack provider written before).
