import type { TrafficPolicy } from "../env/rate-limit.js";
import type { NetworkBudget } from "../observations.js";
import type { Plan } from "../plan/schemas.js";
import type { CaseMessages } from "./message-capture.js";

/** Raw outcome of one assertion as recorded by `verify()` (REQ-EXEC-02). */
export interface AssertionRecord {
  readonly stepId: string;
  readonly field: string;
  readonly expected: unknown;
  readonly actual: unknown;
  readonly pass: boolean;
  /** `manual`: the outcome of a manual step, reported by a person (REQ-EXEC-11/AC3, ADR-0008). */
  readonly source?: "manual" | undefined;
  readonly by?: string | undefined;
  readonly at?: string | undefined;
  readonly note?: string | undefined;
  /**
   * Passed but needs a person before it counts (REQ-EXEC-12/AC3): a screenshot without an approved baseline. A case
   * with such an assertion is NEEDS_REVIEW, never PASSED.
   */
  readonly review?: boolean | undefined;
}

/** Raw outcome of one attempt of one test case, as produced by a runner (REQ-VER-02). */
export interface CaseAttempt {
  readonly attempt: number;
  readonly outcome: "passed" | "failed" | "error" | "skipped";
  readonly assertions: readonly AssertionRecord[];
  readonly error?: string | undefined;
  /** The attempt ran a spec changed by the healer (REQ-EXEC-09). */
  readonly healed?: boolean | undefined;
}

/** Everything a runner reports for one test case; statuses are computed from this by code. */
export interface CaseRunResult {
  readonly caseId: string;
  readonly attempts: readonly CaseAttempt[];
}

/** One evidence item produced by an attempt, before it is stored. */
export interface EvidenceItem {
  /** Plan step, or `case` for evidence of the whole attempt (video, trace, HAR, console log). */
  readonly stepId: string;
  readonly kind:
    | "request"
    | "response"
    | "screenshot"
    | "video"
    | "trace"
    | "log"
    | "har"
    | "dom"
    | "manual"
    | "message"
    | "upload"
    | "download"
    | "other";
  /** File name inside the attempt folder: `S1-01.json`, `S1.png`, `failure.png`, `video.webm`. */
  readonly name: string;
  readonly content: string | Uint8Array;
}

/** A request that went wrong in a step (REQ-EVD-09/AC1). */
export interface NetworkProblemRecord {
  readonly kind: string;
  readonly method: string;
  readonly url: string;
  readonly status?: number | undefined;
  readonly detail?: string | undefined;
}

/** Everything one attempt produced, recorded by the trusted parent (ADR-0004); statuses are computed from it. */
export interface AttemptRecord {
  readonly caseId: string;
  readonly attempt: number;
  readonly outcome: "passed" | "failed" | "error";
  readonly error?: string;
  /** Steps in order; `url` is the page at the end of a step that used the browser (REQ-OBS-06). */
  readonly steps: readonly {
    readonly id: string;
    readonly ok: boolean;
    readonly error?: string;
    readonly url?: string;
    /** What went wrong in the step's traffic (REQ-EVD-09/AC1), built by code. */
    readonly network?: readonly NetworkProblemRecord[];
    /** A step with a planned wait (REQ-EXEC-46/AC2): how long it waited, in how many rounds, and whether it held. */
    readonly wait?: { readonly waitedMs: number; readonly rounds: number; readonly met: boolean };
  }[];
  readonly assertions: readonly AssertionRecord[];
  readonly evidence: readonly EvidenceItem[];
  /** The application's API endpoints the page reached (REQ-EVD-09/AC2). */
  readonly requests?: readonly { readonly method: string; readonly path: string; readonly status?: number }[];
  /** The browser of a web attempt with its exact version (REQ-EXEC-66/AC3). */
  readonly browser?: { readonly name: string; readonly version: string };
}

/** Result of comparing a screenshot with its baseline (REQ-EXEC-12). */
export type ImageComparison =
  | {
      readonly width: number;
      readonly height: number;
      readonly diffPixels: number;
      /** PNG of the differences. */
      readonly diff: Uint8Array;
      /** Rectangles around the groups of differing pixels (REQ-EVD-08/AC3). */
      readonly regions?: readonly ScreenBox[];
    }
  | { readonly sizeMismatch: string };

/** A rectangle on a screenshot, in the screenshot's pixels (REQ-EVD-08). */
export interface ScreenBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * One element the application shows, as the trusted parent recorded it for a snapshot (REQ-EXEC-22/AC1). Values are
 * what the page or the native view reports; the parent masks them before an agent sees them.
 */
