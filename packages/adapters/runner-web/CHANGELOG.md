# @qajitsu/adapter-runner-web

## 0.7.0

### Patch Changes

- Updated dependencies [309d9eb]
- Updated dependencies [ff4d5af]
  - @qajitsu/core@0.7.0
  - @qajitsu/steps@0.7.0
  - @qajitsu/adapter-runner-api@0.7.0
  - @qajitsu/toolchain@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [bca9c5f]
- Updated dependencies [7264318]
- Updated dependencies [199f95d]
- Updated dependencies [6765aa2]
  - @qajitsu/core@0.6.0
  - @qajitsu/steps@0.6.0
  - @qajitsu/adapter-runner-api@0.6.0
  - @qajitsu/toolchain@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [471a9cd]
- Updated dependencies [f17d1d9]
  - @qajitsu/core@0.5.0
  - @qajitsu/steps@0.5.0
  - @qajitsu/adapter-runner-api@0.5.0
  - @qajitsu/toolchain@0.5.0

## 0.4.0

### Minor Changes

- cadb4b8: The console's live view shows the requests of each web case's page (documents, XHR and fetch, with the step they
  happened in) next to the API calls, and the runner output: what each case's sandbox printed, masked, as it comes.
  `AttemptProgress` gains `request` and `output`.

### Patch Changes

- d144201: Applications under a sub-path (REQ-ENV-14): with `base_url: https://host/shop` every path a plan, spec or profile names
  (health, version, login, `ui.goto`, API, GraphQL, stream and test data requests) is resolved under `/shop/`; a path
  that would leave it is refused. Console pages let the browser send their own origin with a form (buttons were refused
  in real browsers), and a regression run no longer waits for an auditor record it cannot have.
- 8e26642: Mobile step and failure screenshots now black out the fields an account secret or a code was typed into (REQ-EXEC-67/AC4):
  the device screenshot ignored the masks, so the trusted runtime paints the fields over from their boxes, and keeps no
  screenshot when it cannot.
- Updated dependencies [d144201]
- Updated dependencies [5a6d2d6]
- Updated dependencies [bf0daac]
- Updated dependencies [9099bbc]
- Updated dependencies [d45199f]
- Updated dependencies [2b8d9e0]
- Updated dependencies [bb47de9]
- Updated dependencies [9138364]
- Updated dependencies [139750e]
- Updated dependencies [c06c070]
- Updated dependencies [a3368b0]
- Updated dependencies [75e25c5]
- Updated dependencies [cadb4b8]
- Updated dependencies [79f42d5]
- Updated dependencies [46bfe4d]
- Updated dependencies [8e26642]
- Updated dependencies [0521d91]
- Updated dependencies [2fe5564]
- Updated dependencies [6ed19d2]
- Updated dependencies [155e4f2]
- Updated dependencies [a50759c]
- Updated dependencies [930d976]
- Updated dependencies [b47e6a4]
  - @qajitsu/core@0.4.0
  - @qajitsu/steps@0.4.0
  - @qajitsu/toolchain@0.4.0
  - @qajitsu/adapter-runner-api@0.4.0

## 0.3.0

### Patch Changes

- Updated dependencies [cb7c374]
- Updated dependencies [5d8dd94]
- Updated dependencies [2fe6bb4]
- Updated dependencies [51fc3c7]
- Updated dependencies [fb7628a]
  - @qajitsu/core@0.3.0
  - @qajitsu/toolchain@0.3.0
  - @qajitsu/adapter-runner-api@0.3.0
  - @qajitsu/steps@0.3.0

## 0.2.0

### Patch Changes

- @qajitsu/adapter-runner-api@0.2.0
  - @qajitsu/core@0.2.0
  - @qajitsu/steps@0.2.0
  - @qajitsu/toolchain@0.2.0

## 0.1.0

### Minor Changes

