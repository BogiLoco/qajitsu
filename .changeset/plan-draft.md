---
"@qajitsu/cli": minor
"@qajitsu/agents": minor
---

`qj plan <TICKET> --draft <plan.json> [--analysis <analysis.json>]` takes drafts written by an external agent instead
of calling models (REQ-GEN-07/AC2): they get every check of planning (schema, verbatim sources, test data, coverage
claims, plan quality), and a clean draft becomes the next plan version for a person's review; a draft with problems is
refused with each of them. `@qajitsu/agents` exports `checkPlanDraft` and `checkAnalysisDraft`, the same checks the
planner's and analyst's own answers get.
