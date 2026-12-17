import { z } from "zod";
import { NOTIFICATION_EVENTS } from "../interfaces/notifier.js";
import { NetworkBudgetSchema } from "../observations.js";
import { CONTEXT_KINDS, type ContextKind } from "../context/fragments.js";
import { RateLimitConfigSchema } from "../env/rate-limit.js";
import { ReadinessConfigSchema } from "../env/readiness.js";
import { ConfigError } from "../errors.js";
import { TEST_STATUSES } from "../status.js";
import { MobileSchema } from "./mobile.js";
import { BuildSchema, CleanupSchema, ServiceSchema } from "./services.js";

/** A script in `.qa/hooks/`, relative to `.qa/`. */
const HookPath = z
  .string()
  .regex(/^hooks\/[\w.-]+(\/[\w.-]+)*$/, "Hooks live in .qa/hooks/")
  .refine((p) => !p.split("/").includes(".."), "Hooks live in .qa/hooks/");

const SecretRef = z.string().regex(/^secret:\/\/[a-z0-9-]+\/.+$/, "Expected a secret:// reference");
/** Key prefix in object storage: path segments ending with `/`. */
const KeyPrefix = z.string().regex(/^([A-Za-z0-9_.-]+\/)*$/, "Path segments ending with /");
/** How long a link to an oversized attachment works: an S3 presigned link lasts at most 7 days. */
const LinkHours = z.number().int().min(1).max(168).default(72);
const OversizedStoreSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("s3"),
    // The links go into tickets and work for days: plain http only on this machine (MinIO in a lab).
    endpoint: z
      .url()
      .refine(
        (u) =>
          u.startsWith("https://") || /^http:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/.test(u),
        "an https URL (plain http only on localhost)",
      ),
    region: z.string().min(1).default("us-east-1"),
    bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, "S3 bucket name"),
    prefix: KeyPrefix.refine((p) => !p.split("/").includes(".."), "no .. segments").default(
      "qajitsu/attachments/",
    ),
    /** Path-style addressing, as MinIO needs. */
    path_style: z.boolean().default(false),
    /** Part of every link (X-Amz-Credential): use a key that can only write and read this prefix. */
    access_key_id: SecretRef,
    secret_access_key: SecretRef,
    link_hours: LinkHours,
  }),
]);

/** A bootstrap secret of a secret manager: only the `env` provider can hold it (REQ-CFG-03/AC3). */
const EnvSecretRef = z
  .string()
  .regex(/^secret:\/\/env\/[A-Za-z_][A-Za-z0-9_]*$/, "Secret manager tokens come from secret://env/<NAME>");

/** Alias used as a folder name (repos/<alias>, git cache/<host>): no dots, slashes or leading dashes. */
const Alias = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "Use a lowercase alias: letters, digits, - and _");

/** Limits of one budget scope (REQ-FLOW-06/AC1); minutes are active minutes (REQ-NFR-11/AC2). */
export const BudgetLimitsSchema = z.strictObject({
  max_cost_usd: z.number().positive().optional(),
  max_tokens: z.number().int().positive().optional(),
  max_minutes: z.number().positive().optional(),
});

/** Capabilities that can be declared per model when the built-in profile is wrong or missing (REQ-LLM-03). */
const CapabilityOverrideSchema = z.strictObject({
  tools: z.boolean().optional(),
  structured_output: z.boolean().optional(),
  vision: z.boolean().optional(),
  context_window: z.number().int().positive().optional(),
  /**
   * Input that still works well for this model (REQ-LLM-15/AC1), e.g. measured with `qj bench`; the context manager
   * plans every call within it.
   */
  working_range: z.number().int().positive().optional(),
  /** `compact` sends small models fewer fragments at once (REQ-LLM-15/AC4). */
  context_style: z.enum(["full", "compact"]).optional(),
  /**
   * Thinking mode of a reasoning model on Ollama (e.g. Qwen3, DeepSeek-R1), sent as `think`. Some models answer tool
   * requests only when it is set explicitly: without it Qwen3 thinks and returns neither text nor a tool call.
   */
  think: z.boolean().optional(),
  /**
   * USD per million input and output tokens, for cost estimates (REQ-LLM-07); `cached_input` and `cache_write` for
   * prompt cache reads and writes (REQ-LLM-11/AC1), charged as input when not given.
   */
  cost_per_mtok: z
    .strictObject({
      input: z.number().nonnegative(),
      output: z.number().nonnegative(),
      cached_input: z.number().nonnegative().optional(),
      cache_write: z.number().nonnegative().optional(),
    })
    .optional(),
  /** Prompt size above which the provider charges more (REQ-LLM-12/AC4); calls above it are stopped. */
  price_tier_tokens: z.number().int().positive().optional(),
  /**
   * Prices with the day they apply from (REQ-LLM-11/AC3): a call is charged with the latest price whose `from` is not
   * after the day of the call; before the first one, `cost_per_mtok` or the built-in price applies.
   */
  prices: z
    .array(
      z.strictObject({
        from: z.iso.date(),
        input: z.number().nonnegative(),
        output: z.number().nonnegative(),
        cached_input: z.number().nonnegative().optional(),
        cache_write: z.number().nonnegative().optional(),
      }),
    )
    .optional(),
});

const ModelProviderSchema = z
  .strictObject({
    type: z.enum(["anthropic", "openai", "google", "ollama", "openai-compatible"]),
    /**
     * `https://`, or `http://` to this machine (REQ-LLM-16): model calls carry the API key, ticket text and code.
     */
    base_url: z.url().optional(),
    /**
     * Allows plain `http://` to another machine, e.g. an Ollama or LiteLLM box on the local network (REQ-LLM-16/AC2):
     * the key, tickets and code then travel unencrypted. `qj doctor` warns about it.
     */
    insecure_http: z.boolean().optional(),
    api_key: SecretRef.optional(),
    /** Overrides keyed by model id, e.g. `qwen3:32b`. */
    models: z.record(z.string(), CapabilityOverrideSchema).default({}),
    /**
     * Longest wait for one model request of an `ollama` or `openai-compatible` provider, in seconds (default 1800):
     * local models answer only when done, which can take longer than the HTTP client's usual 5 minutes.
     */
    timeout_s: z.number().int().min(1).max(7200).optional(),
    /**
     * An OpenAI-compatible gateway that knows its models (REQ-LLM-10): QAJitsu reads their context window, features
     * and prices from it (LiteLLM's model info, OpenRouter's model list). Declared `models` values still win.
     */
    gateway: z.enum(["litellm", "openrouter"]).optional(),
  })
  .superRefine((p, ctx) => {
    if (p.base_url !== undefined) {
      const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(p.base_url);
      const http = p.base_url.startsWith("http://");
      if (!p.base_url.startsWith("https://") && !local && !(http && p.insecure_http === true))
        ctx.addIssue({
          code: "custom",
          path: ["base_url"],
          message: http
            ? "use https://, or http:// to this machine; for a model server elsewhere on your network add insecure_http: true to this provider (its key, tickets and code then travel unencrypted)"
            : "use https://, or http:// to this machine (http:// elsewhere needs insecure_http: true)",
        });
    }
    if (p.gateway !== undefined && p.type !== "openai-compatible") {
      ctx.addIssue({
        code: "custom",
        path: ["gateway"],
        message: "Only an openai-compatible provider is a gateway",
      });
    }
    if (p.type === "openai-compatible" && p.base_url === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["base_url"],
        message: "Required for openai-compatible providers",
      });
    }
    if (["anthropic", "openai", "google"].includes(p.type) && p.api_key === undefined) {
      ctx.addIssue({ code: "custom", path: ["api_key"], message: `Required for ${p.type}` });
    }
  });

