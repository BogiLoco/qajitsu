# Mobile testing (stage 8)

Mobile cases (`type: mobile` in the plan) run on a real device or emulator through Appium. As for web
cases (ADR-0004), the spec runs in the sandbox and only sends `ui.*` operations; the trusted parent drives
the app with WebdriverIO, reads the screen itself and compares it with the approved plan.

## What runs where

| Platform | Where                                                       | Driver                        |
| -------- | ----------------------------------------------------------- | ----------------------------- |
| Android  | an emulator QAJitsu starts and stops, or a connected device | Appium + UiAutomator2         |
| iOS      | a device farm (BrowserStack, Sauce Labs)                    | Appium + XCUITest on the farm |

iOS on the local machine needs a Mac with Xcode; without a farm configured, iOS cases are BLOCKED with that
reason (REQ-ENV-06/AC3). Mobile cases run one after another on one device (REQ-EXEC-06/AC3), after the API
and web cases.

## Setup (macOS, Android)

```sh
qj setup --check     # what the project's mobile section needs and what is already there
qj setup --smoke     # Java 17, the SDK packages, the emulator, system image and AVD, Appium and UiAutomator2;
                     # --smoke boots the emulator once
```

`qj setup` installs into `~/.qajitsu/toolchain/` and passes the tools to the emulator, Appium and the app build;
`mobile.android.sdk_root`, `mobile.appium.bin` and `mobile.appium.home` still win when set. The system image must
match the processor (`arm64-v8a` on Apple silicon, `x86_64` on Intel and most Linux machines). By hand instead:

```sh
brew install openjdk@17 --cask android-commandlinetools
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
sdkmanager --sdk_root=$HOME/Library/Android/sdk "cmdline-tools;latest" "platform-tools" "emulator" \
  "platforms;android-34" "build-tools;34.0.0" "system-images;android-34;google_apis;arm64-v8a"
pnpm install                                   # Appium is a dev dependency of the repository
APPIUM_HOME=$PWD/.appium node_modules/.bin/appium driver install uiautomator2@8.7.0
```

## Configuration

```yaml
test_types: [api, web, mobile]
mobile:
  recording: retain-on-failure # screen recording per case: always | retain-on-failure | off
  devices: 1 # devices in parallel; cases are split among them, one case at a time per device
  appium: { bin: ../node_modules/.bin/appium, home: ../.appium } # or url: http://127.0.0.1:4723
  android:
    app: { source: ci, repo: app, artifact: app-debug, file: "*.apk" } # GitHub Actions / GitLab CI of the SHA
    # app: { source: path, repo: app, path: build/app.apk }
    # app: { source: build, repo: app, command: [./gradlew, assembleDebug], output: app/build/outputs/apk/debug/app-debug.apk }
    # Without the app's repository (REQ-EXEC-23):
    # app: { source: file, path: builds/shop-1.4.2.apk } # relative to the project folder, or absolute
    # app: { source: url, url: https://builds.example.com/shop-1.4.2.apk, sha256: <64 hex> } # host in environments.allowlist
    # app: { source: installed } # already on the device; started by app_id, nothing installed
    app_id: com.example.shop
    activity: .MainActivity
    deep_link_scheme: shop # ui.goto("/cart") opens shop://cart
    intent_args: "--es api_url {{base_url}}" # {{base_url}}: the environment as the emulator sees it
    emulator: { avd: qajitsu, system_image: "system-images;android-34;google_apis;arm64-v8a", headless: true }
  ios:
    bundle_id: com.example.shop
    farm:
      {
        provider: browserstack,
        username: secret://env/BS_USER,
        access_key: secret://env/BS_KEY,
        device: iPhone 15,
        os_version: "17",
      }
```

With `devices: N` (up to 8) QAJitsu starts N emulators of the AVD (read-only, so one AVD can run several times),
gives each its own UiAutomator2 port on one Appium server and splits the mobile cases among them; each device runs
its cases one after another (REQ-EXEC-10/AC2). A device farm opens N sessions. Without `emulator`, `devices` must
be 1. Every emulator needs memory: two or three are realistic on a laptop.

### Several different devices (REQ-EXEC-20)

```yaml
mobile:
  distribute: matrix # every case on every device; split (default) divides the cases among them
  android:
    app: { source: ci, repo: app, artifact: app-debug, file: "*.apk" }
    app_id: com.example.shop
    emulators:
      - {
          name: pixel-8,
          avd: qj-pixel-8,
          system_image: "system-images;android-34;google_apis;arm64-v8a",
          device: pixel_8,
        }
      - {
          name: small,
          avd: qj-small,
          system_image: "system-images;android-30;google_apis;arm64-v8a",
          device: small_phone,
        }
      - {
          name: tablet,
          avd: qj-tablet,
          system_image: "system-images;android-33;google_apis;arm64-v8a",
          device: pixel_tablet,
        }
  # iOS on a farm: ios.farm.devices: [{ name: iphone-15, device: iPhone 15, os_version: "17" }, ...]
```