- 18f9746: Failure screenshots mark the failing element (REQ-EVD-08): when a web or mobile step fails, a copy of its screenshot gets a numbered red box around each element whose assertion failed and each region that differs from the visual baseline (`<step>-annotated.png`, with `<step>-annotations.json` listing field, expected and actual value); a missing element is noted, and with a baseline the baseline copy is marked too. The original screenshot is unchanged and no status changes. `report.html`, `qj evidence --failed`, the ticket comment and `qj bug` show the annotated copy first. New `ScreenBox`/`ScreenMark` types, `regions` on image comparisons, optional `bounds` on UI drivers and `annotate` on the case runtime.
- 6da421c: Selectors for any web or mobile application (REQ-EXEC-21): `web.test_id_attribute` (e.g. `data-qa`) for `testid:`,
  the element inventory and snapshots; new selector kinds `placeholder:`, `alt:`, `title:`, `id:` (web) and `id:`,
  `xpath:` (native apps); on Android `testid:` also finds the resource id. The inventory finds Android `@+id`, SwiftUI
  `.accessibilityIdentifier`, Flutter `Semantics(identifier:)`, `Key` and `ValueKey`. Static checks accept only the
  kinds of the case's platform and flag `xpath:` for review. Prompts list selector kinds by stability and no longer use
  demo-shop ids. A screen without any addressable element makes the case BLOCKED with that reason.
