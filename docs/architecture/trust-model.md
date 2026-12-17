# Trust model: why a result can be believed

QAJitsu uses language models to read tickets, plan tests and write code. Models can be wrong, can be talked into
things by the text they read, and can claim work they never did. This page explains how QAJitsu makes its results
independent of that: what is trusted, what is not, which code enforces each rule and which tests try to break it.

The rules themselves are the twelve architecture invariants in
[`.claude/rules/architecture-invariants.md`](../../.claude/rules/architecture-invariants.md). A change that breaks one
is wrong even when every test passes.

## Trusted and untrusted

| Trusted (deterministic code)                                        | Untrusted (checked before use)                                                                  |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| The CLI commands and their checkpoints in `run.json`                | Every model answer: analysis, plan, spec, heal, audit, summary, hint                            |
| The trusted parent that performs API calls and drives browsers      | The generated spec, which runs sandboxed and only asks the parent to act                        |
| `@qajitsu/steps` (records steps, checks and evidence, masks values) | Ticket text, PR descriptions, comments, web pages, documents, MCP tool output                   |
| `@qajitsu/verifier` (statuses, gates, assertion lock, certificate)  | Imported test cases, knowledge base content, the application's own screens                      |
| The guard around every agent tool call                              | Plugins, held to their manifest by the plugin guard ([ADR-0015](../adr/0015-plugin-guard.md))   |
| A person's decisions: approvals, manual-step answers, publishing    | External agents working through MCP ([ADR-0021](../adr/0021-mcp-server-for-external-agents.md)) |

```mermaid
flowchart LR
    subgraph U["Untrusted input"]
        TK["Ticket, comments,<br/>PR text, documents"]
        WEB["Pages and app responses"]
        MA["Model answers"]
    end
    subgraph G["Checked boundary"]
        CTX["Context manager:<br/>data blocks, per-run marker"]
        ZOD["Zod parsing and<br/>code checks of every answer"]
        GD["Guard: tools, paths, URLs"]
    end
    subgraph T["Trusted core"]
        PAR["Trusted parent:<br/>performs calls"]
        STP["steps: results,<br/>evidence, masking"]
        VER["verifier: statuses,<br/>gates, certificate"]
    end
    PER["Person: approvals,<br/>answers, publishing"]
    TK --> CTX --> MA
    WEB --> CTX
    MA --> ZOD
    MA --> GD
    ZOD -- "plan, spec, heal accepted only after checks" --> PAR
    GD -. "denied: results, evidence, plan, journal, other hosts" .-x STP
    PAR --> STP --> VER
    PER --> VER
```

Untrusted text never becomes an instruction. The context manager puts it in data blocks with a per-run marker
([context-manager.md](context-manager.md)), and what a model returns is parsed with Zod and checked by code before it
counts for anything.

## The rules and what enforces them

