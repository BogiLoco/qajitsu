---
"@qajitsu/steps": patch
"@qajitsu/verifier": patch
---

Steps of a test run in the order of the plan: a spec whose steps are out of order goes back to the author, and a step started after a later one is refused, so the attempt cannot pass. Before, a test could check that something is gone before the step that makes it appear.
