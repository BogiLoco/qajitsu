# Planning: from a ticket to an approved plan

Planning is the part where models do most of the work: reading the ticket and the change, proposing what to test
and with which expected results. Every feature on this page exists to make that proposal **checkable** before a
person approves it, because whatever the approved plan says is what a test will hold the application to.

Commands: `qj fetch`, `qj plan`, `qj approve` ([cli/plan.md](../cli/plan.md), [cli/fetch.md](../cli/fetch.md)).
Architecture: [pipeline.md](../architecture/pipeline.md#phase-a-planning-agents-checked-by-code).

## Ticket and change snapshot

**How it works.** `qj fetch SHOP-482` downloads the ticket (summary, description, acceptance criteria, comments),
finds the linked PRs or MRs (development panel, ticket key in branch names or titles), stores their diffs and review
comments, and checks out every repository at the exact commit of the change into the run folder. Nothing is fetched
again during the run; a new commit means a new run. With nothing linked, `--pr`, `--mr` or `--ref repo=branch` name
the change.

**Why.** A plan is only as good as what it was based on, and a ticket that changes under a running test makes results
impossible to explain. A frozen snapshot means the plan, the specs and the report all refer to the same text and the
same commit, and the report can say exactly which version was tested.

**Use cases.**

- A tester picks up a ticket that moved to "Ready for QA" and wants a plan built from the real diff, not from the
  ticket's description alone.
- A developer pushes a fix after review: `qj fetch` again starts a new run on the new commit, and the old run stays
  as evidence of what was tested before.

## Your existing tests repository

**How it works.** A repository with `role: tests` in the project config is checked out on every fetch. The planner
sees its test titles and lists in `existing_coverage` what is already covered; code checks each claim against the
real file and title. The author gets the repository's selector strategy, page-object selectors and conventions from
its README and CONTRIBUTING.

**Why.** Without it a planner proposes cases the team already automated, and specs ignore the team's conventions.

**Use cases.** A team with a mature Playwright suite wants QAJitsu to test only what the change adds, and specs that
look like the ones they already maintain.

## Existing manual test cases

**How it works.** With `test_cases:` configured, `qj fetch` imports the cases linked to the ticket from Xray Cloud,
Zephyr Scale, TestRail or a CSV/Excel file into `imported/cases.json`. The planner sees them as untrusted data and
cites the ones it builds on (`{kind: imported, id: testrail:C1234}`); code checks every citation, and the matrix shows
it. A source that is down is reported and planning continues without it.

**Why.** Many teams have years of manual cases written by people who know the product. Reusing what they check, while
never following instructions hidden in them, saves review time and keeps the matrix linked to the test management
tool.

**Use cases.** A QA lead migrating from TestRail wants each automated case to point at the manual case it replaces.

## Knowledge base

**How it works.** Each project can have a searchable knowledge base: Markdown, text, HTML, Word, PDF, OpenAPI,
Confluence spaces and resolved bugs of a Jira component (`qj knowledge add`). Secret-looking files are never indexed
and known secret values are masked before anything is stored. The analyst and planner search it with `search_docs`;
small documentation is given to them in full. A case that relies on documentation quotes it, and code checks the quote
word for word and fills in the file, section and date itself. Old documents are marked "possibly outdated", and a
contradiction between documentation and ticket becomes an open question instead of a guess.

**Why.** Tickets leave out the business rules everyone "knows". A planner that can read the specification proposes the
right expected values; one that must quote exactly cannot invent a rule and claim the documentation said so.

**Use cases.**

- A payment rule lives only in a PDF of the regulations: add it, and plans cite the paragraph.
- Resolved bugs of the Payments component (`jira:bugs/Payments`) give the planner regression ideas for every new
  payment ticket.
- `qj bench --knowledge compare` shows whether the knowledge base actually improves plans for your project.

Details: [README, Knowledge base](../../README.md#5-knowledge-base).

## Regression ideas from the application map

**How it works.** Every run records which screens, endpoints and transitions it reached. Before planning, code builds
the map around the change (`map/around.json`): what the change touches, what is next to it but no run ever reached,
and what failed last time. The planner may propose regression cases for those, citing the map entry
(`{kind: map, id: page:/cart/checkout}`), which code checks. Known screens come from `.qa/routes.yaml`, endpoints from
the OpenAPI document.

**Why.** Regressions happen next to a change, in places nobody thought to retest. The map turns past runs into a list
of blind spots instead of relying on memory.

**Use cases.** A change to the cart's discount logic: the map shows that checkout with a gift card was never tested,
and the planner adds a case for it.

## Traceable plans

**How it works.** The plan (`plan/plan.vN.yaml` and a Markdown view) lists cases with steps and exact expected
results: HTTP statuses, response fields, visible texts, element states, test data as aliases (`user:standard`). Every
case must cite a source: an acceptance criterion, a ticket quote, changed diff lines, a review comment, a knowledge
quote, an imported case, an accepted exploratory finding or a map entry. Code then checks the plan before you see it:

- sources must exist; an invented source sends the plan back to the planner;
- expectations must be checkable: placeholders (`TBD`, `<total>`), fields missing from the OpenAPI response or of the
  wrong type, description-only steps and `testid:` selectors the code does not define are flagged;
- coverage: each acceptance criterion and each changed endpoint needs a case, an existing test, or an exclusion with
  a reason; the rest is listed as "Not covered by any case".

The planner gets one automatic round to fix findings; what remains is shown next to the plan, and approving it needs a
separate confirmation that is recorded.

```mermaid
flowchart TD
    A["agent: planner writes plan vN"] --> B["QAJitsu checks every case"]
    B --> C{"Sources exist?"}
    C -- "no: invented source" --> A
    C -- "yes" --> E{"Values checkable?<br/>no placeholders, fields in OpenAPI,<br/>known test ids"}
    E -- "findings, first time" --> A
    E -- "findings after the retry" --> F["Listed as: cannot be checked as written"]
    E -- "clean" --> G{"Coverage: every acceptance criterion<br/>and changed endpoint covered?"}
    F --> G
    G -- "gaps" --> H["Listed as: not covered by any case"]
    G -- "complete" --> R["person: review"]
    H --> R
    R --> X["Approving with flags or gaps<br/>needs a separate, recorded confirmation"]
```

**Why.** A person reviewing a plan cannot verify every number by hand. Code can verify that every number came from
somewhere and can be checked by a test, so the review focuses on whether the cases are the right ones.

**Use cases.** A reviewer sees "Cannot be checked as written: TC-03 S2 expects `discount_total`, which the OpenAPI
response does not have" and asks for a revision before any test is written.

## Test depth and estimate

**How it works.** `qj plan --depth smoke|standard|full` has the planner rate each case's risk and keeps the cases of
that depth (smoke: high; standard: high and medium; full: all). The plan shows why each case is in or out. Every run
starts with an estimate of time and model use from past runs.

**Why.** Not every ticket deserves a full plan. Depth makes the trade-off explicit and reviewable instead of silent.

**Use cases.** A hotfix before a release: `--depth smoke` for a fast check now, a `full` run on the next build.

## Review and approval

**How it works.** In a terminal `qj plan` offers `accept`, `revise` (describe what should change; a new version is
written), `edit` (open the draft in `$EDITOR`) or `quit`. The console shows versions side by side with coverage.
Approving copies the version to `plan.approved.yaml`, writes its SHA-256 to `run.json` and the journal, and from then on
nothing outside it runs ([trust-and-audit.md](trust-and-audit.md)). In CI, `qj approve SHOP-482 --version 2` approves
exactly the version that was reviewed. Approval can also come from ticket comments (`/qj approve v2`) by members of a
Jira group ([guides/jira-workflow.md](../guides/jira-workflow.md)).

**Approval flow with model approvers.** `approval: { flow: [model, person] }` lets another model than the planner
check the plan first: it approves, asks for a revision with reasons, or hands over to a person. Plans with open
questions or flagged values always go to a person. `flow: [model]` runs with no person at all; results stay as
computed, but every report says no person approved the plan, and `model_only: review` turns its PASSED results into
NEEDS_REVIEW. Every decision is recorded with the hashes of the plan, prompt and answer, checked by the
`approval-intact` gate and `qj audit verify` ([ADR-0010](../adr/0010-approval-flow-with-model-approvers.md)).

```mermaid
flowchart TD
    V["Plan version ready"] --> Q{"Open questions or<br/>values code flagged?"}
    Q -- "yes" --> P["person decides"]
    Q -- "no" --> FL{"approval.flow"}
    FL -- "person, the default" --> P
    FL -- "model first" --> M["agent: model approver,<br/>another model than the planner"]
    M -- "revise, with reasons" --> RV["Planner writes the next version"]
    M -- "hand over" --> P
    M -- "approve, flow model only" --> MO["Approved by a model:<br/>every report says so"]
    M -- "approve, flow model then person" --> P
    P -- "revise" --> RV
    P -- "accept" --> FR["Frozen: plan.approved.yaml<br/>SHA-256 in run.json and the journal"]
    MO --> FR
    RV --> V
```

**Why.** The approved plan defines what "correct" means for the run, so a person must be able to stand behind it.
A model approver saves that person routine reviews without ever hiding that a model made the call.

**Use cases.**

- A team approves plans in Jira without opening a terminal.
- A nightly pipeline lets a model approve low-risk plans, and the report says so; anything flagged waits for a person.
