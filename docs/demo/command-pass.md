# Exploratory pass over every command (REQ-NFR-09)

Before a release, every command and subcommand is run on the demo shop in a lab with its own `HOME` (offline ticket
files, Docker, a browser, local models through Ollama). Each defect found gets a regression test that fails without
the fix, then the fix. Flows that need no person also run in `pnpm test:e2e`
(`tests/e2e/command-pass.e2e.test.ts`: a run watched while it runs, publish in file mode, export, promote, then the
regression suite; and the CI helpers with a recorded GitHub event).

How to repeat it: copy `examples/demo-shop` into a scratch folder, run `qj init` there with `HOME` pointing at a
scratch folder, and go through the table top to bottom. Record the date, the commit and every result below.

## Pass of 2026-10-25: QAJitsu testing QAJitsu (dogfood with a local model)

The built `qj` ran the whole flow (init, fetch, plan, approve, run) on DEMO-10 and DEMO-11 in a lab with its own
`HOME`, the demo shop on a local port and `gemma4:e2b` through Ollama, so every prompt, message and check met a real,
weak model. Each finding got a regression test, then the flow ran again to confirm the fix.

| ID  | Finding                                                                                                                                          | Now                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| D1  | the author used `ui.click()` before any `ui.goto()`: four attempts timed out on `about:blank`                                                    | static lint before the run, and the runtime error says no page is open               |
| D2  | the plan guessed texts ("Active" for "Offer active"), which gave a false FAILED                                                                  | expected texts are compared with the recorded pages and flagged for a person         |
| D3  | a change with no diff recorded no pages for the planner                                                                                          | pages are recorded whenever the change shows nothing                                 |
| D4  | pages no link reaches (`/app/offer`, `/app/addresses`) were never recorded, so D2 could not fire                                                 | the snapshot visits the pages the code defines; asset paths (`/sw.js`) are not pages |
| D5  | model repairs failed on misplaced fields: `geolocation` in `elements`, `offer-status` without `testid:`, a selector in `state`, empty `evidence` | the validation error names where the field belongs                                   |
| D6  | a model that cannot plan (context too small) was refused only after the analysis had run                                                         | refused before anything runs                                                         |
| D7  | "Confirm the deletion" planned with the dialog's check but no answer, so the dialog would be dismissed                                           | flagged in the plan: "says how to answer it"                                         |
| D8  | a time-dependent text was planned without a clock                                                                                                | the recorded-text flag says the case needs `browser.clock`                           |
| D9  | the author's prompt never listed `ui.advanceTime()`                                                                                              | listed, with `ui.setOffline()` and `manifest.*`                                      |
| D10 | `qj setup` said Docker was too old when only the Compose v2 plugin was missing                                                                   | names the missing plugin                                                             |
| D11 | a farm-only browser (`safari`) in the matrix would have run on Chromium when the cases ran through an injected executor                          | refused whatever runs the cases, never the primary browser                           |

Second round (2026-10-28), DEMO-11..DEMO-15 through the whole flow, also with `gemma4:e2b` on DEMO-13:

| ID  | Finding                                                                                                                    | Now                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| D12 | a step checking only a WebSocket message or the app manifest was refused at approval as "description only"                 | counted as something to compare                                  |
| D13 | a text the recorded pages show differently blocked approval of a correct plan ("Offline" appears only after going offline) | shown as a note to confirm, never blocking                       |
| D14 | a login form signed in with `ui.fillSecret` or a second user's `ui.session` was refused for not calling `ui.as`            | both count as running as the account                             |
| D15 | the evidence of the message a code came from kept the code in clear                                                        | masked once the code is known                                    |
| D16 | Playwright traces of failed cases kept session tokens and cookies the application set, unmasked                            | traces masked, sensitive headers and cookies by name             |
| D17 | the small model left every case's evidence empty in three repairs                                                          | code fills it from the case type                                 |
| D18 | the planner expected `state.page` from pages that expose no test hook                                                      | snapshots note the hook; such a check is flagged before approval |

