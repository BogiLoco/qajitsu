# ADR-0020: The console starts work as detached `qj` processes and follows them through files

- Status: proposed
- Date: 2026-12-06
- Related: REQ-WEB-12, REQ-WEB-05, REQ-WEB-14, REQ-WEB-01, REQ-OBS-09, REQ-EXEC-11, REQ-EXEC-15, REQ-EXEC-16,
  REQ-WS-04, REQ-PUB-07, REQ-CFG-06, INV-1, INV-2, INV-3, INV-8, INV-9, INV-10, ADR-0004, ADR-0019

## Context

REQ-WEB-12 has the console start fetch, plan, run, resume and cancel, keep them running after the browser closes, run
projects in parallel and turn every CLI question into a form. REQ-WEB-05/AC6–AC8 adds a live screen, pause, next step
and a slower pace, and folds `qj watch` into the console. REQ-WEB-14 starts exploratory sessions the same way.

This is how things work today (read from the code):

- The console's buttons (approve, revise, edit) call the command functions in the console process (`consoleActions`)
  and return what they printed. They are short and nobody follows them live.
- `qj run` takes `<run>/run.lock` (pid inside, `acquireRunLock`); explore, checks, env and `qj runs` take the same lock.
  SIGINT and SIGTERM stop devices and the environment, delete `.env` files and exit with 130. No result is written, so
  the run stays "interrupted during run" (`qj status`), can be resumed, and `qj watch` shows it as `stopped`. No cancel
  records statuses today.
- Questions go through `io.ask`. Without it a command refuses with a typed error (publish needs `--auto-publish`, a
  changed approval context gives `RUN_CONTEXT_CHANGED`, `--step` gives `STEP_NEEDS_TERMINAL`). Manual steps already use
  files: `<run>/manual/<TC>.<S>.pending.json`, which `qj answer` answers.
- The trusted parent copies every masked step screenshot (`screenshot(false, secretFields)`) to `<run>/live/<case>.png`
  (`liveScreenshots`). It is never evidence, and the guard denies agent writes to `live/` and `manual/`. `qj watch`
  serves `computeWatchProgress` (a projection of the journal plus the computed verdict once the run has ended) and
  that PNG, from its own server with an inline script.
- Playwright's `slowMo` is set when the browser launches. `--step` is a `StepPause` hook that asks before every step.
  Web explore stops only when its time box runs out. Only the CLI explore session stops on SIGINT/SIGTERM and still
  writes its report.

## Decision

1. **A job is a detached `qj` process.** For fetch, plan, run, resume, explore, publish and bug, the console spawns
   `process.execPath` with the installed CLI entry (`dist/bin.js` of `@qajitsu/cli`) and an argument array: the
   command, `--project <slug>`, the ticket and the options from a validated form. It never uses a shell (`spawn`,
   `shell: false`). The child gets `detached: true` (its own process group, so Ctrl+C in the console's terminal does not
   reach it), the project's folder as cwd, the console's environment, stdin closed and stdout/stderr appended to the
   job's log file. The child is the same CLI with the same checks, locks, checkpoints and exit codes. Short actions that
   finish in a moment stay in the console process as ADR-0019 decided: approve, revise, edit, and answer (`runAnswer`
   writes the answer file the running job waits for).
2. **Job records live in the project home.** Each job gets `<qjHome>/projects/<slug>/jobs/<job-id>/`, files 0600:
   - `job.json`: written once by the console. It holds the command, the arguments, ticket, run id, `startedBy`
     (`console`, the OS user), the time and the child pid. Never environment variables or secret values. A `secret://`
     reference may appear; a value may not.
   - `output.log`: the child's output. Every console page and stream shows it through the masking layer.
   - `state.json`: written by the child in job mode, which the hidden environment variable `QAJITSU_JOB_DIR` turns on.
     It holds a heartbeat, `waiting` while a question is open, and at the end the exit code and the time.
   - `ask/`: the child's questions and the console's replies.

   The child's run journal also gets `job.start` with `{ via: "console", job }`, so the run records who started it. A
   console that starts again reads the folder: a job whose pid is alive with a fresh heartbeat is attached again; a job
   with no exit record and a dead pid or a stale heartbeat shows as **interrupted**, with resume offered. Jobs are
   cleaned up with the project's retention (`qj clean --project`, `qj gc`).