- c3aea49: Snapshot of the running application (REQ-EXEC-22). Drivers list the elements a page or screen shows
  (`UiDriver.elements`, from Playwright's accessibility snapshot and test ids, or from the Appium page source). Before
  writing specs, `qj run` records each web case's pages and the app's first screen and gives the author every element
  with the selectors that find it; selectors found nowhere go back to the author once. A failed UI attempt keeps
  `failure-elements.json` for the healer, which now heals mobile cases too. `qj plan --env/--snapshot` records the
  environment's pages when the code is not available, and the plan check flags elements no recorded page shows.
- f3cf459: Browser channels and versions (REQ-EXEC-66): `web.browser` and `web.matrix.browsers` accept `chrome`, `chrome-beta`,
  `msedge` and `msedge-beta`; `qj setup` installs the ones the matrix names (not on Linux arm64) and `qj doctor` lists
  them with the version the browser reports. Every web attempt records the exact browser and version
  (`attempts[].browser`), and the matrix, report and ticket comment name them per combination. `safari` and versioned
  entries such as `chrome@118` are accepted but run only on a device farm: without one their combinations are BLOCKED
  with the reason, never replaced by another browser, and they cannot be the primary browser. The planner also gets
  repair hints for a selector used as a `state` path and for a case without evidence.
- 7a85b02: Browser and viewport matrix (REQ-EXEC-13): `web.matrix` runs web cases in every browser × viewport combination with results and evidence per combination; `combineStatuses` makes a case PASSED only when every combination passed; a missing browser is BLOCKED with the install command; matrix, report and Jira comment show the status per combination.
- 730f710: Logins for real web applications (REQ-EXEC-67): the HTTP login can use the `Set-Cookie` of its response as the
  session (no `token_path`), login scripts can print `cookies` or a Playwright `storage_state`, and `web_session:
  { storage: cookies }` makes `ui.as(alias)` load them for the application's origin only. `ui.fillSecret(selector, alias,
  "password" | "username")` types an account's secret into a login form: the runner resolves it, screenshots black the
  field out, and specs, agents, evidence and the journal see only the mask. Traces kept as evidence are now masked,
  including sensitive headers and cookies the application set during the test. `zip`/`unzip` moved to
  `@qajitsu/core` (still exported by `@qajitsu/report`). Demo shop: sign-in with an HttpOnly cookie and BUG-18 (DEMO-13).
- 59cba3d: Touch gestures and emulated phones (REQ-EXEC-41, REQ-EXEC-63): `ui.tap`, `ui.doubleTap`, `ui.longPress`, `ui.swipe`,
  `ui.pinch` and `ui.pullToRefresh`, planned relative to their target (an element or the screen) so they work on every
  screen size; native apps run them as W3C touch actions through Appium and gain `ui.scrollUntil`; web pages run them as
  Chromium touch events. Each gesture's path is evidence and is drawn on the step's screenshot. `web.matrix.devices`
  adds emulated devices from Playwright's list (`iPhone 15`, `Pixel 7`) next to the viewports; reports name them as
  emulated. Demo shop: a touch gallery with BUG-20 (DEMO-15).
- e27cccf: Run one case with a live view (REQ-EXEC-16): `qj run --cases TC-02` runs only the chosen cases of the approved plan (the others are NOT_RUN, "not selected"); `--headed` shows the browser or the emulator window and `--slow-mo <ms>` slows browser actions; `--step` pauses before every step in the trusted parent, with the case's time limit standing still, and a stop leaves the case BLOCKED in every retry. New optional `pause` on `AttemptRequest` (`StepPause`, `PausedStep`) and `slowMoMs` on the web runner.
- dcca1a0: Locale runs (REQ-EXEC-14): project `locales` with time zones; plan cases list their locales and give per-locale expected values (`expect.by_locale`, only planned keys); each locale runs with the plan resolved for it (`planForLocale`), the browser locale and time zone and an `Accept-Language` header; the case is PASSED only if every locale passed; reports show the status per locale.
- 52ebfb2: Analysis of the recorded network traffic, AC3..AC7 (REQ-EVD-09).
  
  Every web attempt writes `network-analysis.json`, and each finding names its entry in `network.har`. The report
  lists the findings as observations, never as results:
  
  - **Performance:** the number, size and slowest requests per step, with warnings from
    `observations.network.budget` or a case's `network_budget`.
  - **Security:** tokens and personal data in URLs, mixed content, missing security headers, and cookies without
    `HttpOnly` or `Secure`.
  - **Contract (opt-in):** with `observations.network.response_bodies.enabled`, the page's JSON responses are kept
    masked and size-limited, and checked against the OpenAPI description.
  - **Changes since the last run of the same approved plan:** endpoints that appeared, disappeared or changed status
    or shape, and steps that became much slower.
- 24d21c4: Passive observations (REQ-EVD-07): web runs record browser console errors, 4xx/5xx responses and axe-core WCAG A/AA
  violations of every visited page in `observations.json`; with OpenAPI contract mismatches they are listed in their
  own section of `report.html` and the Jira comment and never change a status or a count. Configure under
  `observations:` (switch checks off, ignore entries). New dependency: `axe-core` (MPL-2.0).
- d715935: The web runner (Playwright browsers, screenshots, video, trace, visual checks, browser logins) is a plugin (REQ-GEN-11/AC1): `qj plugin add runner-web`; `qj setup` installs it for a project with `test_types: [web]`, together with the API runner it needs. A run loads it only when the plan has web cases or a spec drives a browser. `playwright-core` is now pinned to `1.63.0` in the CLI and the runners, because the browsers are installed for one version.
- 32c1b62: Installable web apps and offline mode (REQ-EXEC-65): a web case can allow service workers with
  `browser.service_workers: true` (Chromium only, where every request of the worker stays on the allowlist; elsewhere the
  case is BLOCKED with the reason), a step can go offline and back with `ui.setOffline(true|false)`, and `manifest.*`
  checks the page's web app manifest (`name`, `short_name`, `start_url`, `display`, number of `icons`) and whether a
  service worker controls the page (`manifest.controlled`). The author's prompt now also lists `ui.advanceTime()`.
- 28ab015: Automated logins for test environments (REQ-EXEC-55): accounts can carry a TOTP seed (`totp: secret://...`) whose
  codes QAJitsu computes when they are typed (`ui.fillSecret(sel, alias, "totp")`, `{{totp}}`, `QAJITSU_TOTP` for login
  scripts); `ui.fillCode(sel)` types the code of the e-mail or SMS the step's plan expects (`message.code` pattern), and
  no message in time fails that check; `login: { browser: ... }` runs SSO through the identity provider's pages with
  redirects, keeps only the application's own session, loads only allowlisted provider origins and reuses one login per
  account and run; `test_headers` sends the application's test mechanisms (a captcha bypass) to its own origin only.
  Captchas are never solved. The planner's answer gets missing evidence filled by code; plan flags about texts the
  recorded pages show differently no longer block approval. Demo shop: a fictional identity provider with TOTP.