Each profile is its own emulator (`device` is the avdmanager hardware profile) with its own Appium session; all of
them run at the same time, one case at a time each. With `distribute: split` the cases are divided among them; with
`matrix` every mobile case runs on every device: the first device writes the run's results, the others
`results/devices/<name>/` with evidence under `devices/<name>/`, and a case is PASSED only when it passed on every
device (the report shows `Devices: pixel-8 PASSED, small FAILED, tablet PASSED`). A device that does not start is
reported with the reason: in matrix mode its results are BLOCKED, in split mode its cases go to the others.
`qj setup` installs every system image and creates every AVD with its hardware profile; its memory check counts all
emulators (about 2 GiB each plus 2 GiB). `mobile.devices` does not apply with a list.

The app file is always installed on the device, also when the same or a newer version is already there, so a run
tests the file its report names (REQ-ENV-06/AC4).

App binaries come from CI for exactly the analysed commit (REQ-ENV-06/AC1): the newest successful GitHub
Actions run or GitLab pipeline of that SHA with the named artifact (GitLab: job name). Downloads go to the
run's `env/app/`, which cleanup removes.

When you have only a test build and no access to the app's code (REQ-EXEC-23), set `code: { access: none }` and point
`app` at a local file (`qj doctor` checks that it is there), at a
download (its host must be in `environments.allowlist`, and its SHA-256 must match `sha256` or the mobile cases are
BLOCKED with both values), or at the app already installed on the device (`source: installed`). The run records the
app id, where it came from, its SHA-256 and, when the SDK's `aapt2` (or `adb` for an installed app) can read it, its
version; the report shows them next to "Code". Without code, `qj plan` also records the app's first screen (and the
environment's web pages) for the planner, so plan expectations use the names the app shows. An iOS app uploaded to a
device farm (`farm.app`) needs no repository either.

Only the first screen is recorded. An element of a later screen that the plan expects to be there is a warning to
confirm (shown with the plan and by `qj approve`): check its name, a step
that looks for a name no element has cannot pass. An element the plan
expects to be absent must be one the recorded screen or the code knows, because a misspelled name is always absent.
When no screen was recorded (the emulator did not start, the app file is missing) and no element ids were found in the
code, such an absence blocks too: make the app available and plan again with `--snapshot` (`--build` for an app built
from the code).

To check that something disappears, let an earlier step of the same case expect it to be there (`visible: true`) and a
later one expect it to be gone (`visible: false`): the first step fails for a misspelled name, so the plan is accepted.

## Release check (REQ-VER-26)

Tests run on a debug build. `qj release-check` looks at the package users will get, without models:

```yaml
mobile:
  android:
    release:
      app:
        source: build # with --build, from a clean checkout; or file, or url with sha256
        repo: app
        command: [./gradlew, assembleRelease]
        output: app/build/outputs/apk/release/app-release.apk
        env: { STORE_PASSWORD: "secret://env/STORE_PASSWORD" }
      server: https://api.shop.example.com # must be in the app
      forbidden_addresses: ["10.0.2.2", "10.0.3.2"] # must not be (this is the default)
      permissions: [android.permission.INTERNET, android.permission.CAMERA] # everything the app may ask for
      backup: forbidden # allowed | forbidden | rules (backup rules in the manifest)
      links: ["https://shop.example.com/terms"] # hosts must be in environments.allowlist
      start_s: 10 # still in front, without a crash, after this time
```

A setting you leave out is reported as NOT CHECKED, and the result is then INCOMPLETE, never READY. Options and exit
codes: [cli/commands.md](../cli/commands.md).

## Security notes

- `app: { source: build }` runs the analysed branch's build script on this machine, so it only runs with
  `qj run --build` (the release build only with `qj release-check --build`). It gets an allowlisted environment and a throwaway `HOME` inside the run's `env/`.
