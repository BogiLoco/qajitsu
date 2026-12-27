import type { AgentTool } from "@qajitsu/agents";
import type { EventLog, EvidenceStore, ExploreAction, Observation } from "@qajitsu/core";
import type { UiDriver } from "@qajitsu/steps";
import { createObservationTool } from "./observation-tool.js";
import { oneAtATime } from "./one-at-a-time.js";

const ORCHESTRATOR = { kind: "system", name: "orchestrator" } as const;

/** What the exploration tools record; read by the command when the session ends. */
export interface ExploreRecorder {
  readonly tools: readonly AgentTool[];
  readonly actions: readonly ExploreAction[];
  readonly observations: readonly Observation[];
  /** True once the explorer asked for an action beyond the step budget (REQ-EXEC-15/AC5). */
  readonly exhausted: () => boolean;
}

/** What every kind of session gives its tools: driver, evidence store, masking, journal, budget and clock. */
export interface ExploreToolContext {
  readonly driver: UiDriver;
  readonly store: EvidenceStore;
  readonly mask: (text: string) => string;
  readonly events: EventLog;
  readonly maxSteps: number;
  readonly accounts: readonly string[];
  readonly now: () => Date;
  /**
   * Asked before every action (REQ-WEB-05/AC7): the session's step controls hold here (pause, next step, pace);
   * "stop" ends the session instead of acting.
   */
  readonly beforeAction?: ((id: string, action: string) => Promise<"continue" | "stop">) | undefined;
}

/** How a target differs from a browser page. */
export interface ExploreTarget {
  /** Where the application is now, for the explorer: `Page: /cart`. */
  readonly where: () => string;
  /** Runs before the action; what it returns is noted on the action. A failure means the action is not performed. */
  readonly before?: () => Promise<string | undefined>;
  /** Runs after the action and before its screenshot; what it returns is noted on the action. */
  readonly after?: () => Promise<string | undefined>;
  /** The screenshot after an action; undefined when none may be kept. */
  readonly screenshot: () => Promise<Uint8Array | undefined>;
}

/** The recorder's functions for the tools of one kind of target. */
export interface ExploreActions {
  /** Performs one action and records it; the answer is for the explorer. */
  readonly act: (
    action: ExploreAction["action"],
    target: string,
    perform: () => Promise<void>,
    value?: string,
  ) => Promise<string>;
  /** Journals an action code refused, before anything was done. */
  readonly refuse: (tool: string, reason: string) => string;
  /** The recorder with these tools, the observation tool added, all run one at a time (REQ-EXEC-15/AC9). */
  readonly recorder: (tools: readonly AgentTool[]) => ExploreRecorder;
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "";

/**
 * Records the actions of an exploratory session on any target (REQ-EXEC-15, REQ-EXEC-70): each one is performed by the
 * trusted parent, which writes a screenshot into the session's evidence store (manifest with SHA-256) and journals it
 * before the model sees the result (invariants 2 and 7). The step budget is counted here, in code (REQ-EXEC-15/AC5).
 *
 * @param ctx - Driver, evidence store, masking, journal, budget and clock.
 * @param target - What is particular to a browser page or a mobile app.
 */
export function createExploreActions(ctx: ExploreToolContext, target: ExploreTarget): ExploreActions {
  const actions: ExploreAction[] = [];
  const observations: Observation[] = [];
  let exhausted = false;
  return {
    refuse: (tool, reason) => {
      ctx.events.emit("explore", ORCHESTRATOR, "explore.refused", { tool, reason });
      return `REFUSED: ${reason}`;
    },
    act: async (action, on, perform, value) => {
      if (actions.length >= ctx.maxSteps) {
        exhausted = true;
        return "STEP BUDGET USED: stop exploring now and answer with the JSON answer: the checklist, findings and summary.";
      }
      const id = `A${String(actions.length + 1).padStart(2, "0")}`;
      if (ctx.beforeAction !== undefined && (await ctx.beforeAction(id, action)) === "stop")
        return "STOPPED: the session was stopped; do not act any more and answer with the JSON answer now.";
      let error: string | undefined;
      const notes: string[] = [];
      const noted = (note: string | undefined): void => {
        if (note !== undefined) notes.push(note);
      };
      try {
        noted(await target.before?.());
        await perform();
      } catch (e) {
        error = ctx.mask(firstLine(e)).slice(0, 300);
      }
      try {
        noted(await target.after?.());
      } catch (e) {
        noted(firstLine(e));
      }
      let screenshot: string | undefined;
      try {
        const png = await target.screenshot();
        if (png !== undefined)
          screenshot = (
            await ctx.store.put({ path: `${id}.png`, caseId: "explore", stepId: id, kind: "screenshot" }, png)
          ).path;
      } catch {
        // A page that cannot be captured still keeps its action in the timeline.
      }
      const note = notes.length > 0 ? ctx.mask(notes.join("; ")).slice(0, 500) : undefined;
      const record: ExploreAction = {
        id,
        action,
        target: ctx.mask(on).slice(0, 400),
        ...(value !== undefined ? { value: ctx.mask(value).slice(0, 400) } : {}),
        ok: error === undefined,
        ...(error !== undefined ? { error } : {}),
        ...(note !== undefined ? { note } : {}),
        url: ctx.mask(ctx.driver.url()).slice(0, 2000),
        ...(screenshot ? { screenshot } : {}),
        at: ctx.now().toISOString(),
      };
      actions.push(record);
      ctx.events.emit("explore", ORCHESTRATOR, "explore.action", {
        id,
        action,
        target: record.target,
        ok: record.ok,
        ...(record.error !== undefined ? { error: record.error } : {}),
        ...(note !== undefined ? { note } : {}),
        url: record.url,
        // REQ-WEB-14/AC2: the console shows the latest screenshot while the session runs.
        ...(record.screenshot !== undefined ? { screenshot: record.screenshot } : {}),
      });
      return `${id} ${error === undefined ? "done" : `failed: ${error}`}.${note !== undefined ? ` Note: ${note}.` : ""} ${target.where()}`;
    },
    recorder: (tools) => ({
      tools: oneAtATime([
        ...tools,
        createObservationTool({
          knownIds: () => new Set(actions.map((a) => a.id)),
          observations,
          mask: ctx.mask,
          events: ctx.events,
        }),
      ]),
      actions,
      observations,
      exhausted: () => exhausted,
    }),
  };
}