/** Credentials are only sent over HTTPS; `http://localhost` stays allowed for local tools (stage-4 review). */
const SecureUrl = z
  .url()
  .refine(
    (u) => u.startsWith("https://") || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(u),
    "Use https:// (credentials are sent to this URL)",
  );

const IdSchema = z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).transform(String);

const CodeHostSchema = z
  .strictObject({
    /** `local` serves git repositories from a directory (demo-shop, offline runs, e2e tests). */
    type: z.enum(["github", "gitlab", "local"]),
    /** Directory with `<path>` repositories for `type: local`; `~/` and paths relative to `.qa/` allowed. */
    root: z.string().min(1).optional(),
    /** Web URL of a self-hosted instance (GitHub Enterprise Server, GitLab self-managed). */
    base_url: SecureUrl.optional(),
    /** GitHub fine-grained token or GitLab project/group access token (REQ-CTX-02/AC3). */
    token: SecretRef.optional(),
    /** GitHub App installation, as an alternative to a token (REQ-CTX-02/AC3). */
    app: z.strictObject({ app_id: IdSchema, installation_id: IdSchema, private_key: SecretRef }).optional(),
  })
  .superRefine((host, ctx) => {
    if (host.type === "local") {
      if (host.root === undefined)
        ctx.addIssue({ code: "custom", path: ["root"], message: "Required when type is 'local'" });
      if (host.token !== undefined || host.app !== undefined) {
        ctx.addIssue({ code: "custom", path: ["token"], message: "A local code host takes no credentials" });
      }
      return;
    }
    if (host.root !== undefined) {
      ctx.addIssue({ code: "custom", path: ["root"], message: "root is only valid for type local" });
    }
    if ((host.token === undefined) === (host.app === undefined)) {
      ctx.addIssue({ code: "custom", path: ["token"], message: "Set exactly one of token or app" });
    }
    if (host.app !== undefined && host.type !== "github") {
      ctx.addIssue({
        code: "custom",
        path: ["app"],
        message: "GitHub App auth is only valid for type github",
      });
    }
  });

const RepoSchema = z.strictObject({
  host: z.string().min(1),
  path: z.string().regex(/^[\w.-]+(?:\/[\w.-]+)+$/, "Expected owner/name or group/subgroup/name"),
  default_ref: z.string().min(1).default("main"),
  role: z.enum(["app", "tests"]).default("app"),
  /** OpenAPI document inside the repository; API responses are validated against it (REQ-EXEC-04/AC2). */
  openapi: z
    .string()
    .regex(/^(?!\/)(?!.*\.\.)[\w./-]+\.(ya?ml|json)$/, "Relative path to a .yaml or .json file")
    .optional(),
  /**
   * The GraphQL schema (REQ-EXEC-48/AC1): an SDL file inside the repository (`.graphql`, `.gql`), or the path of the
   * endpoint on the test environment to introspect (`/graphql`); responses are checked against it.
   */
  /** The WSDL of a SOAP service inside the repository (REQ-EXEC-50/AC1); responses are validated against its types. */
  wsdl: z
    .string()
    .regex(/^(?!\/)(?!.*\.\.)[\w./-]+\.wsdl$/, "Relative path to a .wsdl file")
    .optional(),
  /** XML Schemas inside the repository (REQ-EXEC-50/AC2): XML responses and SOAP bodies are validated against them. */
  xsd: z
    .array(z.string().regex(/^(?!\/)(?!.*\.\.)[\w./-]+\.xsd$/, "Relative path to a .xsd file"))
    .max(20)
    .optional(),
  graphql: z
    .string()
    .regex(
      /^((?!\/)(?!.*\.\.)[\w./-]+\.(graphqls?|gql)|\/[\w/-]*)$/,
      "A relative path to a .graphql or .gql file, or an endpoint path like /graphql",
    )
    .optional(),
  /**
   * Tests repository only: folder that `qj promote` writes regression packs to (REQ-PUB-08); default: `qajitsu/`
   * inside the repository's `tests/`, `test/` or `e2e/` folder.
   */
  promote_dir: z
    .string()
    .regex(/^(?!\/)(?!.*\.\.)[\w./-]+$/, "Relative folder inside the tests repository")
    .optional(),
});

/**
 * Schema of `.qa/qa.project.yaml` (REQ-GEN-01). This is the stage-1 subset; later stages extend it
 * (services and env templates REQ-CFG-02, cleanup REQ-WS-03, publish options REQ-PUB-*).
 */
/** A setup or teardown command of a command-line tool's sandbox (REQ-EXEC-24/AC7). */
const SandboxCommand = z.union([
  z.array(z.string().min(1)).min(1),
  z.strictObject({
    command: z.array(z.string().min(1)).min(1),
    ok_exit_codes: z.array(z.number().int().min(0).max(255)).min(1).default([0]),
  }),
]);