- App paths and build outputs must stay inside the worktree (symlinks are resolved).
- Artifacts are capped at 500 MB; `intent_args` may not contain shell metacharacters.
- Appium listens on loopback under a random base path, because the emulator can reach the host's
  loopback through 10.0.2.2. Traffic from the app on the device is **not** filtered by the environment
  allowlist (only the runner's own requests and the browser are); use an emulator network policy or a
  proxy (`-http-proxy`) when the app under test must not reach other hosts.
- Device farms receive the app id you uploaded (`farm.app`), never a local path; vendor-side video and
  logs are off unless `farm.vendor_recording: true` (they are stored by the vendor, outside the secret scan).

## Writing mobile specs

Selectors: `testid:` and `label:` are accessibility ids (Android `contentDescription`, iOS
`accessibilityIdentifier`), `text:` is the visible text. `role:` and `css:` do not exist in native apps.

```ts
await step("S3", async () => {
  await ui.back(); // the Android back button
  await ui.waitFor("testid:cart-count");
  verify(
    "S3",
    "elements.testid:cart-count.text",
    undefined,
    plan.expect("TC-01.S3.elements.testid:cart-count.text"),
  );
});
```

`ui.as(alias)` is not available in native apps: log in through the app's screens with test data aliases.

### Gestures (REQ-EXEC-41)

| Gesture                                                      | What it does                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------- |
| `ui.tap(sel)`, `ui.doubleTap(sel)`, `ui.longPress(sel, 1.5)` | taps, double taps or holds the element (hold 0.3–10 s)        |
| `ui.swipe(sel \| "screen", "left", { distance, speed })`     | swipes over the element or the screen; `distance` 0.1–1 of it |
| `ui.pinch(sel \| "screen", "in" \| "out", scale)`            | two fingers together (zoom out) or apart (zoom in)            |
| `ui.pullToRefresh()`                                         | drags down from the top of the screen                         |
| `ui.scrollUntil(sel)`                                        | swipes up until the element shows, at most the step's limit   |

Gestures are planned relative to their target, so the same step works on every phone and tablet of the device matrix.
They run as W3C touch actions through Appium; a target that is not on the screen fails the step. Each gesture's path is
evidence (`S1-gestures.json`) and is drawn on a copy of the step's screenshot (`S1-gestures.png`). The same gestures
work in web cases on an emulated phone (`web.matrix.devices`, Chromium).

### Permissions and launch extras per case (REQ-EXEC-43)

A mobile case of the plan can say how the device looks before the app starts. The settings are part of the approved
plan, so the run cannot change them:

```yaml
cases:
  - id: TC-03
    type: mobile
    device:
      permissions: { camera: denied, notifications: granted } # camera, microphone, location, notifications, contacts
      launch_extras: { route: "/debug/progress?level=5&stars=1" } # --es extras of the app's launch intent
```

QAJitsu opens the session without starting the app, grants and revokes the named permissions (the others stay as
the fresh install has them) and then starts the app: with `mobile.android.activity` and the extras plus the project's
`intent_args`, or by its id when only permissions are set. Values reach the app unchanged, `?` and `&` included; the
plan refuses values with spaces, quotes or backslashes, and at most 8 extras. `device-setup.json` records what was
set. Android only for now: on iOS, or with extras but no `activity`, the case is BLOCKED with the reason.

### Interruptions and conditions of the phone (REQ-EXEC-71)

A step of a mobile case can say what happens to the phone before its actions. The condition is part of the approved
plan (shown in words for approval), QAJitsu performs it, and the spec cannot skip or change it:

```yaml
steps:
  - { id: S1, action: Finish the training, expect: { description: Result shown } }
  - id: S2
    action: Open the results
    device: { do: reboot }
    expect: { description: The result is still there, elements: { "text:Level 5": { visible: true } } }
```

| Condition       | What QAJitsu does                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------- |
| `offline`       | switches wifi and mobile data off and checks that no network is active                             |
| `online`        | switches them on again and waits for a network                                                     |
| `background`    | leaves the app for `seconds` and comes back                                                        |
| `lock`          | locks the screen for `seconds` and unlocks it                                                      |
| `restart_app`   | ends the app and opens it again                                                                    |
| `reboot`        | restarts the phone, connects again and opens the app with its data; the recording is kept in parts |
| `advance_clock` | moves the clock forward by `seconds` (at most 31 days)                                             |
| `update_app`    | the case starts on `mobile.android.previous_app`; the version under test is installed over it      |
| `new_phone`     | backs the app up as Android would, removes it, installs it and restores the backup                 |

What was observed is evidence of the step (`S2-device.json`), for example that Android made no backup of the app and
why. A condition that cannot be performed, or that did not take effect, makes the case BLOCKED, never PASSED or FAILED.
After the case the network, the clock and the backup settings are put back.

`offline`, `online`, `reboot`, `advance_clock` and `new_phone` change the whole phone, so they need an emulator
QAJitsu starts (`mobile.android.emulator`); on a connected phone, on iOS and on device farms the case is BLOCKED with the
reason. `update_app` needs the released version:

```yaml
mobile:
  android:
    previous_app: { source: file, path: builds/shop-1.4.1.apk } # or url with sha256; signed with the same key as `app`
```

### Recorded motion and other files on the device (REQ-EXEC-69)

Apps driven by the camera (pose, gestures, scanning) cannot be tested on an emulator: nobody moves in front of it.
Give the app a **debug-only replay**: an implementation of its camera source that reads a recording (for a pose app,
body points with timestamps) from a file instead of the camera. QAJitsu copies the recording to the device and starts
the app with it, so the same recording gives the same result on every run:

```yaml
cases:
  - id: TC-04
    type: mobile
    device:
      permissions: { camera: granted }
      files: { "post.json": "pose/syn_post_01.json" } # name on the device: path inside .qa/fixtures/
      launch_extras: { route: "/debug/pose?file=post.json" } # how the app learns which recording to replay
```

The contract with the app:

- QAJitsu copies each file to `files/qajitsu/<name>` in the app's internal data, after installing the app and before
  starting it (in Flutter: `getApplicationSupportDirectory()`, on Android `/data/user/0/<app id>/files/qajitsu/`).
  The copy uses `run-as`, so the app must be a **debuggable build**; a release build refuses it and the case is
  BLOCKED. Files that adb puts on shared storage (`Android/data/<app id>/files`) are not readable by the app on
  Android 11 and later, which is why QAJitsu does not use them.
- A launch extra names the recording (`device.launch_extras`); Flutter reads `--es route` as its start route, other
  frameworks read any extra from the launch intent.
- The replay exists in debug builds only (`kDebugMode`, `BuildConfig.DEBUG`), never in what ships.
- For an exact result, the replay also fixes what the app would otherwise pick at random or by the clock (e.g. the
  order of commands): record those values next to the motion and feed them back.

`device-setup.json` names every copied file with its SHA-256 and size. A missing fixture, a path outside
`.qa/fixtures/` or a refused copy makes the case BLOCKED with the reason: it never runs without its files. At most
8 files of at most 50 MB each. The replay tests what the app does with the motion (scores, stars, rankings, hints),
not the camera or the pose model itself.

## Exploring the app (REQ-EXEC-70)

```sh
qj fetch SHOP-482
qj explore SHOP-482 --mobile --goal "log in, open the cart, try to pay without an address" --time-box 15
```

The explorer agent uses the app like a person with a phone; QAJitsu performs and records every action. It runs on the
first device of the `mobile` section, with the app that section names (an app with `source: build` needs `--build`).
`--headed` shows the emulator.

- **What the agent sees:** the visible text and the controls, each with a selector that finds exactly that control: an
  id or accessibility id, else a line of its text, else its position. Controls without a label are listed as
  `no label`: a screen reader cannot name them either.
- **What it can do:** tap, long press, type, press a key, swipe, go back, and open a path when `deep_link_scheme` is set.
- **Logging in:** the agent names an account of the environment (`accounts`, with `login`) and a field, QAJitsu types the
  value on the app's own login screen. The field is blacked out in screenshots. While a typed password is readable on
  the screen (a "show password" switch), no screenshot is kept and the recording of the session is dropped.
- **Staying in the app:** when the app closes, crashes or opens another one, QAJitsu brings it back and notes that on the
  action. The system's permission dialogs can be answered.
- **Evidence:** a screenshot after each action, the screen recording (`screen.mp4`, up to 30 minutes) and the device log.
- When the device or the app cannot be prepared, no session starts (exit code 2, with the reason).

Observations are proposals for a person, never statuses. `qj explore promote` turns one into a draft **mobile** case.
On a connected phone the agent uses the app with whatever account is logged in: use a test device.

## Evidence (REQ-EVD-03)

- a screenshot after every step (`S1.png`, ...), a full screenshot on failure;
- the screen recording per case (`screen.mp4`), kept on failure by default;
- device logs (`logcat.log` or `syslog.log`), masked;
- the page source of the failing screen (`page-source.xml`);
- the case's permissions and launch extras (`device-setup.json`), when the plan sets them.

## Demo

`examples/demo-shop/android` is a small native app (Java, built without Gradle by `android/build.mjs`) with
BUG-08: the back button from checkout empties the cart when `BUG_ANDROID_BACK_EMPTIES_CART` is on. The
self-test `tests/e2e/mobile-cli.e2e.test.ts` runs `qj run DEMO-6 --build` on an emulator with the bug off
(PASSED) and on (FAILED).
