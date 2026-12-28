import { annotateImage, paintMasks } from "./annotate.js";
import { pausedStep, startDeadline } from "./deadline.js";
import { maskCredentials, plannedFields, type AttemptExecutor as CoreAttemptExecutor } from "@qajitsu/core";
import { fork } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createCaseRuntime,
  createMasker,
  createPlanAccessor,
  type ApiTransport,
  type AttemptRecord,
  type CaseRuntime,
  type EvidenceItem,
  type StreamTransport,
  type UiDriver,
  xmlValue,
} from "@qajitsu/steps";
import { z } from "zod";
import { harOf, type AttemptInput } from "./attempt.js";
import { createStreamTransport } from "./streams.js";
import { createPlaywrightTransport } from "./transport.js";
import { extraSessions } from "./extra-sessions.js";

/** Executes one attempt; the sandbox in production, in-process in unit tests. */
/** The runner seam from `@qajitsu/core` (ADR-0005). */
export type AttemptExecutor = CoreAttemptExecutor;

/**
 * Node flags of the sandbox: permission model with read access to the given folders only, no writes,
 * no network, no child processes or workers; TypeScript type stripping for `.ts` specs.
 *
 * @param readable - Folders the child may read.
 */
export function sandboxFlags(readable: readonly string[]): string[] {
  const flags = process.allowedNodeEnvironmentFlags;
  const permission = flags.has("--permission") ? "--permission" : "--experimental-permission";
  const strip = (process.features as { typescript?: unknown }).typescript
    ? []
    : ["--experimental-strip-types"];
  return [
    permission,
    ...readable.map((r) => `--allow-fs-read=${r}`),
    ...strip,
    "--disable-warning=ExperimentalWarning",
  ];
}

const Options = z.strictObject({
  headers: z.record(z.string(), z.string()).optional(),
  query: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});

const Selector = z.string().max(300);
/** A pixel offset of a drag or scroll. */
const Offset = z.number().int().min(-20_000).max(20_000);
const UiOperationSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("goto"), path: z.string().max(4096) }),
  z.strictObject({ op: z.enum(["click", "check", "uncheck"]), selector: Selector }),
  z.strictObject({
    op: z.enum(["fill", "select", "press"]),
    selector: Selector,
    value: z.string().max(10_000),
  }),
  z.strictObject({ op: z.literal("waitFor"), selector: Selector, state: z.enum(["visible", "hidden"]) }),
  z.strictObject({ op: z.literal("back") }),
  z.strictObject({ op: z.literal("as"), alias: z.string().max(200) }),
  // REQ-EXEC-38..40 (ADR-0013): web actions; inputs are plan keys and bounded numbers, never paths or bytes.
  z.strictObject({
    op: z.enum(["hover", "dblclick", "rightclick", "scrollTo", "scrollUntil", "download"]),
    selector: Selector,
  }),
  z.strictObject({ op: z.literal("dragTo"), selector: Selector, target: Selector }),
  z.strictObject({ op: z.literal("dragBy"), selector: Selector, dx: Offset, dy: Offset }),
  z.strictObject({ op: z.literal("scrollBy"), dx: Offset, dy: Offset }),
  z.strictObject({ op: z.literal("keys"), value: z.string().regex(/^[A-Za-z0-9+_ ,.;'`=/\\[\]-]{1,40}$/) }),
  z.strictObject({
    op: z.literal("upload"),
    selector: Selector,
    files: z
      .array(z.string().regex(/^[a-z][a-z0-9_-]{0,40}$/))
      .min(1)
      .max(20),
  }),
  z.strictObject({ op: z.literal("switchPage"), to: z.enum(["new", "opener"]) }),
  z.strictObject({ op: z.literal("closePage") }),
  z.strictObject({ op: z.literal("advanceTime"), seconds: z.number().int().min(1).max(604_800) }),
  z.strictObject({ op: z.literal("setOffline"), offline: z.boolean() }),
  z.strictObject({ op: z.literal("fillCode"), selector: Selector }),
  z.strictObject({ op: z.literal("session"), name: z.string().regex(/^[a-z][a-z0-9_-]{0,40}$/) }),
  // REQ-EXEC-41, REQ-EXEC-63/AC2: gestures, their numbers checked again by the runtime.
  z.strictObject({
    op: z.literal("gesture"),
    gesture: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("tap"), selector: Selector }),
      z.strictObject({ kind: z.literal("doubleTap"), selector: Selector }),
      z.strictObject({ kind: z.literal("longPress"), selector: Selector, seconds: z.number() }),
      z.strictObject({
        kind: z.literal("swipe"),
        selector: Selector.optional(),
        direction: z.enum(["up", "down", "left", "right"]),
        distance: z.number(),
        speed: z.enum(["slow", "normal", "fast"]),
      }),
      z.strictObject({
        kind: z.literal("pinch"),
        selector: Selector.optional(),
        direction: z.enum(["in", "out"]),
        scale: z.number(),
      }),
      z.strictObject({ kind: z.literal("pullToRefresh") }),
    ]),
  }),
  z.strictObject({
    op: z.literal("fillSecret"),
    selector: Selector,
    alias: z.string().regex(/^[a-z][a-z0-9_-]*:[a-z0-9_.-]+$/),
    field: z.enum(["password", "username", "totp"]),
  }),
]);