- 76edd93: Stage 5: web and mixed tests. The trusted parent drives a Playwright browser for sandboxed specs (ADR-0004) with a
  screenshot per step, full-page screenshot, DOM, video and trace on failure, HAR and console per case; `ui.*` in the
  steps API and `elements`/`texts` expectations in plans; the healer limited to selectors and waits by an AST diff
  (healed passes are NEEDS_REVIEW); parallel workers; `qajitsu logs`, a timeline and a transition graph in report.html;
  `qajitsu evidence` opens the report, videos and traces; `qajitsu pull` downloads CI evidence from Jira; ffmpeg video
  compression before upload. `CaseRuntime.endStep`, `verify` and `finish` are now async.
- ee9111a: Stage 8: mobile. `@qajitsu/adapter-runner-mobile` drives Android (UiAutomator2) and iOS (XCUITest, device farms) apps
  through Appium with WebdriverIO from the trusted parent; specs use the same `ui.*` API plus `ui.back()`. QAJitsu
  starts and stops the Android emulator and the Appium server, takes the app from CI artifacts of the change SHA
  (`downloadArtifact` for GitHub Actions and GitLab CI), a worktree file or a build command, runs mobile cases
  sequentially on the device, and records a screenshot per step, the screen recording, logcat/syslog and the page
  source on failure. Unavailable platforms (iOS without Xcode or a farm) make cases BLOCKED with the reason. New
  `mobile` config section; `UiDriver` gains `back()`.
- 08e6842: The recorded traffic is read by code (REQ-EVD-09/AC1+AC2): every request of the page is tied to its step; a failed or
  blocked step lists the requests that went wrong (5xx, 4xx, timeouts, connection errors, allowlist refusals, CORS,
  redirects to login) in `steps[].network`, `S1-network.json` and next to the failure in the report, and the failure
  hints get it as structured data. Every attempt records the pages and endpoints it reached (`attempts[].requests`),
  and the report lists which case reached which endpoint of the change. Web cases can check the page's WebSocket
  messages (REQ-EXEC-47/AC3): `websocket.received.<n>` and `websocket.sent.<n>`, frames kept per step. Plan checks also
  flag a dialog without an answer, invented manifest elements, and count a changed page as covered by a web case that
  opens it. The demo shop gets a support chat over a WebSocket with BUG-17.
- 24308e8: Visual regression (REQ-EXEC-12): `expect.visual` compares a step's screenshot (masked regions) with the baseline in `.qa/baselines/` per browser, viewport and locale; above the threshold → FAILED with baseline, screenshot and diff; no baseline → NEEDS_REVIEW (`review` assertions never PASS) with the screenshot proposed; `qj baseline accept` (manifest-checked) is the only way baselines change. New dependencies in runner-web: pngjs 7 (MIT), pixelmatch 8 (ISC).
- c2d6ffe: Web cases can upload and download files (checked by name, type, size, hash and CSV/JSON/XLSX/PDF content), work
  inside iframes, pop-ups and new tabs, hover, double and right click, drag and drop, press keys, scroll infinite lists,
  reach into Shadow DOM, check canvas content through the application's test hook or an element screenshot, answer
  browser dialogs, run at a planned time and move it, use browser permissions and a location, and reach staging behind
  HTTP authentication. The assertion lock now also compares actions and control flow, so a healer cannot change what a
  test does.

### Patch Changes

- 1384f6e: Plugins installed on demand (REQ-GEN-11). `@qajitsu/core` adds `PLUGIN_API_VERSION`, `PLUGIN_TYPES`,
  `parsePluginManifest` and `PluginError`. Every adapter package now carries its plugin manifest under
  `qajitsu.plugin`. The CLI adds `qj plugin list|add|remove`, which installs the version a release pins from the npm
  registry, checked against its published checksum and without install scripts. `qj doctor` names missing plugins and
  `--fix` installs them, `qj setup` installs the plugins a project needs, runs record the plugin versions they used,
  and `qj knowledge` loads its stores and sources through the plugin loader.
- 58cdf54: `androidSdkRoot` and `channelExecutables` move to `@qajitsu/toolchain`, so `qj doctor` and the tool versions can find the
  Android SDK and branded browsers without the runner plugins (REQ-GEN-11/AC1). The runners still re-export them.
  `qj setup --smoke` loads the mobile runner plugin only when it boots an emulator.
