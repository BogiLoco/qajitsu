---
"@qajitsu/cli": minor
"@qajitsu/adapter-files": minor
---

Local requirements without a ticket system (REQ-CTX-21): with `jira.type: file` a ticket can be a Markdown file
(`<KEY>.md`: front matter, description, acceptance criteria as a list), and `qj ticket new <KEY> --title "<summary>"`
writes one from a template. The whole flow runs on it.