/** A browser for one attempt, created by the web runner (ADR-0004). */
export interface BrowserSession {
  /** Starts the browser on first use. */
  readonly driver: () => Promise<UiDriver>;
  /** The browser the attempt ran in with its exact version, once started (REQ-EXEC-66/AC3). */
  readonly browser?: () => { readonly name: string; readonly version: string } | undefined;
  /** Closes the browser and returns case evidence: video, trace, HAR, console log (REQ-EVD-02). */
  readonly close: (failed: boolean) => Promise<EvidenceItem[]>;
}

/** Creates the browser session of an attempt; absent for API-only runs. */
export type BrowserFactory = (input: AttemptInput) => BrowserSession;

/** Operations a child may ask for; anything else ends the attempt as an error. */
const OpSchema = z.discriminatedUnion("op", [
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("beginStep"),
    stepId: z.string(),
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("endStep"),
    stepId: z.string(),
    error: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("verify"),
    stepId: z.string(),
    field: z.string(),
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("ui"),
    operation: UiOperationSchema,
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("inboxAddress"),
    kind: z.enum(["email", "url"]),
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("inboxWait"),
    stepId: z.string().max(10),
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("pollRound"),
    stepId: z.string().max(10),
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("call"),
    alias: z.string().optional(),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    path: z.string().max(4096),
    body: z.unknown().optional(),
    options: Options,
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("streamOpen"),
    alias: z.string().optional(),
    kind: z.enum(["websocket", "sse"]),
    path: z.string().max(4096),
    protocols: z.array(z.string().max(100)).max(10).optional(),
    graphql: z
      .strictObject({
        query: z.string().max(100_000),
        variables: z.record(z.string(), z.unknown()).optional(),
      })
      .optional(),
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("streamOp"),
    handle: z.number().int().min(0),
    name: z.enum(["send", "messages", "close"]),
    data: z.string().max(1_000_000).optional(),
  }),
  z.strictObject({
    type: z.literal("op"),
    id: z.number().int(),
    op: z.literal("xpath"),
    text: z.string(),
    xpath: z.string().max(4096),
  }),
]);
const DoneSchema = z.strictObject({ type: z.literal("done"), error: z.string().max(10_000).optional() });

/**
 * Expectations of one case, keyed `<case>.<step>.<field>`, for `plan.expect` in the child: the description and every
 * field the step plans (the same list the static checks require), read like the runtime reads them. The values are
 * documentation for the spec; the parent evaluates every `verify()` against the plan itself (ADR-0004).
 */
const expectationsOf = (input: AttemptInput): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  const accessor = createPlanAccessor(input.plan, input.caseId);
  const c = input.plan.cases.find((x) => x.id === input.caseId);
  for (const s of c?.steps ?? []) {
    const p = `${input.caseId}.${s.id}`;
    for (const field of ["description", ...plannedFields(s.expect)])
      try {
        out[`${p}.${field}`] = accessor.expect(`${p}.${field}`);
      } catch {
        // A field the accessor cannot read stays out; the spec's plan.expect() then errors, never passes.
      }
  }
  return out;
};

const both = (paths: readonly string[]): string[] => [
  ...new Set(
    paths.flatMap((p) => {
      try {
        return [p, realpathSync(p)];
      } catch {
        return [p];
      }
    }),
  ),
];