/** Browser engines QAJitsu's Playwright ships (REQ-EXEC-13). */
export const WEB_ENGINES = ["chromium", "firefox", "webkit"] as const;
/** Branded browsers installed on the machine, run through Chromium's engine (REQ-EXEC-66/AC1). */
export const WEB_CHANNELS = ["chrome", "chrome-beta", "msedge", "msedge-beta"] as const;
/** What every notification channel has: its name and the events it is told about (REQ-PUB-12). */
const channelBase = {
  /** A name for logs and the outbox, e.g. `qa-team`. */
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  /** What the channel is told; default: everything. */
  on: z
    .array(z.enum(NOTIFICATION_EVENTS))
    .min(1)
    .default([...NOTIFICATION_EVENTS]),
};
/** One mailbox, no display name, no list and no line break. */
const MAIL_ADDRESS = /^[^\s@<>,;"]{1,64}@[A-Za-z0-9.-]{1,253}$/;
/** This machine's own addresses. */
const LOOPBACK = /^(localhost|127\.0\.0\.1|::1|\[::1\])$/;

/** A browser QAJitsu can start on this machine: an engine or a branded channel. */
export type LocalBrowser = (typeof WEB_ENGINES)[number] | (typeof WEB_CHANNELS)[number];
/**
 * A browser of the matrix: a local one, or one only a device farm has (REQ-EXEC-66/AC4): real Safari or a specific
 * major version such as `chrome@118`.
 */
export type WebBrowser = LocalBrowser | "safari" | `${"chrome" | "msedge" | "firefox"}@${number}`;

const LocalBrowserSchema = z.enum([...WEB_ENGINES, ...WEB_CHANNELS]);
const WebBrowserSchema = z.union([
  LocalBrowserSchema,
  z
    .string()
    .regex(
      /^(safari|(chrome|msedge|firefox)@\d{2,3})$/,
      "safari or a browser with a major version, e.g. chrome@118",
    )
    .transform((v) => v as WebBrowser),
]);

/** The engine a local browser runs on; undefined for a browser only a device farm has (REQ-EXEC-66). */
export function browserEngine(name: WebBrowser): (typeof WEB_ENGINES)[number] | undefined {
  if ((WEB_ENGINES as readonly string[]).includes(name)) return name as (typeof WEB_ENGINES)[number];
  if ((WEB_CHANNELS as readonly string[]).includes(name)) return "chromium";
  return undefined;
}

export const ProjectConfigSchema = z.strictObject({
  project: z.string().regex(/^[a-z][a-z0-9-]*$/, "Use a lowercase project slug"),
  jira: z
    .strictObject({
      /** `cloud`: Jira Cloud REST v3; `datacenter`: Jira Data Center REST v2; `file`: ticket JSON files (demo, offline, tests). */
      type: z.enum(["cloud", "datacenter", "file"]).default("cloud"),
      base_url: SecureUrl.optional(),
      /** Account e-mail for Jira Cloud basic auth, as a secret reference to keep it out of the repo. */
      email: SecretRef.optional(),
      token: SecretRef.optional(),
      /** Directory with `<KEY>.json` tickets for `type: file`, relative to the `.qa/` folder. */
      tickets_dir: z.string().min(1).optional(),
      project_key: z.string().regex(/^[A-Z][A-Z0-9_]+$/),
      acceptance_criteria_field: z.string().optional(),
    })
    .superRefine((jira, ctx) => {
      const need =
        jira.type === "cloud"
          ? (["base_url", "email", "token"] as const)
          : jira.type === "datacenter"
            ? (["base_url", "token"] as const)
            : (["tickets_dir"] as const);
      for (const key of need) {
        if (jira[key] === undefined) {
          ctx.addIssue({ code: "custom", path: [key], message: `Required when jira.type is '${jira.type}'` });
        }
      }
    }),
  /** Services started by `--build` (REQ-ENV-03, REQ-CFG-02, REQ-ENV-05). */
  services: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/), ServiceSchema).default({}),
  build: BuildSchema.optional(),
  /** OpenTelemetry export of every run (REQ-OBS-03): traces, logs and metrics over OTLP/HTTP JSON. */
  telemetry: z
    .strictObject({
      otlp: z.strictObject({
        /** Collector base URL, e.g. `http://localhost:4318`; `/v1/traces`, `/v1/logs`, `/v1/metrics` are appended. */
        endpoint: z.url().refine((u) => {
          const url = new URL(u);
          return url.protocol === "https:" || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
        }, "Use https for a collector that is not on this machine"),
        /** Extra headers; values may be `secret://` references (API keys of Grafana Cloud, Datadog, Langfuse). */
        headers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/), z.string()).default({}),
        service_name: z.string().min(1).default("qajitsu"),
        /**
         * Send full event details (tool arguments and results, error messages, ticket and plan data).
         * Default false: only identifiers, codes, counts and statuses leave the machine.
         */
        include_details: z.boolean().default(false),
      }),
    })
    .optional(),
  /** Audit log retention, separate from workspace cleanup (REQ-OBS-05/AC2). */
  audit: z
    .strictObject({
      /** Days a deleted run's journal is kept in `<workspace root>/.audit/`. */
      retention_days: z.number().int().min(1).max(3650).default(365),
    })
    .default({ retention_days: 365 }),
  /** Cleanup policy and retention (REQ-WS-03). */
  cleanup: CleanupSchema.default({ policy: "on_success", keep_last: 10, max_age_days: 30 }),
  /** Extra checks after the runner's verdict; they can only downgrade (REQ-VER-06, REQ-VER-09). */
  verification: z
    .strictObject({
      /**
       * Independent auditor of PASSED results (REQ-VER-06). `optional`: an auditor failure is reported
       * and statuses stay; `required`: an auditor failure turns every PASSED into NEEDS_REVIEW; `off`.
       */
      auditor: z.enum(["optional", "required", "off"]).default("optional"),
      /**
       * How the audit is sent (REQ-VER-06/AC4): `now` (default) calls the auditor during the run; `batch` sends it
       * to the provider's batch API at its batch price (Anthropic, OpenAI, Google), and the run's PASSED wait as
       * NEEDS_REVIEW until `qajitsu audit collect` (or `qajitsu publish`) collects the answer.
       */
      auditor_delivery: z.enum(["now", "batch"]).default("now"),
      /** Screenshots the auditor sees per run (vision models only). */
      auditor_max_images: z.number().int().min(0).max(50).default(12),
      /** Run one step with an inverted expectation; if it passes, the run becomes NEEDS_REVIEW (REQ-VER-09). */
      canary: z.boolean().default(false),
      /** Suggested causes of FAILED cases with cited evidence (REQ-VER-12); never a status. */
      triage: z.enum(["on", "off"]).default("on"),
    })
    .default({
      auditor: "optional",
      auditor_delivery: "now",
      auditor_max_images: 12,
      canary: false,
      triage: "on",
    }),
  /**
   * Who approves a plan, in order (REQ-PLAN-10, ADR-0010): `person` (as before) and `model` steps. A model step needs
   * `model`, a model other than the planner's, and never approves a plan with flagged expectations or open questions.
   * A flow without a person is the project's decision to automate; `model_only: review` keeps such results
   * NEEDS_REVIEW. `jira: comment` posts the plan and every decision to the ticket with their hashes.
   */
  approval: z
    .strictObject({
      flow: z
        .array(z.enum(["person", "model"]))
        .min(1)
        .max(5)
        .default(["person"]),
      model: z
        .string()
        .regex(/^[^/\s]+\/\S+$/)
        .optional(),
      model_only: z.enum(["as-computed", "review"]).default("as-computed"),
      jira: z.enum(["off", "comment"]).default("off"),
    })
    .superRefine((a, ctx) => {
      if (a.flow.includes("model") && a.model === undefined)
        ctx.addIssue({ code: "custom", path: ["model"], message: "Required for a flow with a model step" });
    })
    .default({ flow: ["person"], model_only: "as-computed", jira: "off" }),
  /**
   * The team's ticket workflow (REQ-FLOW-02..05): the status names QAJitsu moves a ticket to, by role. Without this
   * section QAJitsu never moves a ticket.
   */
  workflow: z
    .strictObject({
      statuses: z.strictObject({
        start: z.string().min(1),
        in_testing: z.string().min(1),
        waiting_for_approval: z.string().min(1).optional(),
        needs_info: z.string().min(1),
        passed: z.string().min(1),
        failed: z.string().min(1),
        needs_review: z.string().min(1),
        /** Used only with `passed_to_done` (REQ-FLOW-04/AC1). */
        done: z.string().min(1).optional(),
      }),
      /** Move a ticket whose cases all PASSED on to `done` (REQ-FLOW-04/AC1); off by default. */
      passed_to_done: z.boolean().default(false),
      /** Account a ticket that needs a person goes to (REQ-FLOW-04/AC3). */
      qa_assignee: z.string().min(1).optional(),
      /**
       * Jira accounts of the people who write changes, by code host login, so a FAILED ticket goes back to the change's
       * author (REQ-FLOW-04/AC2).
       */
      authors: z.record(z.string(), z.string()).default({}),
      /** Label of a ticket that needs a person's look (BLOCKED, NEEDS_REVIEW, FLAKY, NOT_RUN). */
      attention_label: z.string().regex(/^\S+$/).default("qa-needs-attention"),
      /** Most runs of one ticket per day; after it the ticket goes to `needs_review` (REQ-FLOW-05/AC2). */
      max_runs_per_day: z.number().int().positive().default(5),
      /**
       * Plan approval in the ticket (REQ-FLOW-03): the Jira group whose members may `/qj approve`, `/qj revise` and
       * `/qj reject`; without it no comment approves anything.
       */
      approvers_group: z.string().min(1).optional(),
      /** Hours a posted plan may wait before a reminder; silence never approves (REQ-FLOW-03/AC5). */
      remind_after_h: z.number().positive().default(24),
      /** Revision rounds by comment before a person must edit the plan directly (REQ-FLOW-03/AC6). */
      max_revisions: z.number().int().nonnegative().default(3),
      /** Picking tickets up from the start status (REQ-FLOW-01). */
      pickup: z
        .strictObject({
          /** Pull mode: the query polled; default the project's tickets in `statuses.start`. */
          jql: z.string().min(1).max(2000).optional(),
          /** Pull mode: seconds between polls. */
          interval_s: z.number().int().min(30).default(300),
          /** Most tickets picked up per poll. */
          batch: z.number().int().positive().max(50).default(5),
          /** Push mode: shared secret of the webhook (`secret://`), as a header or an HMAC-SHA256 signature. */
          secret: z.string().min(1).optional(),
          /** Push mode: address the webhook listens on; loopback unless a proxy in front needs more. */
          host: z.string().min(1).default("127.0.0.1"),
          port: z.number().int().min(1).max(65535).default(8787),
        })
        .default({ interval_s: 300, batch: 5, host: "127.0.0.1", port: 8787 }),
    })
    .optional(),
  /** Mobile runner, devices and app binaries (REQ-EXEC-06, REQ-ENV-06, REQ-EVD-03). */
  mobile: MobileSchema.optional(),
  /** Web runner (REQ-EXEC-05, REQ-EVD-06). */
  web: z
    .strictObject({
      /** The browser of web cases: an engine of QAJitsu's Playwright or an installed channel (REQ-EXEC-66/AC1). */
      browser: LocalBrowserSchema.default("chromium"),
      video: z.enum(["retain-on-failure", "always", "off"]).default("retain-on-failure"),
      headless: z.boolean().default(true),
      action_timeout_ms: z.number().int().min(500).max(120_000).default(5_000),
      /** Attribute that `testid:` selectors find, e.g. `data-qa`, `data-test`, `data-cy` (REQ-EXEC-21/AC1). */
      test_id_attribute: z
        .string()
        .regex(/^[a-z][a-z0-9_-]{0,49}$/, "an attribute name such as data-qa")
        .default("data-testid"),
      /**
       * Browser and viewport matrix (REQ-EXEC-13): web cases run in every combination; the first combination is the
       * primary run. Without it web cases run once in `browser` at 1280×800.
       */
      /**
       * The global the application exposes its state on for tests (REQ-EXEC-56/AC2), read by `state.*` checks: an
       * object or a function returning one, e.g. `window.__QA_STATE__ = () => ({ bars: chart.data })`.
       */
      test_state: z
        .string()
        .regex(/^[A-Za-z_$][\w$]{0,60}$/)
        .default("__QA_STATE__"),
      matrix: z
        .strictObject({
          /** Engines, channels (`chrome`, `msedge-beta`), and on a device farm `safari` or `chrome@118` (REQ-EXEC-66). */
          browsers: z
            .array(WebBrowserSchema)
            .min(1)
            // The primary run happens on this machine; a farm-only browser there would be replaced silently.
            .refine((b) => b[0] !== undefined && browserEngine(b[0]) !== undefined, {
              message:
                "the first browser is the primary run on this machine: start with chromium, firefox, webkit or a channel",
            }),
          viewports: z
            .array(
              z.strictObject({
                name: z.string().regex(/^[a-z][a-z0-9-]{0,19}$/),
                width: z.number().int().min(200).max(7680),
                height: z.number().int().min(200).max(4320),
              }),
            )
            .min(1)
            .default([{ name: "desktop", width: 1280, height: 800 }]),
          /**
           * Emulated devices besides the viewports (REQ-EXEC-63/AC1), by Playwright's names (`iPhone 15`, `Pixel 7`):
           * viewport, scale, touch, `isMobile` and user agent. Reports call them emulated, never real devices.
           */
          devices: z
            .array(z.string().regex(/^[A-Za-z0-9][\w .+()-]{1,40}$/, "a device name such as iPhone 15"))
            .max(10)
            .default([]),
        })
        .optional(),
    })
    .default({
      browser: "chromium",
      video: "retain-on-failure",
      headless: true,
      action_timeout_ms: 5_000,
      test_id_attribute: "data-testid",
      test_state: "__QA_STATE__",
    }),
  /** Publishing results to the ticket (REQ-PUB-01..04, REQ-VER-10). */
  publish: z
    .strictObject({
      /** Largest attachment uploaded, in MB; bigger files are listed but not uploaded (REQ-PUB-02/AC3). */
      max_attachment_mb: z.number().positive().max(2048).default(10),
      /** Skip the confirmation preview (CI); recorded in run.json (REQ-VER-10/AC2). */
      auto: z.boolean().default(false),
      /** Hosts Jira may redirect attachment downloads to; fetched without credentials (qj pull). */
      media_hosts: z.array(z.string().regex(/^[a-z0-9.-]+$/)).default(["media.atlassian.com"]),
      /**
       * Object storage for attachments larger than the limit (REQ-PUB-02/AC3): they are uploaded there and the
       * comment links them with a link that expires after `link_hours`. Without it they stay in the run folder.
       */
      oversized: OversizedStoreSchema.optional(),
    })
    .default({ max_attachment_mb: 10, auto: false, media_hosts: ["media.atlassian.com"] }),
  workspace: z
    .strictObject({
      /** Root of run folders; default `<project-home>/runs/`, never the project repository (REQ-WS-01/AC4). */
      root: z.string().min(1).optional(),
      /** Bare mirror cache; default `<project-home>/cache/git/` (REQ-CTX-04/AC1). */
      git_cache: z.string().min(1).optional(),
    })
    .default({}),
  code_hosts: z.record(Alias, CodeHostSchema).default({}),
  /** Repository aliases become folder names under `repos/` in the run folder. */
  repos: z.record(Alias, RepoSchema).default({}),
  change_discovery: z
    .array(z.enum(["jira_dev_panel", "ticket_key_in_branch", "ticket_key_in_title"]))
    .default(["jira_dev_panel", "ticket_key_in_branch", "ticket_key_in_title"]),
  environments: z
    .strictObject({
      default: z.string().optional(),
      version_endpoint: z.string().startsWith("/").optional(),
      allowlist: z.array(z.url()).default([]),
      /** Production hosts are unreachable unless this is set (REQ-ENV-01/AC2, invariant 10). */
      allow_production: z.boolean().default(false),
      /** What a non-interactive run does when the deployed SHA differs from the change (REQ-ENV-02/AC2). */
      on_version_mismatch: z.enum(["fail", "warn"]).default("warn"),
      /** Retries after a failed attempt (REQ-EXEC-08/AC1). */
      retries: z.number().int().min(0).max(3).default(1),
      /** Cases running in parallel (REQ-EXEC-10/AC1). */
      workers: z.number().int().min(1).max(16).default(1),
      /** Whether the environment is ready for the ticket before any case runs (REQ-ENV-13). */
      readiness: ReadinessConfigSchema.optional(),
    })
    .default({ allowlist: [], allow_production: false, on_version_mismatch: "warn", retries: 1, workers: 1 }),
  models: z
    .strictObject({
      /** Model provider definitions referenced as `<alias>/<model>` in `roles` (REQ-LLM-02/AC2). */
      providers: z.record(Alias, ModelProviderSchema).default({}),
      roles: z.record(z.string(), z.string()).default({}),
      /** Per-run token budget; exceeding it stops the run with BLOCKED (REQ-LLM-07/AC2). */
      token_budget: z.number().int().positive().optional(),
      /**
       * Prompt cache duration (REQ-LLM-12/AC2): `auto` chooses from how close together the project's model calls are;
       * `off` sends no cache breakpoints.
       */
      cache_ttl: z.enum(["auto", "5m", "1h", "off"]).default("auto"),
      /** Most input tokens one model call may send (REQ-LLM-12/AC4); larger calls are stopped with the reason. */
      max_input_tokens: z.number().int().positive().optional(),
      /**
       * Summaries by the `summary` model of context that does not fit (REQ-CTX-14/AC5), the last resort after every
       * code reduction: `no-tools` only for a role whose model cannot read handles, `allowed` for every role, `off`
       * never. Summaries are cached by input hash, model and prompt version (REQ-CTX-17/AC2).
       */
      context_summaries: z.enum(["off", "no-tools", "allowed"]).default("no-tools"),
      /**
       * Shares of a call's context budget per source kind (REQ-CTX-14/AC1), e.g. `{ diff: 0.5, knowledge: 0.2 }`: over
       * the budget, a kind over its share is reduced first. Shares a kind does not use go to the others, and a call
       * that fits is sent whole. They add up to at most 1.
       */
      context_shares: z
        .partialRecord(
          z.enum(
            CONTEXT_KINDS.filter((k) => !["role-instructions", "question", "catalogue"].includes(k)) as [
              ContextKind,
              ...ContextKind[],
            ],
          ),
          z.number().gt(0).max(1),
        )
        .refine((shares) => Object.values(shares).reduce((a, b) => a + b, 0) <= 1.000001, {
          message: "context_shares add up to at most 1",
        })
        .optional(),
    })
    .default({ providers: {}, roles: {}, cache_ttl: "auto", context_summaries: "no-tools" }),
  /**
   * How the records a case needs are created and removed (REQ-EXEC-53): per kind through the application's API
   * (`create: { request: "POST /admin/products", as: user:admin }`, `remove: { request: "DELETE /admin/products/{id}" }`)
   * or by the data hook in `.qa/hooks/` for every kind not listed. Every record carries the marker in `marker_field`;
   * `cleanup` removes what crashed runs left, by marker prefix (`{marker}` in its request).
   */
  test_data: z
    .strictObject({
      marker_field: z
        .string()
        .regex(/^[A-Za-z_][\w-]{0,40}$/)
        .default("qa_marker"),
      kinds: z
        .record(
          z.string().regex(/^[a-z][a-z0-9_-]{0,40}$/),
          z.strictObject({
            create: z.strictObject({
              request: z.string().regex(/^POST \/\S*$/, "POST /path"),
              as: z
                .string()
                .regex(/^[a-z][a-z0-9_-]*:[a-z0-9_.-]+$/)
                .optional(),
              /** Path of the new record's id in the response (dotted). */
              id: z.string().min(1).max(100).default("id"),
            }),
            remove: z
              .strictObject({
                request: z.string().regex(/^DELETE \/\S*\{id\}\S*$/, "DELETE /path/{id}"),
                as: z
                  .string()
                  .regex(/^[a-z][a-z0-9_-]*:[a-z0-9_.-]+$/)
                  .optional(),
              })
              .optional(),
          }),
        )
        .default({}),
      cleanup: z
        .strictObject({
          request: z.string().regex(/^DELETE \/\S*\{marker\}\S*$/, "DELETE /path?marker={marker}"),
          as: z
            .string()
            .regex(/^[a-z][a-z0-9_-]*:[a-z0-9_.-]+$/)
            .optional(),
        })
        .optional(),
      /** A script of `.qa/hooks/` for kinds without an API: JSON request on stdin, JSON answer on stdout. */
      hook: HookPath.optional(),
      timeout_s: z.number().int().min(1).max(300).default(30),
    })
    .optional(),
  /**
   * Scripts from `.qa/hooks/` around every run (REQ-GEN-01/AC2): `setup` after the environment is healthy and
   * before the cases (a failure makes every case BLOCKED), `teardown` after the cases (a failure is a warning).
   */
  hooks: z
    .strictObject({
      setup: HookPath.optional(),
      teardown: HookPath.optional(),
      timeout_s: z.number().int().min(1).max(1800).default(120),
    })
    .default({ timeout_s: 120 }),
  /**
   * Passive observations while planned cases run (REQ-EVD-07): computed by code, listed in the report and the Jira
   * comment, never a status. `ignore` drops observations whose text contains one of the strings (a rule id, a URL
   * part, a console message).
   */
  observations: z
    .strictObject({
      console: z.boolean().default(true),
      http_errors: z.boolean().default(true),
      accessibility: z.boolean().default(true),
      ignore: z.array(z.string().min(1)).default([]),
      /** Analysis of the page's traffic (REQ-EVD-09/AC3+AC4). */
      network: z
        .strictObject({
          /**
           * AC3: keep the JSON bodies of the application's responses, masked and at most `max_kb` each, and check
           * them against the API description of the analysed commit. Off by default.
           */
          response_bodies: z
            .strictObject({
              enabled: z.boolean().default(false),
              max_kb: z.number().int().min(1).max(1024).default(64),
            })
            .default({ enabled: false, max_kb: 64 }),
          /** AC4: limits per step; a plan case may set its own `network_budget`. */
          budget: NetworkBudgetSchema.optional(),
        })
        .default({ response_bodies: { enabled: false, max_kb: 64 } }),
    })
    .default({
      console: true,
      http_errors: true,
      accessibility: true,
      ignore: [],
      network: { response_bodies: { enabled: false, max_kb: 64 } },
    }),
  /**
   * Secret managers besides `env` (REQ-CFG-03/AC3). Their own tokens are bootstrap secrets and always come from the
   * `env` provider. References: `secret://vault/<path>#<field>`, `secret://doppler/<NAME>`,
   * `secret://op/<vault>/<item>/<field>`, `secret://aws/<secret-id>[#<json-key>]`, `secret://gcp/<name>[@<version>]`.
   */
  secrets: z
    .strictObject({
      vault: z
        .strictObject({
          address: z.url(),
          mount: z
            .string()
            .regex(/^[\w-]+$/)
            .default("secret"),
          namespace: z
            .string()
            .regex(/^[\w/-]+$/)
            .optional(),
          token: EnvSecretRef,
        })
        .optional(),
      doppler: z
        .strictObject({
          project: z.string().regex(/^[\w-]+$/),
          config: z.string().regex(/^[\w-]+$/),
          token: EnvSecretRef,
        })
        .optional(),
      /** 1Password through the `op` CLI (service account or desktop app sign-in). */
      op: z.strictObject({}).optional(),
      aws: z
        .strictObject({
          region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
          profile: z
            .string()
            .regex(/^[\w.-]+$/)
            .optional(),
        })
        .optional(),
      gcp: z.strictObject({ project: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/) }).optional(),
    })
    .default({}),
  /**
   * Command-line tools an agent may explore (REQ-EXEC-24): each session runs in a throwaway sandbox made from the
   * fixture folder, with its own HOME and only the variables listed here; the trusted parent runs only `command`,
   * with argument arrays and never a shell. `{{sandbox}}` in values becomes the sandbox folder and `{{home}}` the
   * person's real home, only where a value names it (e.g. `DOCKER_CONFIG: { value: "{{home}}/.docker" }`).
   */
  explore: z
    .strictObject({
      cli: z
        .record(
          z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/),
          z.strictObject({
            /** Program and fixed leading arguments, e.g. `[node, ../../packages/cli/dist/bin.js]`; relative paths are from `.qa/`. */
            command: z.array(z.string().min(1)).min(1),
            /** What the tool is, for the agent. */
            description: z.string().max(1000).default(""),
            /** Folder copied into every sandbox (relative to `.qa/`); an empty sandbox when absent. */
            fixture: z.string().min(1).optional(),
            /**
             * Commands run in the sandbox before the session: argument arrays (relative programs from `.qa/`), or
             * `{ command, ok_exit_codes }` when an exit code other than 0 is fine (e.g. `qj init` reporting NOT READY).
             */
            setup: z.array(SandboxCommand).default([]),
            /** Commands run in the sandbox after the session, also after a time-out, before everything left is stopped. */
            teardown: z.array(SandboxCommand).default([]),
            /** Variables the tool gets; nothing else of the person's environment except PATH, LANG and TERM. */
            env: z
              .record(
                z.string().regex(/^[A-Z_][A-Z0-9_]*$/),
                z.union([
                  z.strictObject({ value: z.string().max(2000) }),
                  z.strictObject({ secret: SecretRef }),
                ]),
              )
              .default({}),
            /**
             * Origins the tool may reach through the session's proxy (http or https only); loopback is always allowed.
             * Only tools that honour HTTP(S)_PROXY are held to it.
             */
            allowlist: z.array(z.url({ protocol: /^https?$/ })).default([]),
            timeout_s: z.number().int().min(1).max(3600).default(120),
          }),
        )
        .default({}),
    })
    .default({ cli: {} }),
  /**
   * MCP servers agents may use to explore the application (REQ-EXEC-01): started per stage without a shell, with a
   * minimal environment, outside the run workspace. Only the listed tools are offered, every call goes through the
   * guard (REQ-VER-03/AC3) and exploration never counts as test execution.
   */
  mcp: z
    .strictObject({
      servers: z
        .record(
          z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/),
          z.strictObject({
            /** Command and arguments; `{{allowed_origins}}` becomes the environment allowlist joined by `;`. */
            command: z.array(z.string().min(1)).min(1),
            roles: z
              .array(z.enum(["author"]))
              .min(1)
              .default(["author"]),
            tools: z.array(z.string().regex(/^[\w.-]+$/)).min(1),
            timeout_s: z.number().int().min(1).max(300).default(30),
          }),
        )
        .default({}),
    })
    .default({ servers: {} }),
  /**
   * Message capture for e-mails, SMS gateways and outgoing webhooks (REQ-ENV-08): webhook.site, hosted or
   * self-hosted. Each case gets its own inbox, deleted when the run ends; the host must be on the allowlist.
   */
  messages: z
    .strictObject({
      provider: z.literal("webhook.site").default("webhook.site"),
      base_url: SecureUrl.default("https://webhook.site"),
      email_domain: z
        .string()
        .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)
        .default("email.webhook.site"),
      api_key: SecretRef.optional(),
      /** Default wait for a planned message when the plan gives no `within_s`. */
      timeout_s: z.number().int().min(1).max(3600).default(120),
      poll_ms: z.number().int().min(200).max(60_000).default(2000),
    })
    .optional(),
  /**
   * The project's console for links in Jira comments and notifications (REQ-WEB-17/AC3), e.g. a team console's
   * `https://qa.example.com`; without it comments carry no console link.
   */
  console_url: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * Notifications (REQ-PUB-12, ADR-0022): channels told when something waits for a person or a run ends. A channel's
   * URL is a credential and always a `secret://` reference; its plugin (a notifier) formats and sends core-written
   * messages from an outbox, so a run never waits for one.
   */
  notifications: z
    .strictObject({
      /** The console's address for the links in messages, e.g. `http://127.0.0.1:4173`; without it a message names the path. */
      console_url: z.url({ protocol: /^https?$/ }).optional(),
      channels: z
        .array(
          z.discriminatedUnion("type", [
            z.strictObject({
              ...channelBase,
              type: z.enum(["slack", "teams", "webhook"]),
              url: SecretRef,
            }),
            z
              .strictObject({
                ...channelBase,
                /** E-mail over SMTP through the notify-email plugin (REQ-PUB-12/AC1). */
                type: z.literal("email"),
                /** The SMTP server's host name or address, e.g. `smtp.example.com`. */
                host: z.string().regex(/^[A-Za-z0-9.:[\]-]{1,253}$/),
                port: z.int().min(1).max(65535).default(587),
                /** `starttls` (default) or `tls` encrypt the connection; `none` is only for a server on this machine. */
                security: z.enum(["starttls", "tls", "none"]).default("starttls"),
                username: z.string().min(1).max(200).optional(),
                /** The SMTP password: always a `secret://` reference, never a value. */
                password: SecretRef.optional(),
                from: z.string().regex(MAIL_ADDRESS),
                to: z.array(z.string().regex(MAIL_ADDRESS)).min(1).max(50),
              })
              .refine((c) => (c.username === undefined) === (c.password === undefined), {
                message: "username and password go together",
                path: ["password"],
              })
              .refine((c) => c.security !== "none" || LOOPBACK.test(c.host), {
                message: "security none is only for an SMTP server on this machine",
                path: ["security"],
              }),
          ]),
        )
        .max(20)
        .default([])
        .refine((c) => new Set(c.map((x) => x.name)).size === c.length, "Channel names must be unique"),
    })
    .default({ channels: [] }),
  /**
   * Sources of existing manual test cases linked to tickets (REQ-CTX-08): read by `qj fetch` into
   * `imported/cases.json` and given to the planner as untrusted data it can cite. A source that fails is reported and
   * skipped.
   */
  test_cases: z
    .array(
      z.discriminatedUnion("type", [
        z.strictObject({
          type: z.literal("xray"),
          base_url: SecureUrl.default("https://xray.cloud.getxray.app"),
          client_id: SecretRef,
          client_secret: SecretRef,
          /** JQL with `{ticket}`; default: Test issues linked to the ticket. */
          jql: z.string().includes("{ticket}").max(1000).optional(),
        }),
        z.strictObject({
          type: z.literal("zephyr"),
          base_url: SecureUrl.default("https://api.zephyrscale.smartbear.com/v2"),
          token: SecretRef,
        }),
        z.strictObject({
          type: z.literal("testrail"),
          base_url: SecureUrl,
          user: z.string().min(1),
          token: SecretRef,
          project_id: z.number().int().positive(),
          suite_id: z.number().int().positive().optional(),
        }),
        z.strictObject({
          type: z.literal("file"),
          /** CSV or XLSX, relative to `.qa/`. */
          path: z.string().regex(/\.(csv|xlsx)$/i, "Expected a .csv or .xlsx file"),
        }),
      ]),
    )
    .max(10)
    .default([]),
  /**
   * Run budget (REQ-PLAN-08/AC3): when the time since the run started or the model cost of the run reaches a limit,
   * the remaining cases are NOT_RUN with the reason (cost is checked before writing each spec, time before each case).
   */
  budget: z
    .strictObject({
      max_minutes: z.number().positive().max(1440).optional(),
      max_cost_usd: z.number().positive().optional(),
      /** Limits of one version of a ticket's content, over all its runs (REQ-FLOW-06/AC1+AC4). */
      ticket: BudgetLimitsSchema.optional(),
      /** Limits of the project in a calendar month (REQ-FLOW-06/AC1). */
      month: BudgetLimitsSchema.optional(),
      /** The time zone of the calendar month, an IANA name (REQ-FLOW-06/AC3). */
      time_zone: z
        .string()
        .refine((tz) => {
          try {
            new Intl.DateTimeFormat("en-US", { timeZone: tz });
            return true;
          } catch {
            return false;
          }
        }, "Expected an IANA time zone, e.g. Europe/Warsaw")
        .default("UTC"),
    })
    .default({ time_zone: "UTC" }),
  /**
   * How much of the application's code QAJitsu may read (REQ-CTX-10): `full` checks out the repositories at the
   * change, `metadata` keeps only the PR/MR title, description and the list of changed files, `none` reads nothing
   * from the code hosts. The tests repository (`role: tests`) is QA's own and is fetched in every mode.
   */
  code: z
    .strictObject({ access: z.enum(["full", "metadata", "none"]).default("full") })
    .default({ access: "full" }),
  /**
   * GO / NO-GO policy (REQ-PUB-10/AC3): statuses of medium and low priority cases that do not stand in the way of GO.
   * Must-have (high priority) cases are never tolerated; the version is recorded in every report.
   */
  decision: z
    .strictObject({
      version: z.string().min(1).max(40).default("1"),
      tolerate: z
        .strictObject({
          medium: z.array(z.enum(TEST_STATUSES).exclude(["PASSED"])).default([]),
          low: z.array(z.enum(TEST_STATUSES).exclude(["PASSED"])).default([]),
        })
        .default({ medium: [], low: [] }),
    })
    .default({ version: "1", tolerate: { medium: [], low: [] } }),
  /**
   * The ticket readiness gate (REQ-PLAN-13): extra risk rules over the changed paths, and when its result is posted to
   * the ticket (`always`, only when the ticket is not READY, or `never`).
   */
  readiness: z
    .strictObject({
      risk_rules: z
        .array(
          z.strictObject({
            pattern: z.string().min(1).max(500),
            level: z.enum(["low", "medium", "high"]),
            reason: z.string().min(1).max(200),
          }),
        )
        .default([]),
      comment: z.enum(["always", "not_ready", "never"]).default("always"),
    })
    .default({ risk_rules: [], comment: "always" }),
  /**
   * Time budget per pipeline stage in seconds (REQ-NFR-11/AC3): a stage that takes longer is a warning with the
   * measured time; it never changes a test status.
   */
  timing: z
    .strictObject({
      budgets_s: z.record(z.string(), z.number().int().positive()).default({}),
    })
    .default({ budgets_s: {} }),
  /**
   * Human review of generated specs (REQ-VER-24): a person reads each spec next to its planned steps before it runs,
   * for the project's first `first_runs` executed runs, or always. Off by default; `qj run --review-specs` turns it
   * on for one run.
   */
  spec_review: z
    .strictObject({
      first_runs: z.number().int().min(0).default(0),
      always: z.boolean().default(false),
    })
    .default({ first_runs: 0, always: false }),
  /**
   * Write-once storage of evidence and certificates (REQ-VER-19): after a run is certified, its audit export and
   * certificate go to S3 Object Lock (AWS, MinIO and other S3-compatible storage) locked for `retention_days`. The
   * certificate states where and until when; runs locked there are never cleaned up locally before that date.
   */
  archive: z
    .strictObject({
      type: z.literal("s3"),
      endpoint: z.url().refine((u) => /^https?:\/\//.test(u), "http(s) URL"),
      region: z.string().min(1).default("us-east-1"),
      bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, "S3 bucket name"),
      /** Key prefix; each run goes to `<prefix><TICKET>/<run id>/`. */
      prefix: z
        .string()
        .regex(/^([A-Za-z0-9_.-]+\/)*$/, "Path segments ending with /")
        .default("qajitsu/"),
      /** Path-style addressing, as MinIO needs. */
      path_style: z.boolean().default(false),
      access_key_id: SecretRef,
      secret_access_key: SecretRef,
      session_token: SecretRef.optional(),
      /** `compliance`: nobody can delete before the date; `governance`: only with a special permission. */
      mode: z.enum(["compliance", "governance"]).default("compliance"),
      retention_days: z.number().int().min(1).max(36_500),
    })
    .optional(),
  /**
   * Signed test certificates (REQ-VER-15): with `signing_key` (an Ed25519 private key in PEM, or its base64, from the
   * secret provider) every published run gets a certificate over its audit trail. Public keys that verify them live
   * in `.qa/keys/*.pub`, old ones stay there after a rotation. With `required`, a run whose audit trail has gaps is
   * not published.
   */
  certificate: z
    .strictObject({
      signing_key: SecretRef.optional(),
      required: z.boolean().default(false),
      /**
       * Trusted timestamps (REQ-VER-17): the RFC 3161 time-stamping authority that stamps every certificate. Only the
       * hash of the signed statement is sent. `qualified` marks a qualified trust service provider under eIDAS; its CA
       * certificates go to `.qa/keys/tsa/`.
       */
      timestamp: z
        .strictObject({
          url: z.url().refine((u) => /^https?:\/\//.test(u), "http(s) URL"),
          qualified: z.boolean().default(false),
          timeout_s: z.number().int().min(1).max(120).default(20),
        })
        .optional(),
    })
    .default({ required: false }),
  /**
   * Visual regression (REQ-EXEC-12): baselines live in `.qa/baselines/`; `threshold` is the default share of differing
   * pixels that still passes, `color_threshold` the per-pixel sensitivity (0 exact, 1 anything).
   */
  visual: z
    .strictObject({
      threshold: z.number().min(0).max(1).default(0.001),
      color_threshold: z.number().min(0).max(1).default(0.1),
    })
    .default({ threshold: 0.001, color_threshold: 0.1 }),
  /**
   * Locales cases can run in (REQ-EXEC-14/AC1): the browser gets the locale and time zone, API calls an
   * `Accept-Language` header. A case lists the ones it runs in (`locales` in the plan).
   */
  locales: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z]{2,3}(-[A-Z][A-Za-z]{1,3})?$/, "Locale like pl-PL"),
        timezone: z.string().regex(/^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)*$/, "IANA time zone like Europe/Warsaw"),
      }),
    )
    .default([]),
  /** Manual steps (REQ-EXEC-11): how long the run waits for a person's answer per step. */
  manual: z
    .strictObject({ timeout_s: z.number().int().min(1).max(86_400).default(900) })
    .default({ timeout_s: 900 }),
  /**
   * The project's knowledge base (REQ-KNOW-01, REQ-KNOW-07, REQ-KNOW-08, ADR-0007): documents added with
   * `qj knowledge add`, searchable by the analyst and planner. Documentation that fits `full_context_tokens` is used
   * without embeddings; above it retrieval is hybrid (vectors plus keywords) with `embedding`.
   */
  knowledge: z
    .strictObject({
      /** `<provider>/<model>` of the embedding model through `models.providers`; a local Ollama model by default. */
      embedding: z
        .string()
        .regex(/^[\w.-]+\/.+$/)
        .default("ollama/nomic-embed-text"),
      store: z.enum(["lancedb", "chroma"]).default("lancedb"),
      /**
       * Confluence for `qj knowledge add confluence:<SPACE>` (REQ-KNOW-12/AC1). On Jira Cloud it defaults to
       * `<jira.base_url>/wiki` with the Jira e-mail and token; Data Center needs its own `base_url` and token.
       */
      confluence: z
        .strictObject({
          base_url: SecureUrl.optional(),
          type: z.enum(["cloud", "datacenter"]).optional(),
          email: SecretRef.optional(),
          token: SecretRef.optional(),
        })
        .optional(),
      /** A shared Chroma server (REQ-KNOW-08/AC3); URL and token are secret:// references. */
      chroma: z.strictObject({ url: SecretRef, token: SecretRef.optional() }).optional(),
      /** Documentation up to this size (about 4 characters per token) is used in full, without embeddings. */
      full_context_tokens: z.number().int().min(0).max(1_000_000).default(20_000),
      /** Chunks from which approximate vector and full-text indexes are built (REQ-KNOW-01/AC4). */
      index_threshold: z.number().int().min(256).default(50_000),
      /** Chunks of files older than this are marked as possibly outdated in plans (REQ-KNOW-10/AC1). */
      max_age_days: z.number().int().positive().optional(),
      /** Sync registered sources before every `qj plan` (REQ-KNOW-04/AC3). */
      auto_sync: z.boolean().default(false),
    })
    .default({
      embedding: "ollama/nomic-embed-text",
      store: "lancedb",
      full_context_tokens: 20_000,
      index_threshold: 50_000,
      auto_sync: false,
    }),
  /**
   * How the cases of a run are executed (REQ-EXEC-19, REQ-ENV-09): API, web and mobile lanes run at the same time,
   * each with its own number of cases at once; `sequential` runs one case at a time in plan order.
   */
  execution: z
    .strictObject({
      sequential: z.boolean().default(false),
      /** Cases at once per lane; default `environments.workers`. Mobile runs one case at a time per device. */
      workers: z
        .strictObject({
          api: z.number().int().min(1).max(16).optional(),
          web: z.number().int().min(1).max(16).optional(),
        })
        .default({}),
      /** Browser and viewport combinations of `web.matrix` running at the same time. */
      web_combinations: z.number().int().min(1).max(8).default(1),
      /** How long a case waits for a free pool account before it is BLOCKED. */
      account_wait_s: z.number().int().min(0).max(3600).default(300),
      /** A shared environment's limits (REQ-EXEC-54): request rate per host, cases at once, waiting out 429/503. */
      rate_limit: RateLimitConfigSchema.optional(),
    })
    .default({ sequential: false, workers: {}, web_combinations: 1, account_wait_s: 300 }),
  test_types: z
    .array(z.enum(["api", "web", "mobile"]))
    .min(1)
    .default(["api"]),
});

