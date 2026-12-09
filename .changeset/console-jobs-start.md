---
"@qajitsu/core": patch
"@qajitsu/cli": patch
---

Credential masking (`maskCredentials`) also catches passwords in JSON keys and prefixed names (`DB_PASSWORD=`,
`access_token=`), passwords in URLs, cookies and `Authorization: Token` headers. A console job masks its log with the
secrets it knows when it ends.