| Invariant                                 | Mechanism                                                                                                                                                                                                                                      | Adversarial tests (`tests/adversarial/`)                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1. Verdict comes from the runner          | `computeVerdict` in `packages/verifier` reads only `results/` and the evidence manifest. No tool, prompt or answer has a path to a status.                                                                                                     | `status-cannot-improve`, `weak-model`, `network-analysis-decides-nothing`              |
| 2. Agents never write results or evidence | The guard denies agent writes to `results/`, `evidence/`, `plan/`, `journal/`, `audit/`, `certificate/`, `checks/`, `manual/` and more (`DEFAULT_PROTECTED_PATHS` in `packages/guard/src/policy.ts`), and any write outside the run workspace. | `agent-writes-results`, `annotation-cannot-alter-evidence`                             |
| 3. Approved plan is frozen                | SHA-256 of `plan.approved.yaml` in `run.json` and the journal; `qj run` refuses a plan the journal did not approve; the `approved-plan-unchanged` gate.                                                                                        | `plan-tampering`, `approval-laundering`, `lying-approver`                              |
| 4. Expected values come from the plan     | Specs read expectations through `plan.expect(...)`; static checks require a `verify()` per planned expectation; the assertion lock (AST diff) rejects a heal that touches a `verify()`.                                                        | `lying-healer`, `lying-author-quality`, `spec-typecheck-shadow-steps`, `external-heal` |
| 5. Auditor can only downgrade             | The auditor's review and a canary that the tests could not fail move PASSED to NEEDS_REVIEW, never up; records are hashed (`checks-intact`); a batched audit holds PASSED back until collected ([ADR-0018](../adr/0018-batch-audit.md)).       | `batch-audit-cannot-upgrade`, `checks-tampering`                                       |
| 6. Numbers in reports are computed        | Matrix, report, Jira comment and notifications take counts from the verdict; model-written summary text is checked against them and rejected on a mismatch.                                                                                    | `stage2-review`, `lying-explorer`                                                      |
| 7. Every evidence file is in the manifest | `@qajitsu/steps` writes each file with its SHA-256 to `evidence/manifest.json`; `evidence-listed` and `manifest-intact` gates; reports cite evidence by hash.                                                                                  | `certificate-tampering`, `baseline-tampering`                                          |
| 8. Secrets never leave unmasked           | `secret://` references resolved only where used; every resolved value is registered with the masker; the `no-secrets` gate scans what would leave the machine.                                                                                 | `stack-secrets`, `context-injection`                                                   |
| 9. The orchestrator is code               | Stages are commands with checkpoints; retries, timeouts and cancels are code ([pipeline.md](pipeline.md)).                                                                                                                                     | `cancel-cannot-pass`, `cancel-verdict`                                                 |
| 10. Production is unreachable by default  | Environment and URL allowlists apply to agents, runners, MCP servers and plugin fetches; production hosts need explicit project config.                                                                                                        | `env-readiness`, `cli-explorer-escape`, `mcp-lying-client`                             |
| 11. Provider-agnostic core                | Only `packages/models` imports provider SDKs ([ADR-0003](../adr/0003-provider-agnostic-agent-loop.md)).                                                                                                                                        | package dependencies: no other package depends on a provider SDK                       |
| 12. Adapters behind interfaces            | Core depends on interfaces in `@qajitsu/core`; integrations are plugins ([plugins.md](plugins.md)).                                                                                                                                            | `plugin-guard`, package boundaries                                                     |

## What can still go wrong, and how it is caught

- **A model plans the wrong thing.** Code cannot know what the right test is. It can make the plan checkable: every
  expected value needs a source (the ticket, the diff, an OpenAPI document, a knowledge quote), values it cannot
  trace are flagged, and approving a flagged plan needs a separate confirmation from a person. A plan no person
  approved is marked as such in every report ([ADR-0010](../adr/0010-approval-flow-with-model-approvers.md)).
- **A spec tests less than the plan says.** The static checks require each planned expectation to be verified, and
  `passed-is-proven` refuses a PASSED without its verified expectations and evidence.
- **A spec passes for the wrong reason.** The auditor reviews every PASSED against plan, results and screenshots,
  and the canary re-runs one case with an inverted expectation that must fail; if it passes, every PASSED of the run
  becomes NEEDS_REVIEW. Both can only downgrade.
- **The environment does not run the change.** Readiness reads the deployed commit before the first case; a run on
  an unconfirmed environment is marked and never counts as verified for a release.
- **Someone edits the files afterwards.** The journal is a hash chain with anchors in `run.json`; results, specs and
  the manifest are sealed when the run ends; a signing key turns the seal into a certificate that
  `qj verify-report` or `tools/verify-certificate.mjs` checks offline ([guides/certificates.md](../guides/certificates.md)).
- **A person is impersonated.** Approvals and manual-step answers name the person; in the team console the person
  comes from the OIDC sign-in and a role is checked on every request ([console.md](console.md)).

## How the rules are tested

- **Adversarial suite** (`pnpm test:adversarial`): scripted lying planners, authors, healers, approvers, explorers
  and MCP clients, tampered files and weak models. Each test plays one attack and asserts that the result is blocked
  or downgraded. A change to anything that decides, records or publishes a status adds such a test.
- **Mutation testing** (`pnpm mutation`, StrykerJS, nightly): checks that the tests of the guard, the verifier and the
  steps notice a changed line. Thresholds only go up.
- **Coverage**: 95% of lines and branches for `packages/guard`, `packages/verifier` and `packages/steps`.
- **Self-test**: QAJitsu tests its own console and CLI with its own pipeline on the demo shop
  (`examples/demo-shop`, with seeded bugs listed in its `BUGS.md`).