/** Parsed and defaulted project configuration. */
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

/** Cases at once per lane of a run (REQ-EXEC-19): one everywhere when sequential. */
export function laneWorkers(
  config: ProjectConfig,
  options: { readonly sequential?: boolean } = {},
): { api: number; web: number; webCombinations: number; sequential: boolean } {
  const sequential = options.sequential === true || config.execution.sequential;
  if (sequential) return { api: 1, web: 1, webCombinations: 1, sequential };
  const fallback = config.environments.workers;
  return {
    api: config.execution.workers.api ?? fallback,
    web: config.execution.workers.web ?? fallback,
    webCombinations: config.execution.web_combinations,
    sequential,
  };
}

/**
 * Validates raw project configuration (already parsed from YAML).
 *
 * @param raw - Untrusted configuration object.
 * @param source - Where it came from, for error messages.
 * @returns The validated configuration with defaults applied.
 * @throws {ConfigError} `CONFIG_INVALID` with every problem listed in `context.issues`.
 * @example
 * const config = parseProjectConfig(yaml.parse(text), ".qa/qa.project.yaml");
 */
export function parseProjectConfig(raw: unknown, source = ".qa/qa.project.yaml"): ProjectConfig {
  const result = ProjectConfigSchema.safeParse(raw);
  if (result.success) {
    const build = result.data.build;
    const buildIssues: string[] = [];
    if (build) {
      if (!(build.repo in result.data.repos))
        buildIssues.push(`build.repo: unknown repository '${build.repo}'`);
      if (!(build.base_service in result.data.services))
        buildIssues.push(`build.base_service: unknown service '${build.base_service}'`);
      if (
        Object.values(result.data.services).some((s) => s.kind === "compose") &&
        build.compose_file === undefined
      ) {
        buildIssues.push("build.compose_file: required when a service has kind: compose");
      }
    }
    // REQ-EXEC-20: one way to describe the devices, each with its own name.
    const mobile = result.data.mobile;
    if (mobile?.android?.emulators) {
      if (mobile.android.emulator)
        buildIssues.push(
          "mobile.android: use emulators (several devices) or emulator (one profile), not both",
        );
      if (mobile.devices > 1)
        buildIssues.push(
          "mobile.devices: does not apply with mobile.android.emulators; list one profile per device",
        );
    }
    if (mobile?.ios?.farm?.devices && mobile.devices > 1)
      buildIssues.push(
        "mobile.devices: does not apply with mobile.ios.farm.devices; list one entry per device",
      );
    const names = [
      ...(mobile?.android?.emulators ?? []).map((e) => e.name),
      ...(mobile?.ios?.farm?.devices ?? []).map((d) => d.name),
    ];
    for (const name of new Set(names.filter((n, i) => names.indexOf(n) !== i)))
      buildIssues.push(`mobile: device name '${name}' is used twice`);
    const providers = result.data.models.providers;
    const missingHosts = [
      ...buildIssues,
      ...Object.entries(result.data.repos)
        .filter(([, repo]) => !(repo.host in result.data.code_hosts))
        .map(([alias, repo]) => `repos.${alias}.host: unknown code host '${repo.host}'`),
      ...(Object.keys(providers).length === 0
        ? []
        : Object.entries(result.data.models.roles)
            .filter(([, ref]) => !((ref.split("/")[0] ?? "") in providers))
            .map(([role, ref]) => `models.roles.${role}: unknown provider in '${ref}'`)),
    ];
    if (missingHosts.length === 0) return result.data;
    throw invalidConfig(source, missingHosts);
  }
  throw invalidConfig(
    source,
    result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
  );
}