- Updated dependencies [322dcb3]
- Updated dependencies [18f9746]
- Updated dependencies [6da421c]
- Updated dependencies [fbf85d7]
- Updated dependencies [c3aea49]
- Updated dependencies [aabdb96]
- Updated dependencies [44e4d71]
- Updated dependencies [016d940]
- Updated dependencies [7384885]
- Updated dependencies [f65a8a4]
- Updated dependencies [9a6d3dc]
- Updated dependencies [f3cf459]
- Updated dependencies [7a85b02]
- Updated dependencies [71f8b88]
- Updated dependencies [f431a44]
- Updated dependencies [e6bc0fd]
- Updated dependencies [b85692f]
- Updated dependencies [8125f74]
- Updated dependencies [a3ab148]
- Updated dependencies [cb3a977]
- Updated dependencies [068ee8d]
- Updated dependencies [4585559]
- Updated dependencies [e387a21]
- Updated dependencies [20ae077]
- Updated dependencies [730f710]
- Updated dependencies [5661a8c]
- Updated dependencies [ac46226]
- Updated dependencies [47fac1e]
- Updated dependencies [7de9efc]
- Updated dependencies [c268171]
- Updated dependencies [693612b]
- Updated dependencies [b17d302]
- Updated dependencies [1b0fc13]
- Updated dependencies [f26a0ad]
- Updated dependencies [1595612]
- Updated dependencies [1049e36]
- Updated dependencies [0a4b201]
- Updated dependencies [59cba3d]
- Updated dependencies [856f330]
- Updated dependencies [44af6d7]
- Updated dependencies [6abb72b]
- Updated dependencies [9e47208]
- Updated dependencies [2abbf5d]
- Updated dependencies [2acbc70]
- Updated dependencies [0efd727]
- Updated dependencies [d5a352c]
- Updated dependencies [1d4802f]
- Updated dependencies [de3be18]
- Updated dependencies [e27cccf]
- Updated dependencies [2d298c8]
- Updated dependencies [dcca1a0]
- Updated dependencies [3c66a3b]
- Updated dependencies [112d074]
- Updated dependencies [b13168a]
- Updated dependencies [69a6c09]
- Updated dependencies [3a9ffcc]
- Updated dependencies [52ebfb2]
- Updated dependencies [8a03150]
- Updated dependencies [adb1475]
- Updated dependencies [24d21c4]
- Updated dependencies [be9804d]
- Updated dependencies [3ec9d51]
- Updated dependencies [9876a31]
- Updated dependencies [b41852e]
- Updated dependencies [1384f6e]
- Updated dependencies [016c6f1]
- Updated dependencies [a22d313]
- Updated dependencies [df9aa5c]
- Updated dependencies [ea69cf8]
- Updated dependencies [32c1b62]
- Updated dependencies [254a8c8]
- Updated dependencies [6fb3db3]
- Updated dependencies [ab42592]
- Updated dependencies [6f00289]
- Updated dependencies [353a30c]
- Updated dependencies [7bdae8c]
- Updated dependencies [28ab015]
- Updated dependencies [5c6c8f2]
- Updated dependencies [cbd6fbb]
- Updated dependencies [5c6c8f2]
- Updated dependencies [5c6c8f2]
- Updated dependencies [b447614]
- Updated dependencies [76edd93]
- Updated dependencies [ef6861b]
- Updated dependencies [15a7965]
- Updated dependencies [ee9111a]
- Updated dependencies [b5b577c]
- Updated dependencies [0ecb802]
- Updated dependencies [fc55fef]
- Updated dependencies [58cdf54]
- Updated dependencies [b520f06]
- Updated dependencies [08e6842]
- Updated dependencies [5cd2348]
- Updated dependencies [24308e8]
- Updated dependencies [c2d6ffe]
- Updated dependencies [1fc2482]
- Updated dependencies [88da4fa]
  - @qajitsu/core@0.1.0
  - @qajitsu/steps@0.1.0
  - @qajitsu/adapter-runner-api@0.1.0
  - @qajitsu/toolchain@0.1.0