Still weak with a 2B model, and left to the person who approves: the planner rarely plans the clock, location or the
dialog answer on its own; the flags above make each gap visible before approval.

## Pass of 2026-10-24: web gaps (uploads, downloads, frames, pop-ups, pointer, scroll, Shadow DOM, dialogs, time)

Every new web action was run through the runner and through the whole CLI (fetch, plan, approve, run, publish) on
DEMO-7..DEMO-10, clean and with each seeded bug (BUG-09..BUG-15), then reviewed critically. What was found and done:

| ID  | Finding                                                                                                                                                                                | Now                                                                                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| G1  | the assertion lock collected actions and control flow but compared neither: a healer could change a request body, a typed value or an uploaded file, drop an action or add a condition | both compared; adversarial suite "lying healer" (7 attempts refused)                 |
| G2  | a step expecting only a download or test state was refused at approval as "description only"                                                                                           | counted as something to compare                                                      |
| G3  | the plan a person approves did not show the files a case uploads or what a download must contain                                                                                       | shown: files, download, state, scroll limit                                          |
| G4  | browser dialogs were dismissed silently by the browser, so confirm-gated flows could never go on                                                                                       | answered as the step says, recorded, checkable (`dialog.*`)                          |
| G5  | no way to test time-dependent pages, browser permissions or location, or staging behind Basic Auth                                                                                     | `browser.clock`, `ui.advanceTime`, `browser.permissions`, `geolocation`, `http_auth` |
| G6  | a download of any size was read into memory                                                                                                                                            | refused over 100 MB before it is read                                                |
| G7  | "content cannot be read" of a download was reported as "not JSON"                                                                                                                      | the real reason is reported                                                          |
| G8  | a second `switchToNewPage` took the same refused pop-up again                                                                                                                          | each pop-up is taken once                                                            |
| G9  | `ui.scrollUntil` that does not find the element: an error would hide a broken infinite list as BLOCKED                                                                                 | not an error; the planned check fails (FAILED)                                       |

Still open, as requirements: several users in one web case (REQ-EXEC-62), mobile web emulation (REQ-EXEC-63),
WebSocket messages of the page (REQ-EXEC-47/AC3).

## Pass of 2026-10-22/23 (third): Jira workflow, cost and time, readiness, reproduce

Probes against `qj workflow sync`, `publish` with a workflow mapping, `fetch` admission, `plan --override-readiness`,
`feedback`, `metrics`, `status`, stage budgets and `models.max_input_tokens`, as tests with the demo shop and file
tickets. Each attack or probe, what happened before, and now:

| ID  | Attack or probe                                                                               | Before                                            | Now                                                                        |
| --- | --------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------- |
| W1  | `/qj approve v1` written before QAJitsu posted v1                                             | approved a version nobody had seen                | refused: only comments written after the version was posted approve it     |
| W2  | `/qj revise ...` and `/qj approve v2` in one batch                                            | v2 approved right after it was written            | refused for the same reason                                                |
| W3  | `/qj reject` after an approval                                                                | run marked rejected, the approval stayed in force | ignored: a decided plan stays decided                                      |
| W4  | `/qj revise` after a reject                                                                   | the planner wrote a new version                   | ignored                                                                    |
| W5  | `/qj approve` from someone outside the approvers group                                        | -                                                 | answered and ignored                                                       |
| W6  | a plan quoting `/qj approve v1`                                                               | -                                                 | QAJitsu's own comments are never commands                                  |
| W7  | a `/qj reject` reason quoting a secret                                                        | stored unmasked in `run.json`                     | masked                                                                     |
| W8  | `plan --override-readiness` with a secret in the reason                                       | echoed unmasked to the terminal (CI logs)         | masked                                                                     |
| W9  | results edited after the run, then `publish` with a workflow                                  | -                                                 | gates fail, the ticket does not move                                       |
| W10 | broken `tickets/workflow.json` at publish                                                     | -                                                 | treated as an open workflow; result published, ticket moved                |
| W11 | a second `fetch` while a live process holds the ticket's run                                  | -                                                 | ignored and logged in `flow.jsonl`; a dead holder does not block           |
| W12 | `workflow poll` with no transition out of the start status                                    | a new run on every poll until the daily limit     | not picked up while the ticket's last run is open; `work reset` frees it   |
| W13 | webhook for a ticket in "Done" (automation fired on any update)                               | a run started                                     | the tracker's status decides: not in the start status, not picked up       |
| W14 | slow webhook client                                                                           | connection held up to Node's defaults             | headers within 10 s, the request within 15 s                               |
| W15 | whole loop: poll, `/qj approve`, run, publish                                                 | ticket stayed in "Plan review" during the run     | moves to "In QA" when the plan is approved; "QA passed" after publish      |
| T1  | real TSAs (DigiCert, Sectigo, FreeTSA): RSA tokens with intermediate certificates             | -                                                 | checked: hash, nonce, signature, purpose; DigiCert chain to its root       |
| T2  | a token that names Ed25519 but carries an ECDSA signature                                     | accepted (Node read it as ECDSA-SHA256)           | refused: the key must be of the family the token names                     |
| T3  | a certificate dated after its own timestamp; a stamp made days later                          | not compared                                      | the first fails `verify-report`; the second is shown with what it proves   |
| T4  | a token planted for another statement; a TSA answering HTTP 500, a refusal, a wrong nonce     | -                                                 | never kept when stamping; a planted one fails `verify-report` and the tool |
| S1  | archive against moto with authentication on (an S3 implementation independent of our signing) | -                                                 | SigV4 accepted, lock held as written, a wrong secret refused with 403      |
| S2  | delete a locked object version as a user allowed everything                                   | -                                                 | refused by the storage (AccessDenied) until the retention ends             |
| S3  | storage that answers 200 but holds no lock; a bucket without Object Lock                      | -                                                 | "not archived" with the reason; the run goes on; `audit archive` retries   |
| S4  | `work reset --delete` and `projects remove` on a locked run                                   | -                                                 | the run stays on disk with the date; the project is not removed            |
| C1  | `models.max_input_tokens: 50`                                                                 | -                                                 | `MODEL_INPUT_TOO_LARGE` before anything is sent, no plan                   |
| C2  | stage budgets of 1 s                                                                          | -                                                 | warning with the measured time, exit code and statuses unchanged           |
| C3  | `feedback` with `--is PASSED`, `--case ../x`, `--escaped ../../etc`, a newline key            | -                                                 | refused, nothing written                                                   |

## Pass of 2026-10-22 (second): attacks on the certificate flow

A deeper review tried to obtain or show a certificate for more than a run produced, first as tests, then live in the
lab with `local/gemma4:e2b` and Docker. Each attack, what stopped it, and what was fixed:

| ID  | Attack                                                                               | Before                                                       | Now                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | edit a result between the end of the run and `publish` / `audit certify`             | certified, the edit included                                 | a run with a key is certified when it ends; every run seals results and specs                                                                                                      |
| A1b | flip the assertions of a result to pass, then publish without `certificate.required` | published with a warning                                     | `run-sealed` publish gate refuses it, with or without a key                                                                                                                        |
| A2  | change the statuses in `run.json` before certifying                                  | the certificate stated the edited statuses                   | statuses are computed from the files when the certificate is issued                                                                                                                |
| A3  | plant an evidence file after the certificate                                         | `verify-report` did not look at files it does not list       | reported as `added after the certificate` (both verifiers)                                                                                                                         |
| A4  | show a certificate with another run's folder                                         | not compared                                                 | `ticket` and `runId` compared with `run.json`                                                                                                                                      |
| A5  | edit `plan.approved.yaml` and its hash in `run.json` together before the run         | the edited plan ran; only the gate and certificate caught it | `qj run` checks the approval records against the journal first: nothing runs                                                                                                       |
| A6  | replace evidence together with a matching manifest, no key                           | not caught                                                   | the seal covers the manifest                                                                                                                                                       |
| A7  | zip with two entries of the same name                                                | the last one was checked                                     | refused                                                                                                                                                                            |
| A8  | a certificate signed with a key planted in `.qa/keys/`                               | trusted inside the project                                   | still trusted there (whoever can write the repository is trusted); the result says `from .qa/keys/<file>`, and with the project's key from another channel (`--key`) it is refused |
| A9  | an agent writes `certificate/`                                                       | not in the guard's protected paths                           | denied                                                                                                                                                                             |
| A10 | forged names with `..` in a certificate                                              | fixed in the first pass                                      | refused                                                                                                                                                                            |

