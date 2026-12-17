# Models and cost

QAJitsu works with whichever models a team can use, measures how well they do on its tasks, and keeps their cost
visible and capped. Model choice changes how good the plans and specs are; it never changes whether a status can be
trusted.

Guide: [guides/models-and-verification.md](../guides/models-and-verification.md). Architecture:
[architecture/context-manager.md](../architecture/context-manager.md).

## Any model, per role

**How it works.** `models.providers` declares Anthropic, OpenAI, Google, Ollama or any OpenAI-compatible gateway
(LiteLLM, OpenRouter, vLLM), with API keys as `secret://` references and `https://` addresses (plain http only to this
machine, or with an explicit, warned opt-in). `models.roles` assigns a model to each role: analyst, planner, author,
healer, auditor, summary. The auditor defaults to a model other than the author's. Capabilities (tools, structured
output, vision, context window) come from built-in profiles, a gateway's own model list, or the config, and each role's
needs are checked before it runs; `qj doctor --models` makes one call per role and names a rejected key by its
variable, never its value.

**Why.** Teams have different constraints: a company gateway, a data-residency rule, a local GPU, a budget. Only
`packages/models` talks to provider SDKs (invariant 11), so switching providers is configuration, not code.

**Use cases.**

- A company routes every call through its LiteLLM gateway; QAJitsu reads the gateway's model list and prices.
- A team keeps ticket text on its own machines: local models for summary and auditor, a cloud model only for the
  planner and author, or none at all.

## Benchmarks

**How it works.** `qj bench --model <ref>` (or `--role author` for one role) runs the cases of `.qa/bench.yaml`, in the
demo shop four seeded bugs and one clean run, each as a fresh run from fetch to verdict. It reports detection (bug
cases with a FAILED test), false FAILED on the clean case, the BLOCKED share, plan acceptance, time, tokens and cost.
Benchmark runs are marked and can never be published. `--knowledge compare`
measures what the knowledge base adds, and `--context` compares context budgets. Real model calls; never part of CI.

**Why.** "Which model should we use?" has an answer that depends on the project and the task, not on a leaderboard. A
benchmark on known bugs gives it in numbers.

**Use cases.** Before switching the author role to a cheaper model, a team benchmarks both and sees the cheaper one
blocks twice as many specs.

## Weak models stay safe

**How it works.** The trusted parent records every response itself, every planned expectation needs its own
`verify()`, healed passes are NEEDS_REVIEW, and the auditor and canary only downgrade. A weak model produces more
rejected plans and BLOCKED cases, never a false PASSED (`tests/adversarial/weak-model.test.ts`).

**Why.** Teams should be able to try a small local model without risking their results. The cost of a weak model is
more work, not wrong answers.

## The context manager

**How it works.** Every model call is built by code from typed fragments: each role sees only what it may see,
untrusted text sits in data blocks marked per run, and a call that fits its model's budget is sent whole. Over the
budget, code ranks fragments by relevance to the ticket and plan, trims logs and diffs keeping their structure, and
leaves the rest behind handles agents read with `read_context` and `search_context`. Large changes are analysed in
parts, long tool loops are compacted only when the next step would not fit, and a model summary is the last resort,
cached by input hash. Every call's input is journaled and `qj audit verify` can rebuild it.

```mermaid
flowchart TD
    A["Model call for a role"] --> F["Typed fragments the role may see,<br/>untrusted text in marked data blocks"]
    F --> B{"Fits the model's budget?"}
    B -- "yes" --> W["Send whole"]
    B -- "no" --> R["Rank by relevance to ticket and plan,<br/>trim logs and diffs keeping structure"]
    R --> H["Rest behind handles:<br/>read_context, search_context"]
    H --> S{"Still too large?"}
    S -- "no" --> W
    S -- "yes" --> M["Last resort: a model summary,<br/>cached by input hash"]
    M --> W
    W --> J["Snapshot in the journal,<br/>qj audit verify can rebuild the input"]
```

**Why.** Real tickets come with diffs and logs larger than any context window, and a model that silently loses half
its input plans badly. Deterministic, journaled selection makes what each model saw explainable after the fact.

## Estimates and the run budget

**How it works.** Every run starts with an estimate of time and model use from past runs. `budget: { max_minutes,
max_cost_usd }` stops a run gracefully: a stopped model stage is BLOCKED and the cases not written yet are NOT_RUN.
A model without a known price makes the cost "unknown", never $0. Before every call QAJitsu estimates its input and
stops one that would exceed the model's context window, its price tier boundary or `models.max_input_tokens`;
nothing is sent.

**Why.** A run that stops halfway without saying why wastes the money already spent. Stopping gracefully keeps
every finished result, and refusing an oversized call before it is sent avoids paying for an answer that would fail.

## Ticket and month budgets

**How it works.** `budget.ticket` and `budget.month` cap cost, tokens and active minutes of one version of a ticket and
of the whole project per calendar month. Every model call is written to a spend ledger by code and attributed to its
case or to the ticket. The limits are checked before a new run, before and after every model call, and before each
case. A stop never sets or raises a status: what ran is reported, the rest is NOT_RUN with the scope, amount and limit.
Editing or deleting the ledger stops new runs until `qj budget --rebuild` regenerates it from the run journals
([ADR-0017](../adr/0017-spend-ledger.md)).

```mermaid
flowchart TD
    S["New run: qj fetch, workflow pickup or CI"] --> L1{"Ticket and month<br/>under their limits?"}
    L1 -- "no" --> X["Nothing starts, exit 2"]
    L1 -- "yes" --> C["Before each model call"]
    C --> L2{"Within the limits?"}
    L2 -- "no" --> ST["Stage BLOCKED, cases without a spec NOT_RUN,<br/>with scope, amount, limit and period"]
    L2 -- "yes" --> CALL["Call, then record it in the spend ledger"]
    CALL --> CASE["Before each case: active minutes"]
    CASE --> L3{"Within the limits?"}
    L3 -- "no" --> ST
    L3 -- "yes" --> RUN["Case runs"]
    ST --> REP["Finished results reported and published,<br/>no status raised"]
```

**Why.** An agent loop that retries can spend a lot of money overnight. Limits enforced in code, on a ledger that the
journals can prove, make the spend predictable and impossible to reset quietly.

**Use cases.** A project gets 400 USD a month; a ticket whose requirements keep changing gets a fresh window per
version, and a ticket that burns through its own limit stops without affecting the others.

## Cost and time per ticket

**How it works.** Every call records input, cached and output tokens, duration and cost per role, charged at the price
valid on its day. `qj status`, `qj metrics` and `qj budget` show the cost per verified ticket by role and by week,
runner minutes per ticket, where a run's time goes (models, environment, tests), stages over their budget, plan quality
and an agent scorecard. Prompt caching (`models.cache_ttl`) reuses the instructions and context across repairs and
cases. The console's Cost page shows the month against the budget, the most and least expensive tickets and cases,
cost per model, role and stage, filtered by model, label, component and release, compared over weeks, months or
releases, and exported as CSV or XLSX. `qj feedback` records what a FAILED case really was, and escaped defects.

**Why.** "Is this worth it?" needs a number per verified ticket, compared with what the same work costs by hand, and a
way to see which tickets or models drive the spend.

**Use cases.** A test lead exports a quarter's cost per release for a budget review, and sees that one component's
tickets cost three times the average because of huge diffs.