/**
 * The error of an invalid configuration: every problem is in the message, so every command shows them, and in
 * `context.issues` for code.
 */
function invalidConfig(source: string, issues: readonly string[]): ConfigError {
  return new ConfigError(
    "CONFIG_INVALID",
    `Invalid configuration in ${source}:\n${issues.map((i) => `  - ${i}`).join("\n")}`,
    { source, issues: [...issues] },
  );
}

/** One browser and viewport combination of the web matrix (REQ-EXEC-13). */
export interface WebCombination {
  /** `<browser>-<viewport>`, e.g. `firefox-mobile`; names result and evidence folders. */
  readonly id: string;
  readonly browser: WebBrowser;
  readonly viewport: { readonly name: string; readonly width: number; readonly height: number };
  /** The emulated device of the combination (REQ-EXEC-63/AC1); its viewport comes from the device. */
  readonly device?: string | undefined;
}

/**
 * The web combinations of a project, primary first (REQ-EXEC-13/AC1): every browser × viewport of `web.matrix`, or
 * the single `web.browser` at 1280×800.
 */
export function webCombinations(web: ProjectConfig["web"]): WebCombination[] {
  const viewports = web.matrix?.viewports ?? [{ name: "desktop", width: 1280, height: 800 }];
  const slug = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  return (web.matrix?.browsers ?? [web.browser]).flatMap((browser) => [
    // `chrome@118` names its folder `chrome-118-desktop`.
    ...viewports.map((viewport) => ({
      id: `${browser.replace("@", "-")}-${viewport.name}`,
      browser,
      viewport,
    })),
    // REQ-EXEC-63/AC1: `chromium-iphone-15`; the viewport is the device's own.
    ...(web.matrix?.devices ?? []).map((device) => ({
      id: `${browser.replace("@", "-")}-${slug(device)}`,
      browser,
      viewport: { name: slug(device), width: 0, height: 0 },
      device,
    })),
  ]);
}