export interface UiElementFact {
  /** Accessible role on the web (`button`, `link`, `heading`, `text`...) or the native class (`Button`, `TextView`). */
  readonly role?: string | undefined;
  /** Accessible name on the web; the label of a native element. */
  readonly name?: string | undefined;
  /** Visible text. */
  readonly text?: string | undefined;
  /** Test id on the web; accessibility id (content-desc, iOS identifier) in a native app. */
  readonly testid?: string | undefined;
  /** Android resource id without the package, e.g. `add_item`. */
  readonly resourceId?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly checked?: boolean | undefined;
  /** Target of a web link, as the page wrote it (REQ-EXEC-22/AC7: pages reachable from the start page). */
  readonly href?: string | undefined;
}

/** The elements of one page or screen (REQ-EXEC-22). */
export interface UiScreen {
  /** Page path (`/app/checkout`) or `app:start` for the first screen of a native app. */
  readonly where: string;
  readonly platform: "web" | "android" | "ios";
  /** Account alias the page was opened as, if any. */
  readonly account?: string | undefined;
  readonly elements: readonly UiElementFact[];
  /** Whether the page exposes the application's test hook for `state.*` checks (REQ-EXEC-56/AC2). */
  readonly testHook?: boolean | undefined;
}

/** A numbered box drawn on a copy of a screenshot (REQ-EVD-08). */
export interface ScreenMark {
  readonly n: number;
  readonly box: ScreenBox;
}

/** Visual regression for a run (REQ-EXEC-12): baselines of the project and the comparison of two PNGs. */
export interface VisualCheck {
  /** The approved baseline for a key, e.g. `TC-01/S2-checkout.chromium-desktop`, or undefined. */
  readonly baseline: (key: string) => Promise<Uint8Array | undefined>;
  readonly compare: (baseline: Uint8Array, actual: Uint8Array) => Promise<ImageComparison>;
  /** Browser, viewport or locale of this run; part of every baseline key. */
  readonly variant: string;
  /** Default share of differing pixels that still passes, e.g. 0.001. */
  readonly threshold: number;
}

/** A manual step waiting for a person (REQ-EXEC-11/AC2). */
export interface ManualStepRequest {
  readonly caseId: string;
  readonly stepId: string;
  readonly attempt: number;
  readonly action: string;
  readonly instructions: string;
  /** What the person checks: the step's expected description from the approved plan. */
  readonly expected: string;
}

/** A person's answer to a manual step. */
export interface ManualAnswer {
  readonly outcome: "passed" | "failed";
  /** Who performed the step. */
  readonly by: string;
  /** ISO 8601. */
  readonly at: string;
  readonly note?: string | undefined;
  /** An optional screenshot or file the person attached. */
  readonly attachment?: { readonly name: string; readonly content: Uint8Array } | undefined;
}

/**
 * Asks a person for the outcome of a manual step, in the terminal or through a pending-step file (REQ-EXEC-11).
 * Resolves undefined when nobody answered in time. Only the trusted orchestrator provides it; no agent tool can.
 */
export type ManualPrompter = (
  request: ManualStepRequest,
  signal?: AbortSignal,
) => Promise<ManualAnswer | undefined>;

/** One attempt of one case of the approved plan (REQ-EXEC-04..06). */
/** A cookie a login hands the browser (REQ-EXEC-67/AC1); it is set for the application's origin only. */
export interface BrowserCookie {
  readonly name: string;
  readonly value: string;
  readonly path?: string | undefined;
  readonly httpOnly?: boolean | undefined;
  readonly secure?: boolean | undefined;
  readonly sameSite?: "Strict" | "Lax" | "None" | undefined;
  /** Unix time in seconds; absent for a session cookie. */
  readonly expires?: number | undefined;
}

/** What a login hands the browser besides a token: cookies and `localStorage` entries (REQ-EXEC-67/AC1). */
export interface BrowserState {
  readonly cookies: readonly BrowserCookie[];
  readonly localStorage?: Readonly<Record<string, string>> | undefined;
}

/**
 * An account's secret for `ui.fillSecret` (REQ-EXEC-67/AC3, REQ-EXEC-55/AC1), resolved by the trusted parent only;
 * `totp` is the account's current one-time code.
 */
export type CredentialLookup = (alias: string, field: "username" | "password" | "totp") => string | undefined;

