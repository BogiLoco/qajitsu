import type { ModelCapabilities } from "@qajitsu/core";

/** Definition of one agent role: what it does, which tools it gets and what its model must support. */
export interface AgentRoleDefinition {
  readonly role:
    "analyst" | "planner" | "author" | "healer" | "auditor" | "explorer" | "triage" | "approver" | "summary";
  readonly purpose: string;
  /** Tool names allowed for this role; everything else is denied by the guard (REQ-VER-03). */
  readonly tools: readonly string[];
  /** Minimum model capabilities (REQ-LLM-03). */
  readonly requires: Partial<ModelCapabilities>;
  /** Requirement IDs this role implements. */
  readonly requirements: readonly string[];
}

/** Role catalogue. Prompts and loop wiring arrive in roadmap stage 2 (REQ-PLAN-01, REQ-PLAN-02). */
export const AGENT_ROLES: readonly AgentRoleDefinition[] = [
  {
    role: "analyst",
    purpose:
      "Classify the change (api/web/mobile/mixed), find affected endpoints and screens, list regression risks.",
    tools: ["read_context", "search_context", "read_file", "search_code", "list_files", "search_docs"],
    requires: { tools: true, structuredOutput: true, contextWindow: 64_000 },
    requirements: ["REQ-PLAN-01", "REQ-CTX-05", "REQ-KNOW-06"],
  },
  {
    role: "planner",
    purpose: "Write the structured test plan with grounded sources and open questions.",
    tools: [
      "read_context",
      "search_context",
      "read_file",
      "search_code",
      "list_files",
      "search_docs",
      "write_plan",
    ],
    requires: { tools: true, structuredOutput: true, contextWindow: 64_000 },
    requirements: ["REQ-PLAN-02", "REQ-PLAN-03", "REQ-PLAN-05", "REQ-KNOW-06"],
  },
  {
    role: "author",
    purpose:
      "Turn approved cases into executable specs using @qajitsu/steps; explore the app through MCP for selectors.",
    tools: [
      "read_context",
      "search_context",
      "read_file",
      "search_code",
      "list_files",
      "write_file",
      "browser_navigate",
      "browser_snapshot",
    ],
    requires: { tools: true, structuredOutput: true, contextWindow: 128_000 },
    requirements: ["REQ-EXEC-01", "REQ-EXEC-02"],
  },
  {
    role: "healer",
    purpose: "Fix selectors and waits in failing specs only; assertions are locked.",
    tools: ["read_context", "search_context", "read_file", "write_file", "browser_snapshot"],
    requires: { tools: true, contextWindow: 64_000 },
    requirements: ["REQ-EXEC-09"],
  },
  {
    role: "approver",
    purpose:
      "Check a plan against the ticket, its sources and what code found; approve, ask for a revision or hand over to a person. Never approves a plan code flagged.",
    tools: ["read_context", "search_context"],
    requires: { structuredOutput: true, contextWindow: 64_000 },
    requirements: ["REQ-PLAN-10"],
  },
  {
    role: "auditor",
    purpose: "Independently compare plan, results and evidence; can only downgrade PASSED to NEEDS_REVIEW.",
    tools: ["read_context", "search_context", "read_file", "list_files", "view_image"],
    requires: { tools: true, structuredOutput: true, vision: true, contextWindow: 128_000 },
    requirements: ["REQ-VER-06"],
  },
  {
    role: "explorer",
    purpose:
      "Explore the application (web or mobile) or a command-line tool towards a session goal through actions the trusted parent performs and records; report observations, never statuses.",
    tools: [
      "read_context",
      "search_context",
      "explore_look",
      "explore_goto",
      "explore_click",
      "explore_fill",
      "explore_select",
      "explore_press",
      "explore_back",
      "explore_login_as",
      // REQ-EXEC-70: sessions of a mobile app.
      "explore_tap",
      "explore_long_press",
      "explore_swipe",
      "explore_fill_account",
      // REQ-EXEC-24: command-line sessions; the trusted parent runs every command in the sandbox.
      "cli_run",
      "cli_start",
      "cli_send",
      "cli_signal",
      "cli_wait",
      "cli_read",
      "cli_list",
      "cli_leftovers",
      "record_observation",
    ],
    requires: { tools: true, structuredOutput: true, contextWindow: 64_000 },
    requirements: ["REQ-EXEC-15", "REQ-EXEC-24", "REQ-EXEC-70"],
  },
  {
    role: "triage",
    purpose:
      "Suggest the likely cause of each FAILED case (product bug, test bug, environment, data) citing evidence; never a status.",
    tools: ["read_context", "search_context", "read_file", "list_files"],
    requires: { tools: true, structuredOutput: true, contextWindow: 32_000 },
    requirements: ["REQ-VER-12"],
  },
  {
    role: "summary",
    purpose:
      "Summarise one piece of context that does not fit a role that cannot read handles; the last resort after every code reduction.",
    tools: [],
    requires: { structuredOutput: true, contextWindow: 32_000 },
    requirements: ["REQ-CTX-14", "REQ-CTX-17"],
  },
];

/**
 * Checks whether a model satisfies a role's requirements (used by `qajitsu doctor`, REQ-LLM-03).
 *
 * @returns Names of the missing capabilities; empty when the model fits.
 */
export function missingCapabilities(role: AgentRoleDefinition, model: ModelCapabilities): string[] {
  const missing: string[] = [];
  if (role.requires.tools === true && !model.tools) missing.push("tools");
  if (role.requires.structuredOutput === true && !model.structuredOutput) missing.push("structuredOutput");
  if (role.requires.vision === true && !model.vision) missing.push("vision");
  if (role.requires.contextWindow !== undefined && model.contextWindow < role.requires.contextWindow) {
    missing.push(`contextWindow>=${role.requires.contextWindow}`);
  }
  return missing;
}
