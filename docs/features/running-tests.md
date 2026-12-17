# Running tests

`qj run <TICKET>` turns the approved plan into executable specs, runs them against an environment and computes a
status for every case. The features on this page widen what a case can test. Each keeps the same rule: the runner and
`@qajitsu/steps` record what happened, and code decides the status from that record.

Commands: `qj run`, `qj watch`, `qj answer` ([cli/run.md](../cli/run.md)). Architecture:
[pipeline.md](../architecture/pipeline.md#phase-b-execution-code-and-runners).

## API, web, mixed and mobile cases

**How it works.** The author writes a spec per case. A trusted parent process performs every API call and drives
every browser and device; the spec runs sandboxed and only asks it to act
([ADR-0004](../adr/0004-trusted-parent-drives-api-and-browser.md)). Web cases run in Chromium (Firefox and WebKit
configurable), with a screenshot per step and, on failure, a full-page screenshot, DOM, video, trace, HAR and console
log. Code reads the recorded traffic, so a failed step lists the requests that went wrong (5xx, 4xx, timeouts,
allowlist refusals, CORS, redirects to login). Mixed cases combine API and UI. Android runs through Appium on an
emulator QAJitsu starts; iOS through a device farm ([guides/mobile.md](../guides/mobile.md)).

```mermaid
sequenceDiagram
    participant S as Spec, sandboxed
    participant P as Trusted parent
    participant A as Application under test
    participant E as Steps: results and evidence
    S->>P: step S1: POST /cart as user:standard
    P->>A: the request, logged in by framework code
    A-->>P: response
    P->>E: request, response, SHA-256 in the manifest
    P-->>S: the response
    S->>P: verify S1 status against plan.expect
    P->>E: assertion: expected from the plan, actual from the response
    Note over S,E: the spec never calls the application itself and never writes a result
```

**Why.** A spec that performed its own calls could also fake them. Keeping every call in trusted code makes the
evidence a record of what really reached the application.

**Use cases.** A checkout change needs an API case for the order total, a web case for the summary page and a
mobile case for the app's confirmation screen, all from one plan.

## Real web pages, not only forms

**How it works.** Specs can upload files (inputs, choosers, drop zones) and check downloads by name, type, size, hash
and content (CSV, JSON, XLSX, PDF). They reach elements inside iframes and Shadow DOM, narrow by context
(`role:row >> has-text:Anna >> role:button:Delete`), follow pop-ups and new tabs, hover, drag, scroll infinite lists,
answer browser dialogs as the plan says, fix the clock, set permissions and location. Logins type account secrets in
the runner (`ui.fillSecret`), fill TOTP codes and codes from e-mail or SMS (`ui.fillCode`), and go through single
sign-on pages. Several users can act in one case, each in their own browser session (`ui.session("buyer")`). Phones
and tablets can be emulated in the browser, always reported as emulated.

**Why.** Real applications are not a login form and a table. Without these actions, the interesting cases would end
up as manual steps or BLOCKED.

**Use cases.** An export button produces an XLSX: the case checks its rows. A chat feature needs a buyer and a
seller in one case. Details: [guides/web-actions.md](../guides/web-actions.md).

## API bodies and protocols beyond JSON

**How it works.** Specs send `multipart/form-data`, urlencoded forms, raw binary and plain text
(`client.multipart(...)`, `client.form()`, `client.binary("<file key>")`, `client.text()`), with files named by their
key in the plan, never by path. A response that is a file is kept as evidence with its SHA-256 and checked like a
download. Form fields and text bodies are masked. GraphQL queries and subscriptions (`api.graphql`,
`api.subscribe`), SOAP and XML (`api.soap`) and WebSocket or server-sent event streams (`api.websocket`,
`api.events`) are performed by the trusted process too; GraphQL and SOAP calls are checked against the schema or WSDL
of the analysed commit, and a call that does not fit is the spec's error, BLOCKED. A rate-limited case is retried only
where a repeat is safe, and still limited after its budget it is BLOCKED, never FAILED or PASSED.

**Why.** File uploads and legacy endpoints are where many bugs hide, and they were the first thing earlier tools left
untested.

**Use cases.** An invoice endpoint returns a PDF: the case checks its name, type and that it contains the order number.

## Waiting for asynchronous outcomes

**How it works.** A plan step with `"wait": { "timeout_s": 30, "interval_s": 2 }` repeats its request or page check
until every expectation of the step holds or the time is up. Only the plan sets a wait. Each round is evidence, the
report shows how long it took, and a check not met in time fails with the last observed value. A round that leaves
out a planned check never counts as met.

```mermaid
flowchart TD
    A["Step with wait: timeout 30 s, interval 2 s"] --> B["Send the request or check the page"]
    B --> C["Record the round as evidence"]
    C --> D{"Every planned expectation<br/>of the step holds?"}
    D -- "yes" --> OK["Step passes, report shows how long it took"]
    D -- "no" --> T{"Time left?"}
    T -- "yes" --> W["Wait the interval"] --> B
    T -- "no" --> F["Step FAILED with the last observed value"]
```

**Why.** Queues, emails and background jobs make "check once" flaky and "sleep 30 seconds" slow. A planned, recorded
wait is neither, and it cannot become a way to skip an expectation.

**Use cases.** An order moves to `PAID` after a payment webhook: the case polls the order until it does.

## Test data per case

**How it works.** A plan case lists the records it needs (`"test_data": [{ "name": "lamp", "kind": "product",
"with": { "stock": 3 } }]`). Code creates them before each attempt through the application's API or the project's
data hook, marks them `qj-<ticket>-<run>-<case>-a<n>`, gives them to the spec (`data.get("lamp")`) and removes them
afterwards (`--keep` leaves them). Data that cannot be created makes the case BLOCKED before any step;
`qj data clean` removes what crashed runs left.

**Why.** Cases that share data interfere with each other and with people using the same environment. Per-attempt,
labelled data makes every attempt independent and every leftover traceable.

**Use cases.** A stock-limit case needs a product with exactly 3 items; a parallel case must not buy one of them.

## E-mail, SMS and webhooks

**How it works.** With `messages: { base_url: https://webhook.site }` every case gets its own inbox address and URL.
A step waits for the message the plan expects (recipient, subject, body text); the message is masked and kept as
evidence, its links are available to later steps, and the inboxes are deleted when the run ends. A message that does
not arrive fails the step, never passes it.

**Why.** Registration, password reset and order confirmation flows end in a message. Without capture, those flows
stop being testable at their most important step.

**Use cases.** Sign-up sends an activation link: the case opens it and checks the account is active.

## Manual steps

**How it works.** A plan step can be `manual: true` with instructions (a code from a hardware token, a physical
device, a printout). The run pauses and asks in the terminal, as a form in the console, or waits for `qj answer` in
CI. The answer is recorded with the person's name and evidence; a failed answer is FAILED, no answer is BLOCKED.
Agents can never answer one ([ADR-0008](../adr/0008-manual-step-outcomes.md)).

```mermaid
flowchart TD
    A["Plan step: manual, with instructions"] --> B["Run pauses at the step"]
    B --> C{"Where is the person?"}
    C -- "terminal" --> T["Prompt in qj run"]
    C -- "console" --> W["Form on the run's page"]
    C -- "CI" --> Q["qj answer SHOP-482 ..."]
    T --> R{"Answer"}
    W --> R
    Q --> R
    R -- "done, with name and evidence" --> P["Step passes"]
    R -- "failed" --> F["Case FAILED"]
    R -- "no answer in time" --> BL["Case BLOCKED"]
    N["An agent"] -. "can never answer" .-x R
```

**Why.** Some steps cannot be automated, and pretending they can either skips them or fakes them. A recorded human
answer keeps the case honest and complete.

**Use cases.** A bank transfer needs a confirmation on a physical device: the tester confirms it in the console and the
report names them.

## Browser and viewport matrix

**How it works.** `web: { matrix: { browsers: [chromium, firefox, webkit], viewports: [...] } }` runs web cases in every
combination. Besides the engines, the matrix takes Google Chrome and Microsoft Edge channels, installed by `qj setup`.
Each combination is named with the exact browser version it ran in, and a case is PASSED only when all combinations
passed. A missing browser is BLOCKED with its install command; real Safari and older versions need a device farm and
are never replaced by another browser.

**Why.** "Works in Chromium" is not "works". And a result that silently ran in a different browser than planned is a
false result.

**Use cases.** A layout change is checked at desktop and phone widths in three engines in one run.

## Locales

**How it works.** `locales: [{ name: pl-PL, timezone: Europe/Warsaw }]` in the project; a case lists the locales it runs
in and gives per-locale expected values (`by_locale`) for number, date and currency formats. Each locale run has its
own results and evidence, and the report shows the status per locale.

**Why.** Formatting bugs show up in one language and not another. Expected values per locale make them visible,
instead of a test that passes in English only.

**Use cases.** Prices must read `1 234,50 zł` in Polish and `1.234,50 €` in German.

## Visual regression

**How it works.** A step can expect `visual: { name, threshold?, mask? }`: its screenshot is compared with the approved
baseline of that browser, viewport and locale (pixelmatch, anti-aliasing ignored, masked regions painted over). Above
the threshold the case is FAILED, with baseline, screenshot and diff. With no baseline it is NEEDS_REVIEW and the
screenshot is proposed. `qj baseline accept` (or the console's Visual baselines page) is the only way a baseline
changes.

**Why.** Text checks miss a button that moved under the footer. A baseline changed only by a person cannot be
"updated" by the test that should fail.

## API, web and mobile at the same time

**How it works.** Lanes run API, web and mobile cases at once, each with its own number of cases in parallel; several
browsers of the matrix run side by side; several phones or tablets split the cases or each run all of them
(`mobile.distribute: matrix`). Pools of test accounts mean running cases never share one. `--sequential` runs one
case after another.

**Why.** A ticket with thirty cases should not take thirty times as long, and parallel cases sharing an account would
produce failures that are not bugs.

## Live progress and watching one case

**How it works.** `qj run` prints cases, steps and attempt outcomes as they happen. `qj watch` and the console's live
view show the step running now and the latest screenshot of each web or mobile case. `qj run SHOP-482 --cases TC-02
--headed --step` runs one case in a visible browser or emulator, pausing before every step (`--slow-mo` slows actions
down). Cases not chosen are NOT_RUN and a stopped case is BLOCKED. Outcomes stay preliminary until the statuses are
computed after the run.

**Why.** A twenty-minute run that says nothing until the end hides a broken environment for twenty minutes. And
when a case fails for a reason nobody understands, watching it step by step is faster than reading a trace.

**Use cases.** A tester debugging a flaky checkout case runs only that case, headed, stepping through it.