Also found: in `explore --cli` a stop (Ctrl+C or the time box) that came while a command was being started, before it
listened for the stop, was missed, and the command ran to its own 20 s timeout; it is checked again once the listener
is attached. This was the cause of a test that failed only under load. Bytes appended to journals after the
certificate are reported, not failed. Rendering a certified run's reports with a newer QAJitsu can change them (a new
gate, for example); the certificate names the versions that rendered them.

## Pass of 2026-10-22: audit trail, certificate, quality gate, spec review

Commit `c3107c9`; model `local/gemma4:e2b` for every role; Docker 24.0.6 (Compose 2.23.0); macOS 14.5 arm64; a fresh
lab (`examples/demo-shop` copied, its own `HOME`, the signing key in base64 in the lab's `.env.local`).

| Command                                         | Checked                                                                                                        | Result                                             |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `audit keygen`                                  | key created twice (rotation); private key 0600 in a 0700 folder, never printed; public keys in `.qa/keys/`     | ok                                                 |
| `run --build --review-specs` (no terminal)      | gemma writes 4 specs; the run stops before anything ran; containers and env files gone; 8 model calls stored   | ok; stops before building the environment now (E2) |
| `review-spec`, `--accept`, `--send-back`        | spec shown next to its plan; TC-04 sent back twice ends BLOCKED with the reviewer's reason                     | ok after B2, E5; the reason is an instruction now  |
| `audit trail`                                   | complete trail with image digest, versions, environment and the change records                                 | ok after B1                                        |
| `audit certify`, `publish`                      | certificate issued, reused on publish, stamped into `report.html` and the comment                              | ok after E3                                        |
| `verify-report` (project, zip outside, rotated) | valid in the project, on the zip in another `HOME` with `--key`, the old export after a key rotation           | ok                                                 |
| `audit export`, `tools/verify-certificate.mjs`  | `shasum -a 256 -c SHA256SUMS` all OK; a result edited in the export: `changed: results/TC-01.json` from both   | ok                                                 |
| tampering in the run folder                     | `verify-report` names the file; `audit certify` refuses; `publish` names the reason; re-rendered reports match | ok after E4                                        |
| quality gate on a hand-written spec             | empty catch, conditional verify, constant actual: BLOCKED with all three findings                              | ok; NOT_RUN of the other cases fixed (E6)          |

### Defects found and fixed

| ID  | Command                    | Defect                                                                                                       | Fix                                                                 |
| --- | -------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| B1  | `audit trail`              | the walk skipped `repos/` entirely: the diff and change records were neither in the trail nor certified      | only checked-out code under `repos/<alias>/` is left out            |
| B2  | `run --review-specs`       | a rewrite that failed its checks was not recorded, so the next run asked the author again                    | recorded as `rewrite_failed`; the case stays BLOCKED                |
| B3  | `run --review-specs`       | the reviewer's reason reached the author as untrusted data, which the model is told to ignore                | passed as an instruction (it comes from the person running QAJitsu) |
| E1  | `init`                     | NOT READY listed Android and Appium but not a missing Compose plugin or browser, unlike `doctor`             | both use the same missing-tool checks                               |
| E2  | `run --review-specs`       | built the Docker environment (about 20 s) only to stop for the review                                        | stops before the environment when only a person is awaited          |
| E3  | `publish`                  | printed the certificate lines twice                                                                          | once, in the comment preview                                        |
| E4  | `publish`                  | without a certificate it pointed to `qj audit trail`, which does not show a file changed after a certificate | names the reasons                                                   |
| E5  | `run --review-specs`       | the waiting message did not name cases that will not run (author failed, rewrite failed)                     | names them with the reason                                          |
| E6  | `run --cases` (env failed) | an unhealthy or failed environment made unchosen cases BLOCKED instead of NOT_RUN                            | only the chosen cases are BLOCKED                                   |

Security review of the new code: names in a forged certificate could point outside the run folder (`../..`); both
verifiers refuse them now. A reviewer's free-text reason is masked before `run.json` stores it.

## Pass of 2026-10-21

Commit `ae9a935` plus the fixes listed below; models: `local/gemma4:e2b` (planner, author), `local/qwen3:14b`
(analyst, explorer, approver); Docker 24.0.6; macOS 14.5 arm64; no Android SDK installed.

| Command                                                                                                | Checked                                                                                                                             | Result                                                                 |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `init`                                                                                                 | new repository with `ANTHROPIC_API_KEY` in `.env.local`, `--yes`                                                                    | ok; next-step text fixed (P3)                                          |
| `use`, `projects list/current/archive/unarchive/export/remove`                                         | a second project, archived, restored, exported, removed                                                                             | ok; remove now names the exported profile it deletes (P4)              |
| `projects import`                                                                                      | covered by `project-profile.test.ts`                                                                                                | not run live                                                           |
| `knowledge add/list/search/sync/reindex/remove`                                                        | README and BUGS of the demo shop                                                                                                    | ok; unquoted search words accepted (P5)                                |
| `knowledge reset`                                                                                      | covered by `knowledge.test.ts`                                                                                                      | not run live (clears the lab's base)                                   |
| `setup --check`                                                                                        | plan for a machine without the Android SDK                                                                                          | ok                                                                     |
| `setup` (install)                                                                                      | 2.3 GB Android SDK                                                                                                                  | not run live; covered by `setup.test.ts`                               |
| `doctor`, `--online`, `--models`, `--models --online`                                                  | missing Android SDK and Appium, `.env.local` mode 644/600, a fake key against the real Anthropic API, approver equal to the planner | ok after REQ-GEN-08; approver check fixed in that pass                 |
| `fetch`, `plan`, `plan --revise`, `approve`, approval flow                                             | gemma plans, qwen approves (`[model, person]`, `[model]`, Jira comments)                                                            | ok; gemma4:e2b writes descriptions instead of values, which code flags |
| `run --build`, `export`, `publish`, `publish --auto-publish`                                           | run with five FAILED cases                                                                                                          | ok; export now says what its exit code means (P1)                      |
| `test --build --dry-run`                                                                               | whole flow without a terminal                                                                                                       | ok: stops after the plan and names the commands to continue            |
| `explore`, `explore review`, `explore promote`                                                         | browser session S01 (qwen3), review of its items                                                                                    | ok; `--session` optional with one session                              |
| `env check`, `env render`, `env up`                                                                    | demo shop built from the run's worktree                                                                                             | ok                                                                     |
| `runs`, `status`, `note`, `resume`, `work reset`, `clean`, `gc --dry-run`, `clean --project --dry-run` | after several runs                                                                                                                  | ok; unquoted note text accepted (P5)                                   |
| `logs`, `evidence`, `evidence --failed`, `map`, `metrics`, `release`                                   | executed run                                                                                                                        | ok                                                                     |
| `audit verify`, `--all`                                                                                | 14 runs, one interrupted during `fetch`                                                                                             | ok: the run without a journal fails the audit, as it must              |
| `bug`                                                                                                  | five FAILED cases, no terminal                                                                                                      | ok: asks for `--yes`                                                   |
| `promote`, `regression`                                                                                | lab has no PASSED case and no tests repository                                                                                      | refused with the reason; the flow runs in `pnpm test:e2e`              |
| `watch`                                                                                                | during and after a run                                                                                                              | in `pnpm test:e2e`                                                     |
| `ci detect`, `ci publish-plan`, `ci comment`                                                           | no CI; recorded GitHub event in `pnpm test:e2e`                                                                                     | ok; a change of an unknown host is refused                             |
| `baseline accept`                                                                                      | API-only run                                                                                                                        | ok: nothing to accept                                                  |
| `telemetry export`                                                                                     | no OTLP endpoint configured                                                                                                         | ok: says so                                                            |
| `pull`                                                                                                 | file tickets                                                                                                                        | ok: refused, it needs Jira                                             |
| `answer`                                                                                               | no step waiting                                                                                                                     | ok: `NO_PENDING_STEP`                                                  |
| `pnpm demo`, `pnpm test:e2e`                                                                           | the whole offline demo and every end-to-end suite                                                                                   | ok after D2 (mobile suite skipped: no Android SDK)                     |
| `bench`                                                                                                | five cases with real models take hours                                                                                              | not run live; covered by `bench.test.ts`                               |

### Defects found and fixed

| ID  | Command                    | Defect                                                                                                                                               | Fix                                                             |
| --- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| P1  | `export`                   | exit code 1 after writing the files, without a word why                                                                                              | prints the statuses and what the exit code means                |
| P2  | `regression`               | the estimate of a run without models said "models ≈ 0k tokens (cost unknown ...)"                                                                    | says "no models"                                                |
| P3  | `init`                     | the next step said "choose models in models.roles" right after they were chosen                                                                      | names `doctor --models` instead                                 |
| P4  | `projects remove`          | deleted a profile `projects export` had just written into the project's home, silently                                                               | lists it as deleted with the project                            |
| P5  | `knowledge search`, `note` | unquoted words failed with "too many arguments"                                                                                                      | take the words as one text                                      |
| D1  | `doctor --models`          | passed an approver that was the planner's own model, which `qj approve` refuses                                                                      | flags it (REQ-GEN-08)                                           |
| D2  | `pnpm demo`                | broken since the 401 check of 2026-10-18: the recorded plan's TC-02 named no test account, so approval stopped; `pnpm test:e2e` is not part of PR CI | the recorded plan names `user:standard`, as its spec always did |
| T1  | test suite                 | the Ctrl+C clean-up test of `explore --cli` failed once under load                                                                                   | checks that the process is gone, in either list                 |

The previous pass (2026-10-17/18, findings F0–F27) is summarised in the pull requests of `feat/exploretests` and
`fix/anthropic-trial`.

## Pass of 2026-10-30/31: API bodies, waits, test data, environment readiness

`qj` on the lab project with gemma4:e2b through Ollama, and the demo-shop self-test (`pnpm test:e2e`) in the
production sandbox: DEMO-16 (multipart upload, file download, processing that becomes ready: BUG-21, BUG-22), DEMO-17
(products created per case: BUG-23) and DEMO-7 (a CSV download in the browser).

| ID  | Where                      | Defect                                                                                                                                                       | Fix                                                                                                                   |
| --- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| S1  | sandbox (`qj run`)         | the child got only status, fields, texts and elements for `plan.expect()`: a download, state, manifest or message expectation errored (BLOCKED) in real runs | the child gets every planned field; DEMO-7 now runs in the self-test                                                  |
| S2  | `ui.upload`, `plan.expect` | a key every object has (`toString`) passed the static check and the child's lookup                                                                           | only the plan's own keys count                                                                                        |
| W1  | waits                      | a later round could leave out the check that kept failing and count as met (adversarial test before the commit)                                              | a round is met only when it checked every planned field                                                               |
| C1  | `qj gc`                    | the audit archive's retention compared the file time on disk with the run's clock; the test failed from the day the dates met                                | counted from the journal's last entry                                                                                 |
| G1  | `qj fetch`                 | a mirror partly removed from the cache (a cleaner of `/tmp`) failed with `GIT_FAILED`                                                                        | cloned again; a healthy mirror is kept when the origin is unreachable                                                 |
| D1  | `qj plan` (gemma4:e2b)     | the planner read products by `{id}` without creating them, so a case would test a record that does not exist                                                 | flagged: "reads a record the case never creates"; sent back once, then shown to the reviewer, and approval refuses it |
| D2  | `qj run` (gemma4:e2b)      | the author made up a product id (`some_product_id`) instead of `data.get("shelf")`: a false FAILED, which triage called a product bug                        | a spec must read every record of its test data; otherwise it goes back to the author                                  |
| D3  | `qj plan` (gemma4:e2b)     | records put under `data` were refused with "Use aliases like user:standard", which did not help the model                                                    | the message points to `test_data`                                                                                     |

Still a limit of the 2B model: it ignores the kinds of test data and a reviewer's instruction about them in about half
of the runs; code stops such plans at approval, so nothing wrong runs. With the fixture plans every case behaves as the
seeded bugs say.

## Pass of 2026-11-03: the published CLI with installed plugins

Every package was packed as it would be published, and the CLI was installed from those tarballs into a clean
folder. That installation contains only the five core adapters (95 MB on disk). The lab project's plugins were then
installed with `qj plugin add --file`: runner-api, runner-web, runner-mobile, env-compose and knowledge-lancedb.

Runs with that `qj`, the reviewed plans and specs of the repository, and gemma4:e2b:

- DEMO-16 (API): 3 PASSED, GO. With `BUG_DOCUMENT_TRUNCATED`, TC-01 FAILED, NO-GO.
- DEMO-11 (web: service worker, offline): 2 PASSED, GO.
- `run.json` records each plugin with its version and source.

| ID  | Where                     | Defect                                                                                                                                                              | Fix                                                                                        |
| --- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| P1  | spec type check           | the verifier looked for the steps types in a sibling folder, which a pnpm installation does not have: every spec BLOCKED with "Cannot find module '@qajitsu/steps'" | the verifier depends on `@qajitsu/steps` and resolves it                                   |
| P2  | installed web runner      | npm resolved `playwright-core` `^1.63.0` to a newer version than the installed browsers: every web attempt errored                                                  | `playwright-core` pinned to `1.63.0` in the CLI and the runners; a contract test checks it |
| P3  | `qj plugin add` (LanceDB) | npm installed LanceDB's optional embedding helpers (onnxruntime, 362 MB) that QAJitsu never loads                                                                   | `omit_optional` in the manifest: installed as empty packages                               |
| P4  | plugin guard              | the first scan found five manifests that declared less than their code does                                                                                         | corrected; a contract test runs the scan on every adapter                                  |
| P5  | `pnpm pack` after a move  | `tsc` keeps stale files in `dist/`: `ticket-jira` still carried the moved `file-source.js`, and the guard refused it                                                | packed after `pnpm clean`; CI publishes from a fresh checkout                              |
| P6  | `qj plugin remove`        | removing a plugin that comes with the installation said "still used"                                                                                                | says it comes with the installation                                                        |

## Console pass, stage A1 (from 2026-12-06)

Each pull request of the web console plan (`docs/architecture/console-a1-plan.md`) is tried with the built `qj` in a lab
with its own QAJitsu home, and from PR 4 on also by QAJitsu testing its own console (`examples/console-selftest/`).

PR 2 (one-time sign-in links): `qj console --signin-url` with no console running says so; with one running it prints a
link that signs in once (303, then 403), as does the address the console printed; `console.json` is 0600, holds no
token and is removed when the console stops with SIGTERM.

| ID  | Where        | Defect                                                                                                                       | Fix                                                                                     |
| --- | ------------ | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| C1  | `qj console` | in a QAJitsu home with no project yet it stopped with PROJECT_NOT_SELECTED, so its "No projects yet" page could never appear | the console needs no selected project, like `init` and `projects`; a test runs it fresh |

PR 3 (job mode): with `QAJITSU_JOB_DIR` set, `qj fetch` writes its state (its pid and start time) and ends with
`end.code` 0; `qj run` without an approved plan ends with `end.code` 3 and a plain error in the job log.

| ID  | Where                   | Defect                                                                          | Fix                                                                 |
| --- | ----------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| C2  | job mode, wrong job dir | a `QAJITSU_JOB_DIR` outside the QAJitsu home stopped with a stack trace, exit 1 | a plain `Error [JOB_DIR_INVALID]` line and exit 3; a test checks it |

PR 4 (the console starts jobs): from a ticket's page in a running console (signed in with `qj console --signin-url`),
Fetch with `ref=app=main` started a job, the browser was sent to its page, the job ended "ended (exit 0)" with its log
shown, a `file://` pull request address was refused (409) and the home page listed the job in its tray. Self-review of
the job page: a log replaced by a link was read through the link while its job still ran; it is now read without
following links, only as this user's private file and within the scan limit, with a test.

PR 4c (QAJitsu testing its console): `examples/console-selftest/` runs a hand-written pack (SELF-1: Fetch from a
ticket's page) with `qj regression --from packs` in a real browser against a running console. The first run ended
BLOCKED with the reason, never PASSED: the environment check went to `/health` at the root of the host.

| ID  | Where                        | Defect                                                                                                                                                                               | Fix                                                                                        |
| --- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| C3  | environments with a sub-path | a `base_url` with a path (an application under `/shop/`, the console's random path) is lost for paths starting with `/`: health, `ui.goto` and API requests hit the root of the host | REQ-ENV-14: paths are resolved under the path of `base_url` (`appUrl` in core), with tests |

After REQ-ENV-14 the self-test went further and found two more defects; with them fixed, SELF-1 PASSED: the browser
signed in through the one-time link, opened the ticket's page under the console's path, started Fetch and saw the job
end "ended (exit 0)" with its command. The first spec also met QAJitsu's own strictness: "ended (exit 0)" is on the
page twice once the job ends (tray and table), and the runner refused to pick one; the spec names the table cell.

| ID  | Where                       | Defect                                                                                                                                                                              | Fix                                                                                     |
| --- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| C4  | console forms               | pages sent `Referrer-Policy: no-referrer`, under which browsers send `Origin: null` with a form: every button (approve, revise, edit, start) was refused with 403 in a real browser | `same-origin`: the browser sends the console's own origin, still nothing to other sites |
| C5  | verdict of a regression run | with the auditor on (the default) a regression run, which calls no model, was refused for a missing audit record: its cases ended NEEDS_REVIEW, never PASSED                        | no auditor or canary record is expected in a regression run; an agent cannot mark one   |

PR 6 (`qj cancel`): during a running self-test (`qj regression` of SELF-1 against the console) `qj cancel SELF-1` from
another terminal stopped it: TC-01 BLOCKED "cancelled by bogi", no certificate, the `run-not-cancelled` gate failed and
the suite read NOT VERIFIED.

| ID  | Where                                    | Defect                                                                                                                                                                                                              | Fix                                                                                                     |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| C6  | sandbox, on cancel                       | an operation still in flight when the cancel stopped the sandbox replied over the closed IPC channel; the unhandled error crashed the whole `qj`                                                                    | replies only to a child that still runs; IPC errors after the attempt settled are absorbed; an e2e test |
| C7  | `qj publish`, a run in which no case ran | publishing a run whose every case was BLOCKED failed with a bare `ENOENT ... evidence/manifest.json`: such a run writes no evidence, and the zip asked for the manifest anyway (found by the console self-test lab) | the zip takes the manifest only when the run has one; the statuses publish; a regression test           |
| C8  | console, a job's question                | after an answer the job page asked the same question again, without refreshing, until the job took the answer (found by SELF-6)                                                                                     | the page says "Answer sent" and follows the job; a test                                                 |

PR 7 (Cancel in the console): `pnpm selftest:console` runs the console self-test in one command; SELF-1 and SELF-2
PASSED. SELF-2 starts a Plan job whose model never answers, presses Cancel on its page and sees its process gone.