export interface AttemptRequest {
  readonly specFile: string;
  readonly caseId: string;
  readonly attempt: number;
  readonly plan: Plan;
  readonly baseUrl: string;
  readonly allowedOrigins: readonly string[];
  /** Headers per account alias, from the framework login helper (REQ-CFG-07/AC2). */
  readonly accounts: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Values the masker must hide (session tokens, passwords). */
  readonly secrets: readonly string[];
  readonly timeoutMs: number;
  /**
   * Aborted when a person cancels the run (REQ-WEB-12/AC4, ADR-0020): the executor stops the attempt. Whatever it then
   * returns, the attempt is recorded as cancelled, never as passed.
   */
  readonly signal?: AbortSignal;
  /** Raw session tokens per alias for the browser (never sent to the spec; REQ-CFG-07). */
  readonly sessions?: Readonly<Record<string, string>>;
  /** Cookies and storage per alias for the browser (REQ-EXEC-67/AC1), never sent to the spec. */
  readonly browserStates?: Readonly<Record<string, BrowserState>>;
  /** Account secrets for `ui.fillSecret` (REQ-EXEC-67/AC3); a function, so the values are never serialised. */
  readonly credential?: CredentialLookup;
  /** Asks a person at manual steps (REQ-EXEC-11); absent means manual steps cannot be answered (BLOCKED). */
  readonly manual?: ManualPrompter;
  /** The case's message inbox (REQ-ENV-08); absent means message steps cannot run (BLOCKED). */
  readonly messages?: CaseMessages;
  /** Locale and time zone of a locale run (REQ-EXEC-14); the plan given is already resolved for it. */
  readonly locale?: { readonly name: string; readonly timezone: string };
  /** Baselines and image comparison (REQ-EXEC-12); absent means visual steps cannot run (BLOCKED). */
  readonly visual?: VisualCheck;
  /**
   * Called before every step when a person watches the run step by step (REQ-EXEC-16/AC3). The case's time limit is
   * paused meanwhile; "stop" ends the attempt with an error, so the case can never pass.
   */
  readonly pause?: StepPause;
  /** Live progress for a person watching (REQ-OBS-09): never part of the record or a status. */
  readonly progress?: AttemptProgress;
  /** Reads a file of the project's `.qa/fixtures/` for an upload (REQ-EXEC-38/AC1); the path comes from the plan. */
  readonly fixture?: (path: string) => Promise<Uint8Array>;
  /** Text of a downloaded PDF or XLSX file (REQ-EXEC-38/AC2). */
  readonly extractText?: (name: string, data: Uint8Array) => Promise<string | undefined>;
  /** The application's test hook for `state.*` checks (REQ-EXEC-56/AC2), e.g. `__QA_STATE__`. */
  readonly testStateHook?: string;
  /** Records created for this attempt by name (REQ-EXEC-53/AC1), for the spec's `data.get(name)`. */
  readonly testData?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** The run's limits for a shared environment (REQ-EXEC-54), shared by every lane. */
  readonly traffic?: TrafficPolicy;
  /** REQ-EVD-09/AC3+AC4: whether the page's JSON bodies are kept (masked, at most `maxBytes`) and the traffic budget. */
  readonly network?: {
    readonly bodies?: { readonly maxBytes: number };
    readonly budget?: NetworkBudget;
  };
}

/** What the trusted parent reports while an attempt runs (REQ-OBS-09). */
export interface AttemptProgress {
  /** A step starts (after any pause). */
  step(stepId: string): void;
  /** The screenshot taken after a step of a browser or device case. */
  screenshot(stepId: string, png: Uint8Array): void;
  /** A live frame of the case's main page, masked like the screenshots (REQ-WEB-05/AC6); never evidence. */
  frame?(png: Uint8Array): void;
  /** An API call as it returned, masked: step, method, URL, status, time (REQ-WEB-05/AC2); never evidence. */
  call?(call: {
    readonly stepId: string;
    readonly method: string;
    readonly url: string;
    readonly status: number;
    readonly durationMs: number;
  }): void;
  /**
   * A request of the case's browser as it finished, masked: method, URL, status (0 when it failed) and time
   * (REQ-WEB-05/AC2); never evidence. Documents, XHR and fetch only.
   */
  request?(request: {
    readonly method: string;
    readonly url: string;
    readonly status: number;
    readonly durationMs: number;
  }): void;
  /**
   * One whole line the case's sandbox printed, masked, as it came (REQ-WEB-05/AC2): untrusted text from the test code,
   * never evidence or a status.
   */
  output?(text: string): void;
}

/** A step about to run, shown to the person watching (REQ-EXEC-16). */
export interface PausedStep {
  readonly caseId: string;
  readonly stepId: string;
  readonly action: string;
  readonly expected: string;
}

/** Asks whether to run the next step (REQ-EXEC-16/AC3). */
export type StepPause = (step: PausedStep) => Promise<"continue" | "stop">;

/**
 * Executes one attempt of one case: the runner seam (REQ-GEN-02, ADR-0005). The production implementation runs
 * the spec sandboxed while the trusted parent performs every call and records every assertion (ADR-0004); web and
 * mobile give it a browser or device factory. It never decides a status: that is computed from the record.
 */
export type AttemptExecutor = (request: AttemptRequest) => Promise<AttemptRecord>;