3. **Questions become forms through `io.ask`, not new flags.** In job mode the CLI gets an `io.ask` that writes
   `ask/<n>.json` (the masked prompt, the allowed answers, the masked output since the last question) and waits for
   `ask/<n>.reply.json`. The console shows it as a form in the job tray and on the job's page. To the command this is a
   terminal, so the publish preview and its confirm, the approval-context reconfirm, `--step` and bugs after similar
   open bugs all ask exactly as they do in a terminal and record the answer where they already do. A question nobody
   answers waits like a terminal would. Manual steps keep their own channel and timeout (`qj answer`, REQ-EXEC-11).
4. **Cancel is cooperative first, then the interrupt.** Cancel writes `<run>/control/cancel.json` (who, when). It goes
   in the run folder, not the job folder, so the run process honours it however it was started. A run polls `control/`
   and on cancel aborts a run-wide `AbortSignal`: no new attempt starts, an attempt in progress is aborted and recorded
   BLOCKED ("cancelled by <user>"), and cases not started are NOT_RUN ("cancelled"). Cases that finished keep the status
   the runner and verifier computed. Gates and the report then run as usual, the run records `cancelled`, publishing is
   refused, and the exit code is never 0. Explore stops through its time-box controller and writes its report. If the
   process has not ended 60 seconds after a cancel, the console sends SIGTERM to the job's process group, which is
   today's interrupt (cleanup, no results, shown as `stopped`). SIGKILL follows after a further grace period. No path
   ends in PASSED for a case that did not finish.
5. **Concurrency comes from the locks and one console rule.** Jobs of different projects run in parallel. Before
   spawning, the console refuses a job when:
   - a live job of the same project already does the same command for the same ticket and run (two fetches of one
     ticket count), or
   - `run.lock` or `env.lock` names a live process.

   The refusal names the job or pid that holds the run. The CLI's own `RUN_LOCKED` stays the final word for the race
   in between. Such a refused child fails at once, and the job shows the error, never a success.

6. **Live updates use Server-Sent Events from the console's origin and one first-party script.** The console serves
   `/<random-path>/assets/live.js`, a fixed file shipped with the CLI. The page policy becomes `script-src 'self'` and
   `connect-src 'self'`, still with no inline script, no other origin, no framing and no eval. The script opens an
   `EventSource` on the console's own URL with the session cookie. The stream carries, masked:
   - the job state (`running`, `waiting for you`, `ended (exit N)`, `cancelled`, `interrupted`),
   - the new lines of `output.log`,
   - `computeWatchProgress` for the job's run: preliminary outcomes labelled as preliminary, statuses only after the run
     has computed them (REQ-OBS-09).

   The stream never carries journal lines; that view is REQ-WEB-16. Without JavaScript the same pages refresh with
   `<meta http-equiv="refresh">` every few seconds, and every control is a POST form, so nothing needs the script.