/**
 * Creates the sandboxed executor (REQ-EXEC-04, invariants 1, 2, 4, 8, 10). The spec runs in a child
 * process that can only read its own folder; every HTTP call, step and assertion is performed and
 * recorded here, in the parent, from the parent's own responses and the approved plan.
 *
 * @param options - Built `child.js`, an HTTP transport (default: Playwright per attempt) and the clock.
 */
export function createSandboxExecutor(
  options: {
    readonly childScript?: string;
    readonly transport?: ApiTransport;
    readonly now?: () => number;
    /** Browser per attempt for web and mixed cases (REQ-EXEC-05, REQ-EXEC-07). */
    readonly browser?: BrowserFactory;
    /** HTTP authentication of the environment for API calls (REQ-EXEC-61/AC5). */
    readonly httpCredentials?: { readonly username: string; readonly password: string } | undefined;
    /** Headers the application offers for tests, sent to its origin only (REQ-EXEC-55/AC4). */
    readonly testHeaders?: Readonly<Record<string, string>> | undefined;
    /** Opens WebSockets and event streams (REQ-EXEC-47); Node's own clients by default. */
    readonly streams?: StreamTransport;
  } = {},
): AttemptExecutor {
  const childScript = options.childScript ?? fileURLToPath(new URL("./child.js", import.meta.url));
  const now = options.now ?? Date.now;
  return async (input) => {
    let dispose: (() => Promise<void>) | undefined;
    let transport = options.transport;
    if (!transport) {
      const pw = await createPlaywrightTransport({
        timeoutMs: input.timeoutMs,
        ...(options.httpCredentials ? { httpCredentials: options.httpCredentials } : {}),
        ...(options.testHeaders && Object.keys(options.testHeaders).length > 0
          ? { testHeaders: { origin: new URL(input.baseUrl).origin, headers: options.testHeaders } }
          : {}),
      });
      transport = pw.transport;
      dispose = pw.dispose;
    }
    const session = options.browser?.(input);
    const extra = extraSessions(options.browser, input);
    const runtime: CaseRuntime = createCaseRuntime({
      plan: input.plan,
      ...(input.visual ? { visual: input.visual } : {}),
      ...(input.locale ? { locale: input.locale.name } : {}),
      ...(input.messages ? { messages: input.messages } : {}),
      ...(input.manual ? { manual: input.manual } : {}),
      ...(input.fixture ? { fixture: input.fixture } : {}),
      ...(input.extractText ? { extractText: input.extractText } : {}),
      ...(input.testStateHook ? { testStateHook: input.testStateHook } : {}),
      ...(input.testData ? { testData: input.testData } : {}),
      ...(input.traffic ? { traffic: input.traffic } : {}),
      ...(input.network ? { network: input.network } : {}),
      ...(input.credential ? { credential: input.credential } : {}),
      // REQ-EXEC-47: WebSockets and event streams are opened here, never in the sandbox.
      streams: options.streams ?? createStreamTransport(),
      caseId: input.caseId,
      attempt: input.attempt,
      baseUrl: input.baseUrl,
      transport,
      masker: createMasker({ secrets: input.secrets }),
      allowedOrigins: input.allowedOrigins,
      accounts: input.accounts,
      now,
      ...(session ? { ui: session.driver } : {}),
      ...(extra.open ? { session: extra.open } : {}),
      // REQ-EVD-08: the trusted runner draws the boxes on copies of failure screenshots.
      annotate: annotateImage,
      // REQ-EXEC-67/AC4: a device screenshot gets its secret fields painted over by the trusted runner.
      paintMasks,
      ...(input.progress
        ? {
            onScreenshot: (stepId: string, png: Uint8Array) => {
              input.progress?.screenshot(stepId, png);
            },
            ...(input.progress.frame
              ? {
                  onFrame: (png: Uint8Array) => {
                    input.progress?.frame?.(png);
                  },
                }
              : {}),
            ...(input.progress.call
              ? {
                  onCall: (call: Parameters<NonNullable<NonNullable<typeof input.progress>["call"]>>[0]) => {
                    input.progress?.call?.(call);
                  },
                }
              : {}),
          }
        : {}),
    });
    let specFile = input.specFile;
    try {
      specFile = realpathSync(input.specFile);
    } catch {
      // A missing spec errors inside the child and becomes an error attempt.
    }
    try {
      return await new Promise<AttemptRecord>((resolve) => {
        const child = fork(childScript, [], {
          execArgv: sandboxFlags(
            both([
              dirname(specFile),
              dirname(input.specFile),
              dirname(childScript),
              dirname(dirname(childScript)),
            ]),
          ),
          env: { PATH: process.env["PATH"] ?? "" },
          stdio: ["ignore", input.progress?.output ? "pipe" : "ignore", "pipe", "ipc"],
          serialization: "advanced",
        });
        let stderr = "";
        // REQ-WEB-05/AC2: what the sandbox prints goes to a person watching, masked whole line by whole line; never to
        // the record.
        const outputMasker = createMasker({ secrets: input.secrets });
        const output = input.progress?.output
          ? liveOutputLines((line) => {
              input.progress?.output?.(maskCredentials(outputMasker.maskText(line)));
            })
          : undefined;
        const out = output?.stream();
        const err = output?.stream();
        child.stdout?.on("data", (d: Buffer) => out?.write(d));
        child.stderr?.on("data", (d: Buffer) => {
          stderr = (stderr + d.toString()).slice(-2000);
          err?.write(d);
        });
        let settled = false;
        let fatal: string | undefined;
        const done = (error?: string): void => {
          if (settled) return;
          settled = true;
          deadline.clear();
          input.signal?.removeEventListener("abort", onCancel);
          child.kill("SIGKILL");
          void runtime.finish(fatal ?? error).then(async (record) => {
            const media = [
              ...(session ? await session.close(record.outcome !== "passed").catch(() => []) : []),
              ...(await extra.close(record.outcome !== "passed")),
            ];
            const ran = session?.browser?.();
            const analysis = runtime.networkAnalysis(harOf(media));
            resolve({
              ...record,
              evidence: [...record.evidence, ...media, ...(analysis ? [analysis] : [])],
              ...(ran ? { browser: ran } : {}),
            });
          });
        };
        const deadline = startDeadline(input.timeoutMs, () => {
          done(`case timed out after ${String(input.timeoutMs)} ms`);
        });
        // REQ-WEB-12/AC4: a person's cancel stops the spec at once; the run loop records the attempt as cancelled.
        const onCancel = (): void => {
          done("cancelled");
        };
        if (input.signal?.aborted === true) onCancel();
        else input.signal?.addEventListener("abort", onCancel, { once: true });
        // A reply goes only to a child that still runs: after a cancel or a timeout the attempt is settled and the child
        // is gone, and an operation still in flight must not crash the runner (dogfood C6).
        const reply = (message: Record<string, unknown>): void => {
          if (settled || !child.connected) return;
          child.send(message, () => undefined);
        };
        child.on("error", () => undefined);
        // Operations are processed strictly in order, one at a time.
        let queue: Promise<void> = Promise.resolve();
        child.on("message", (raw: unknown) => {
          queue = queue.then(async () => {
            if (settled) return;
            const finished = DoneSchema.safeParse(raw);
            if (finished.success) {
              done(finished.data.error);
              return;
            }
            const parsed = OpSchema.safeParse(raw);
            if (!parsed.success) {
              fatal = "sandbox sent an invalid message; the attempt is void";
              done();
              return;
            }
            const op = parsed.data;
            try {
              let value: unknown;
              if (op.op === "beginStep") {
                // REQ-EXEC-16/AC3: a person watching decides when the step runs; the time limit stands still.
                if (input.pause) {
                  deadline.pause();
                  const answer = await input.pause(pausedStep(input.plan, input.caseId, op.stepId));
                  deadline.resume();
                  if (answer === "stop") throw new Error(`stopped by the tester before ${op.stepId}`);
                }
                // REQ-EXEC-71/AC2: a phone that restarts does not use up the case's time; the driver has its own limits.
                deadline.pause();
                try {
                  await runtime.enterStep(op.stepId);
                } finally {
                  deadline.resume();
                }
                input.progress?.step(op.stepId);
              } else if (op.op === "endStep") await runtime.endStep(op.stepId, op.error);
              else if (op.op === "verify") await runtime.verify(op.stepId, op.field);
              else if (op.op === "ui") await runtime.uiOp(op.operation);
              else if (op.op === "inboxAddress") value = await runtime.inboxAddress(op.kind);
              else if (op.op === "inboxWait") value = (await runtime.inboxWait(op.stepId)) ?? null;
              else if (op.op === "pollRound") {
                // REQ-EXEC-46: the plan's wait decides; the interval does not count against the case's time limit.
                const next = runtime.pollRound(op.stepId);
                if (next.again) {
                  deadline.pause();
                  await new Promise((resolve) => setTimeout(resolve, next.delayMs));
                  deadline.resume();
                }
                value = next.again;
              } else if (op.op === "xpath") value = xmlValue(op.text, op.xpath) ?? null;
              else if (op.op === "streamOpen")
                value = await runtime.openStream(
                  op.alias,
                  op.kind,
                  op.path,
                  op.protocols,
                  op.graphql
                    ? {
                        query: op.graphql.query,
                        ...(op.graphql.variables ? { variables: op.graphql.variables } : {}),
                      }
                    : undefined,
                );
              else if (op.op === "streamOp")
                value = (await runtime.streamOp(op.handle, op.name, op.data)) ?? null;
              else {
                const r = await runtime.call(op.alias, op.method, op.path, op.body, {
                  ...(op.options.headers ? { headers: op.options.headers } : {}),
                  ...(op.options.query ? { query: op.options.query } : {}),
                });
                value = { status: r.status, headers: r.headers, text: r.text };
              }
              reply({ type: "reply", id: op.id, ok: true, value });
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              // A refused operation is a broken spec: the attempt errors even if the spec catches it.
              fatal ??= message;
              reply({ type: "reply", id: op.id, ok: false, error: message });
            }
          });
        });
        child.on("exit", (code) => {
          out?.end();
          err?.end();
          void queue.then(() => {
            done(
              `sandbox exited with code ${String(code)}: ${stderr.trim().split("\n").slice(-3).join(" ")}`,
            );
          });
        });
        child.send({
          type: "start",
          specFile,
          caseId: input.caseId,
          expectations: expectationsOf(input),
          testData: input.testData ?? {},
        });
      });
    } finally {
      await dispose?.();
    }
  };
}

