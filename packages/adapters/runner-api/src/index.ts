/**
 * API Runner: executes generated specs in a sandboxed Node process on Playwright `APIRequestContext`,
 * with retries, evidence per call and `results/<case>.json` (REQ-EXEC-04, REQ-EXEC-08, REQ-EVD-01).
 *
 * @packageDocumentation
 */
export { paintMasks } from "./annotate.js";
export { executeAttempt, type AttemptInput } from "./attempt.js";
export {
  createSandboxExecutor,
  sandboxFlags,
  type AttemptExecutor,
  type BrowserFactory,
  type BrowserSession,
} from "./sandbox.js";
export {
  applyContract,
  checkUiContract,
  runCases,
  type LoginContext,
  type RunCasesOptions,
} from "./run-cases.js";
export { createContractValidator, loadContractValidator, type ContractValidator } from "./openapi.js";
export { createPlaywrightTransport } from "./transport.js";
export { createStreamTransport, parseEventStream } from "./streams.js";

/** Adapter metadata used by `qajitsu doctor` and the adapter table in the docs. */
export const ADAPTER = {
  kind: "runner",
  name: "api",
  implements: "AttemptExecutor",
  roadmapStage: 3,
  requirements: ["REQ-EXEC-04", "REQ-EXEC-08", "REQ-EVD-01"],
  status: "implemented",
} as const;