7. **The live screen is a transient file of the trusted parent, never evidence.** For web cases the trusted parent
   (ADR-0004) starts a CDP screencast of the page it already drives. For mobile it uses the device's screen stream where
   Appium offers one, and otherwise the step screenshots. It writes only the newest frame to `<run>/live/<case>.frame.png`
   (atomic rename, roughly 2–5 frames per second), next to the existing `live/<case>.png`.
   - Masking: a frame is masked before it is written, with black boxes over the `secretFields` the screenshots already
     hide (REQ-EXEC-67/AC4). A frame that cannot be masked (for example, the field boxes cannot be read) is dropped. The
     view then shows the latest step screenshot labelled "latest screenshot", never an unmasked picture.
   - Where frames go: `live/` is outside `results/` and `evidence/`, is not in the manifest, cannot be written by agents
     (guard policy), and is deleted when the run ends.
   - How the console serves them: as a `multipart/x-mixed-replace` stream (works without script) or as images the
     script refreshes. Frames that a step must keep are recorded as screenshots through `@qajitsu/steps`, as today.
   - Amended 2026-12-10 (the owner's choice): the frames are masked screenshots of the main page, taken by the trusted
     runtime of `@qajitsu/steps` about twice a second with the same mask list as the step screenshots (Playwright's
     `mask`, with animations frozen), instead of a CDP screencast that would need its frames painted over
     by a new image dependency. No frame is taken while an account secret or a code is typed: the frame in flight is
     awaited, the field joins the mask list before the value is typed, and a frame that completes while typing is
     dropped. A driver that cannot black out a field (the device screenshot of a mobile case, which ignores masks)
     gets no frame at all once a secret was typed: the view keeps the latest screenshot. A frame that fails is
     dropped. Frames are written to `live/<case>.frame.png` through an exclusive temporary file and deleted when the
     run's cases end, also when they end with an error.
8. **Step controls are a control file read at step boundaries.** Pause, next step and pace write
   `<run>/control/step.json` (`{ paused, next: <counter>, paceMs }`). The `StepPause` hook of a run or explore reads it
   before every step:
   - `paused` waits,
   - a higher `next` lets exactly one step through,
   - `paceMs` waits before the step.

   This is the same hook `--step` uses, and `--slow-mo` stays the launch-time delay per browser action. A run of one
   case and explore offer all three. A run of several cases offers pause and cancel only: pause there holds before the
   next attempt starts, never in the middle of a case, so attempt timeouts never turn a pause into BLOCKED. The guard
   adds `control/` to the paths agents may not write.

9. **`qj watch` opens the console.** `qj watch <TICKET> [--run]` starts or reuses a running console and prints or opens
   the sign-in address of the run's live view. Its own server, page and inline script are removed.
   `computeWatchProgress` moves under the console and stays the only source of the live view. A run started in a
   terminal is watched the same way. Cancel and pause appear for it too, because they act through `control/`.
10. **Nothing in the console computes or upgrades a status.** Job states describe a process, not a test. A job that
    ended with exit 0 shows "ended", and the results come from `run.json` and the verdict the run computed, exactly as
    ADR-0019 decided. No control file, reply or console action can set, raise or override a status, unfreeze the
    approved plan, or reach an environment the allowlist refuses: those checks run in the child as in the CLI.

## Alternatives considered

- **Run the command functions in the console process** (as the short actions do). This shares memory and needs no
  record files. Rejected because:
  - closing or restarting the console kills every job, and REQ-WEB-12/AC2 then holds only while the console lives;
  - a Playwright or Appium crash, a leak or a `process.exit` in a command takes the console and every other project's
    jobs with it;
  - commands read `process` signals and the cwd, and run in parallel they need one shared masker and one shared
    `io.ask`;
  - "identical to the CLI" would hold only for the parts that were refactored.
- **A long-lived worker daemon that the console sends jobs to over IPC.** This gives the same isolation as a child per
  job, plus a second service to start, version and secure. A child per job is simpler, and the operating system already
  cleans up after it.
- **Questions as new non-interactive flags** (`--confirm-context`, one per prompt). Every new prompt would need a flag,
  and a missing flag would silently fall back to "refuse", which the console could only show as an error. `io.ask` over
  files keeps one way to ask.
- **Live frames over a local socket or a stdout pipe.** A pipe dies with the console, and a socket needs a port or path
  plus authentication between processes. The latest-frame file reuses the `live/` precedent and survives a console
  restart.
- **Polling JSON with an inline script** (today's `qj watch`). This needs `'unsafe-inline'`, which ADR-0019 forbids for
  console pages.

## Decisions settled for stage A1 (2026-12-06)

The plan of stage A1 (`docs/architecture/console-a1-plan.md`) settles what this ADR left open:

1. **Masking job output:** one masker per job process, at the source. Commands take `ports.masker`; in job mode `bin.ts`
   creates it, so values registered at runtime (session tokens, codes) are masked before they reach `output.log`. The
   console masks again on display with the built-in patterns and never resolves a secret. In job mode the CLI also
   masks everything it writes to its own stdout and stderr, prints errors without stacks, and drops `QAJITSU_JOB_DIR`
   from its environment so no nested `qj` joins the job. At its end the job masks `output.log` with the secrets it
   knows (lines a tool still writes after that are lost, never left raw), and the console scans it once more for
   credential-shaped values after the process has ended; a log that is a link, not private or too large is reported
   unscanned. Starts are checked and made one at a time (a lock), and a job whose record would not read back is never
   started.
2. **Live screen:** Chromium CDP screencast, PNG frames with black boxes drawn with `pngjs` (already a dependency). The
   box of every secret field is read before and after each frame; a frame whose boxes cannot be read or moved is
   dropped. Firefox and WebKit show the labelled latest screenshot; mobile uses the masked screenshot about once a
   second. Frames are written only in job mode or with a live option (`--cases`, `--step`, `--headed`), never when `CI`
   is set, so opening a page never changes what a run does (REQ-WEB-05/AC5).
3. **Liveness:** the child writes `state.json` with its own `pid` every 5 s. A job is alive when `job.json`'s pid equals
   `state.pid`, the pid is alive and the heartbeat is under 30 s old; no `end` and a dead pid is interrupted; a live pid
   with a stale heartbeat is "not responding" and is stopped only after the person confirms. Cancel escalates to
   SIGTERM after 60 s and SIGKILL 15 s later, only to a job alive by this rule.
4. **Machine limit:** at most 2 live jobs that drive a browser or device (run, resume, explore) and 6 jobs in total,
   counted over every project; `qj console --max-jobs` changes the total. Over the limit the console refuses and names
   the running jobs; it never queues.
5. **Sign-in for `qj watch` and the self-test:** the console writes `<qjHome>/console.json` (port, path, pid; 0600, no
   token); `qj console --signin-url` creates a one-time token file valid for 60 s that the console accepts once.
6. **Terminal-only prompts:** `CommandIO.mode` is `terminal` or `job`. In job mode manual steps keep their `manual/`
   channel, `qj plan` skips its interactive loop (the console's review page is that loop), and every other question is a
   form.
7. **Form values** become `--opt=value` arguments checked with the CLI's own schemas; URLs are checked against the
   allowlist first.
8. **`live.js`** ships as a string constant in the CLI package, so a clean install from the registry serves it.
9. **Cancel before execution** makes the chosen cases NOT_RUN ("cancelled by <user>"); fetch, plan, publish and bug jobs
   carry no statuses and are stopped with SIGTERM at once.
10. **A cancel never yields PASSED, but it is not always BLOCKED:** an attempt aborted during a retry of a case that
    already failed an assertion is FAILED (REQ-VER-02/AC4). A new verifier gate fails every cancelled run, which also
    forces the non-zero exit code and refuses publishing, whatever `run.json` says.

## Consequences

- Good: jobs survive the browser and the console, and one crash stays inside one job. The console adds no second
  execution path, and everything a job did is in its run folder and its job folder. `qj watch` and the console show one
  live view.
- Good: cancel finally has a recorded outcome (BLOCKED or NOT_RUN with the reason) instead of only an interrupted run.
- Cost: a job mode in the CLI (`QAJITSU_JOB_DIR`: state, heartbeat, file-based `io.ask`), a `control/` folder the run
  and explore poll, a cooperative cancel in the run stage, and a stop path for web explore besides its time box.
  Screencast masking is new pixel code in the trusted parent.
- Cost: job output is masked when shown. A command that prints a registered secret unmasked is still a bug in that
  command; the secret scan of job logs belongs in the same change.
- Cost: the console policy gains `script-src 'self'`, one shipped file to review.
- Harder later: a hosted or team console (REQ-WEB-17) cannot spawn on a developer's machine. It needs the same job
  record format behind a worker, so `JobRecord` and the control files are schemas in `@qajitsu/core`, not console
  internals.

### Schemas crossing the console and child boundary (`@qajitsu/core`, sketch)

```ts
export const JobCommandSchema = z.enum(["fetch", "plan", "run", "resume", "explore", "publish", "bug"]);
export const JobRecordSchema = z.strictObject({
  schema: z.literal(1),
  id: z.string().regex(/^\d{8}-\d{6}-[a-z0-9]{4}$/),
  project: ProjectSlugSchema,
  command: JobCommandSchema,
  args: z.array(z.string().max(2000)).max(64), // argv after the command; never env, never secret values
  ticket: TicketKeySchema.optional(),
  runId: RunIdSchema.optional(),
  startedBy: z.strictObject({ via: z.literal("console"), user: z.string() }),
  startedAt: z.string().datetime(),
  pid: z.number().int().positive(),
});
export const JobStateSchema = z.strictObject({
  heartbeatAt: z.string().datetime(),
  waiting: z.number().int().nonnegative().optional(), // open question number in ask/
  end: z.strictObject({ code: z.number().int(), at: z.string().datetime() }).optional(),
});
export const JobQuestionSchema = z.strictObject({
  n: z.number().int().nonnegative(),
  prompt: z.string().max(4000), // masked
  answers: z.array(z.string()).min(1), // e.g. ["y", "n"], ["", "c", "q"]
  context: z.string().max(200_000), // masked output since the previous question
});
export const JobReplySchema = z.strictObject({
  n: z.number().int(),
  answer: z.string().max(200),
  by: z.string(),
});
export const RunCancelSchema = z.strictObject({ by: z.string(), at: z.string().datetime() });
export const StepControlSchema = z.strictObject({
  paused: z.boolean(),
  next: z.number().int().nonnegative(),
  paceMs: z.number().int().min(0).max(10_000),
});
```

Proposed requirement changes:

- REQ-WEB-12/AC4: "when the console stops or restarts, jobs still running are shown again; a job whose process ended
  without finishing is shown as interrupted with resume offered". Detached jobs survive a console restart.
- REQ-WEB-05/AC7: pace changes step by step, while `--slow-mo` sets the launch delay per browser action.
- REQ-WEB-05/AC8: `qj watch` replaces its own server with the console.