/** Bytes of output one attempt forwards to the live view; the rest is drained and dropped. */
export const MAX_LIVE_OUTPUT_BYTES = 1024 * 1024;
/** A line longer than this is dropped rather than forwarded in pieces a masker could miss. */
const MAX_LIVE_LINE_BYTES = 8 * 1024;

/**
 * Turns what a sandbox prints into whole lines for the live view (REQ-WEB-05/AC2): decoded as UTF-8 per stream and cut
 * at line ends, so a secret written in two pieces is masked as one; a line too long is dropped, and after 1 MB per
 * attempt only a note is forwarded. Never throws into the attempt.
 *
 * @param emit - Gets each whole line, without its line end.
 */
export function liveOutputLines(emit: (line: string) => void): {
  readonly stream: () => { readonly write: (chunk: Buffer) => void; readonly end: () => void };
} {
  let forwarded = 0;
  let truncated = false;
  const send = (line: string): void => {
    if (truncated) return;
    forwarded += Buffer.byteLength(line) + 1;
    try {
      if (forwarded > MAX_LIVE_OUTPUT_BYTES) {
        truncated = true;
        emit("[output truncated: more than 1 MB]");
      } else emit(line);
    } catch {
      // A failing live view never affects the attempt.
    }
  };
  return {
    stream: () => {
      const decoder = new StringDecoder("utf8");
      let pending = "";
      let dropping = false;
      const take = (text: string): void => {
        if (truncated) return;
        const lines = (pending + text).split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          if (dropping) dropping = false;
          else send(line.replace(/\r$/, ""));
        }
        if (Buffer.byteLength(pending) > MAX_LIVE_LINE_BYTES) {
          if (!dropping) send("[line too long, dropped]");
          dropping = true;
          pending = "";
        }
      };
      return {
        write: (chunk) => {
          take(decoder.write(chunk));
        },
        end: () => {
          take(decoder.end());
          if (pending !== "" && !dropping) send(pending);
          pending = "";
        },
      };
    },
  };
}
