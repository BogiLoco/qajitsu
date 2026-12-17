import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, open, readFile, realpath } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, isAbsolute, join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  ConfigError,
  fileSpendLedger,
  SPEND_LEDGER_FILE,
  type SpendEntry,
  JobCommandSchema,
  JobIdSchema,
  type JobRecord,
  RunIdSchema,
  ProjectSlugSchema,
  TicketKeySchema,
  jobPaths,
  qajitsuHome,
  projectPaths,
  readHolder,
  readRunIndex,
} from "@qajitsu/core";
import { writeCancelRequest } from "../commands/cancel-request.js";
import {
  consolePlan,
  consoleProjects,
  consoleRun,
  consoleRuns,
  consoleTickets,
  type ConsoleProject,
} from "./data.js";
import {
  esc,
  notFoundPage,
  page,
  planPage,
  projectSwitcher,
  projectsPage,
  runPage,
  runsPage,
  ticketsPage,
} from "./pages.js";
import { projectOverview } from "./overview.js";
import { actionPage, reviewPage } from "./pages-review.js";
import { consolePlanReview } from "./review.js";
import {
  consumeSigninToken,
  removeConsoleInfo,
  SIGNIN_NEXT,
  writeConsoleInfo,
  type ConsoleInfo,
} from "./signin.js";
import {
  listJobs,
  processStartOf,
  scanEndedJobLog,
  setupPlanHash,
  startJob,
  type ConsoleJob,
  type JobSpawn,
  type ProcessStart,
} from "./jobs.js";
import { healthForms, jobForms, jobPage, jobTray, manualSection } from "./pages-jobs.js";
import { baselineImage, runBaselines } from "./baselines.js";
import {
  approverJob,
  atLeast,
  requiredRole,
  roleFor,
  type OidcClient,
  type PendingSignin,
  type TeamConfig,
  type TeamRole,
  type TeamUser,
} from "./team.js";
import { baselinesPage } from "./pages-baselines.js";
import { stagesSection } from "./pages-stages.js";
import { ticketStages } from "./stages.js";
import { LIVE_JS, liveProgress, liveScreenshot } from "./live.js";
import { livePage } from "./pages-live.js";
import { projectMaskers } from "./project-masker.js";
import { checkNewProject, detectNewProject } from "./add-project.js";
import { detectedProjectPage, newProjectPage } from "./pages-add-project.js";
import { secretsPage } from "./pages-secrets.js";
import { settingsPage, settingsPreviewPage } from "./pages-settings.js";
import { environmentsPage } from "./pages-environments.js";
import { localEnvJobs } from "./local-env.js";
import { agentActivity, readRunEvents } from "./agent-activity.js";
import { agentActivityPage } from "./pages-agent-activity.js";
import { exploreLive, exploreSessions, sessionScreenshot } from "./explore.js";
import { exploreSessionPage, exploreSessionsPage } from "./pages-explore.js";
import {
  costCsv,
  costReport,
  costTable,
  costTrend,
  readRunTags,
  releaseCost,
  ticketCost,
  type CostCompare,
  type CostPeriod,
  type CostRelease,
} from "./cost.js";
import { readReleaseTickets } from "../commands/release.js";
import { costPage, ticketCostPage } from "./pages-cost.js";
import { renderSheetXlsx } from "@qajitsu/report";
import { maskStrings } from "./live.js";
import {
  checkEnvironment,
  ticketChange,
  projectOf,
  originOf,
  profileFile,
  profileProblems,
  projectEnvironments,
  type EnvironmentCheck,
} from "./environments.js";
import {
  applySection,
  lineDiff,
  readSettings,
  sectionMasked,
  secretLikeValues,
  settingsFile,
  textHash,
  validateSettings,
  wideningNotes,
  writeSettings,
} from "./settings.js";
import { projectSecrets, replaceEnvSecret } from "./secrets.js";
import { filterLog, readRunLog, runLogFiles } from "./logs.js";
import { logsPage } from "./pages-logs.js";
import { writeControlFile } from "../commands/cancel-request.js";
import { readStepControl } from "../commands/step-control.js";
import { acceptableAnswer, readQuestion, writeReply } from "./questions.js";
import { openPrivateFile } from "../private-file.js";

/** Folders of a run the console serves files from; the journal, `env/`, `repos/` and `checks/` never are. */
const SERVED = ["report", "evidence"] as const;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".har": "application/json",
  ".log": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".csv": "text/csv",
  ".xml": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
};

/** Console pages run no script and load nothing from elsewhere. */
const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  // same-origin, not no-referrer: under no-referrer a browser sends "Origin: null" with the console's own forms, which
  // the Origin check refuses (dogfood C4); nothing is still sent to another site.
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
};
/**
 * The live view's page (ADR-0020 decision 6): the same policy plus one script from the console's own origin and its
 * event stream; still no inline script, no other origin, no framing and no eval.
 */
const LIVE_PAGE_HEADERS = {
  ...PAGE_HEADERS,
  "content-security-policy":
    "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
/** How often the live stream sends the progress of a run. */
const LIVE_INTERVAL_MS = 1_000;
/** The most live streams open at once: each reads the run's journal every second. */
const MAX_LIVE_STREAMS = 20;
/**
 * Run files (a report, a page the application under test returned) are shown in a sandbox: no script, no access to the
 * console's origin or cookie, and no other page can frame them.
 */
const FILE_POLICY =
  "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; frame-ancestors 'none'";
/** How long a sign-in lasts. */
const SESSION_S = 12 * 3600;
/** The registered projects are read again at most this often. */
const PROJECTS_TTL_MS = 5_000;

/** The run an action is about. */

/** Whether a path, relative to a folder, exists and resolves (links followed) inside that folder. */
async function insideFolder(folder: string, relative: string): Promise<boolean> {
  if (relative === "" || isAbsolute(relative)) return false;
  const root = await realpath(folder).catch(() => undefined);
  const real = await realpath(join(folder, relative)).catch(() => undefined);
  return root !== undefined && real?.startsWith(`${root}${sep}`) === true;
}

/** Where a team sign-in may return: the home page or a page of a project, never another site or a scheme. */
const TEAM_NEXT = /^\/(p\/[\w%.~-]+(\/[\w%.~-]+)*)?$/;

/** The commands a ticket's page starts as jobs (REQ-WEB-12, REQ-WEB-14, REQ-WEB-15). */
const TICKET_COMMANDS: readonly string[] = [
  "fetch",
  "plan",
  "run",
  "resume",
  "publish",
  "bug",
  "explore",
  "promote",
  "feedback",
  "note",
  "verify-report",
  "reproduce",
  "export",
  "baseline",
  "env",
];

/** The commands a project's page starts as jobs (REQ-WEB-13, REQ-WEB-15/AC1). */
const PROJECT_COMMANDS: readonly string[] = ["doctor", "setup", "regression", "release", "map", "knowledge"];
export interface ActionTarget {
  readonly slug: string;
  readonly ticket: string;
  readonly runId: string;
  /** The person who takes the action in a team console (REQ-WEB-17/AC2); else the one who started the console. */
  readonly user?: string;
}

/** What an action did, as the matching CLI command printed it. */
export interface ActionResult {
  readonly ok: boolean;
  readonly output: string;
}

/** What the console's buttons do (REQ-WEB-01/AC3): the same code as the CLI commands, with their rules. */
export interface ConsoleActions {
  /** What code cannot check or asks a person to confirm in a plan version, shown before its approve button. */
  readonly flags?: (target: ActionTarget, version: number) => Promise<readonly string[]>;
  readonly approve: (
    target: ActionTarget,
    options: {
      readonly version: number;
      readonly confirmUncovered: boolean;
      readonly confirmPlaceholders: boolean;
      readonly confirmOpenQuestions: boolean;
    },
  ) => Promise<ActionResult>;
  readonly revise: (target: ActionTarget, instruction: string) => Promise<ActionResult>;
  readonly edit: (target: ActionTarget, planYaml: string) => Promise<ActionResult>;
  /** `qj answer`: a person's outcome of a manual step the run waits for (REQ-WEB-12/AC6, REQ-EXEC-11). */
  readonly answer?: (
    target: ActionTarget,
    step: {
      readonly caseId: string;
      readonly stepId: string;
      readonly outcome: "passed" | "failed";
      readonly note?: string | undefined;
    },
  ) => Promise<ActionResult>;
}

/** The largest form an action takes (an edited plan). */
const MAX_FORM_BYTES = 512 * 1024;

/** Where the console is and how to stop it. */
export interface ConsoleServer {
  /** The address to open, with the one-time token that signs the browser in. */
  readonly url: string;
  /** The port it listens on. */
  readonly port: number;
  readonly close: () => Promise<void>;
}

/** Compares two secrets in constant time, whatever their lengths. */
const same = (a: string, b: string): boolean =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/**
 * The local web console (REQ-WEB-01, ADR-0019): projects, tickets, runs, plans, reports and evidence, read from the
 * files the CLI writes; it computes no status of its own (AC2). Only the person who started it gets in (AC4):
 * - it listens on 127.0.0.1 and answers only requests that name that address (no DNS rebinding);
 * - everything lives under a random path, so its cookie is never sent to another server on 127.0.0.1;
 * - the printed address carries a token that signs in one browser once; the session cookie is another random value,
 *   HttpOnly and SameSite=Strict, scoped to that path and named after the port.
 *
 * @param options - The environment and the user's home (to find the QAJitsu home) and the port (0: a free one).
 */
export async function startConsole(options: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly userHome: string;
  readonly port?: number;
  /** The sign-in token; random by default (tests pass one). */
  readonly token?: string;
  /** REQ-WEB-06/AC2: how often a watched Environments page re-checks (30 s; tests shorten it). */
  readonly envWatchMs?: number;
  /** What the buttons do (REQ-WEB-01/AC3); without them the console only reads. */
  readonly actions?: ConsoleActions;
  /** The clock, for one-time sign-in links (replaced in tests). */
  readonly now?: () => Date;
  /**
   * Starting work as jobs (REQ-WEB-12, ADR-0020): who starts it and the machine's limit; the spawn, the process start
   * times and the CLI's entry point are replaced in tests. Without it the console starts nothing.
   */
  readonly jobs?: {
    readonly user: string;
    readonly maxJobs?: number;
    readonly spawn?: JobSpawn;
    readonly processStart?: (pid: number) => ProcessStart | Promise<ProcessStart>;
    readonly binPath?: string;
    /** Signals a process group (replaced in tests). */
    readonly kill?: (pid: number, signal: NodeJS.Signals) => void;
    /** How long a cancelled run or explore may take to stop before SIGTERM (60 s), then SIGKILL (15 s later). */
    readonly cancelGraceMs?: number;
    /** How often a restart looks whether the stopped environment has ended (1 s). */
    readonly restartPollMs?: number;
  };
  /** Whether git ignores a project's `.env.local` before a secret is written to it (replaced in tests). */
  readonly secretsGitIgnored?: (projectDir: string) => Promise<boolean | undefined>;
  /** The fetch "Check now" uses for an environment's health and version paths (replaced in tests). */
  readonly envFetch?: typeof globalThis.fetch;
  /**
   * A team console (REQ-WEB-17, ADR-0023): sign-in through OIDC, roles per project, the base path and host of
   * `public_url`. Without it the console is the local one of ADR-0019.
   */
  readonly team?: { readonly config: TeamConfig; readonly oidc: OidcClient };
}): Promise<ConsoleServer> {
  const qjHome = qajitsuHome(options.env, options.userHome);
  const now = options.now ?? (() => new Date());
  /** This console, as console.json names it; links are made for it alone (ADR-0020). */
  const self: { info?: ConsoleInfo } = {};
  let signinToken: string | undefined = options.token ?? randomBytes(24).toString("base64url");
  /** Session id → the form token of that session (REQ-WEB-01/AC3: changing actions need it). */
  const sessions = new Map<string, string>();
  /** Team console: session id → the person and when the session ends (REQ-WEB-17/AC1). */
  const people = new Map<string, { readonly user: TeamUser; readonly until: number }>();
  /** Team console: sign-ins waiting for the provider, by state; ten minutes each. */
  const pendingSignins = new Map<string, PendingSignin>();
  const team = options.team;
  const publicUrl = team === undefined ? undefined : new URL(team.config.public_url);
  const prefix =
    publicUrl === undefined
      ? `/${randomBytes(12).toString("base64url")}`
      : publicUrl.pathname.replace(/\/+$/, "");
  /** The person of the request being served, in a team console. */
  const current = new AsyncLocalStorage<TeamUser>();
  /** Who an action is recorded as: the signed-in person, else the person who started the console. */
  const who = (): string => {
    const person = current.getStore();
    if (person !== undefined) return person.name;
    // A team console records actions only for a signed-in person: code outside a request acts for nobody.
    if (team !== undefined)
      throw new ConfigError("TEAM_NO_PERSON", "No signed-in person for this action.", {});
    return options.jobs?.user ?? "unknown";
  };
  let hosts: readonly string[] = [];
  let cookieName = "qj_console";
  const signedIn = (req: IncomingMessage): boolean => {
    const id = (req.headers.cookie ?? "")
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${cookieName}=`))
      ?.slice(cookieName.length + 1);
    if (id === undefined) return false;
    const found = [...sessions.keys()].find((s) => same(s, id));
    if (found === undefined) return false;
    if (team === undefined) return true;
    const person = people.get(found);
    if (person === undefined || person.until < Date.now()) {
      sessions.delete(found);
      people.delete(found);
      return false;
    }
    return true;
  };
  /** The person of a request's session in a team console. */
  const personOf = (req: IncomingMessage): TeamUser | undefined => {
    const id = (req.headers.cookie ?? "")
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${cookieName}=`))
      ?.slice(cookieName.length + 1);
    const found = id === undefined ? undefined : [...sessions.keys()].find((s) => same(s, id));
    return found === undefined ? undefined : people.get(found)?.user;
  };
  /** A person's role in a project; everyone is admin in the local console. */
  const roleIn = (slug: string): TeamRole | undefined => {
    if (team === undefined) return "admin";
    // Outside a signed-in request (a timer, a loop) a team console grants nothing.
    const person = current.getStore();
    return person === undefined ? undefined : roleFor(team.config, person, slug);
  };
  const csrfOf = (req: IncomingMessage): string | undefined => {
    const id = (req.headers.cookie ?? "")
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${cookieName}=`))
      ?.slice(cookieName.length + 1);
    const found = [...sessions.entries()].find(([s]) => id !== undefined && same(s, id));
    return found?.[1];
  };
  // Every link of a page is written from the root by code; the console's pages live under its random path.
  /** The jobs of every project, read again at most every two seconds (each one asks `ps`). */
  let jobsCache: { readonly at: number; readonly list: Promise<ConsoleJob[]> } | undefined;
  const jobs = (): Promise<ConsoleJob[]> => {
    if (jobsCache === undefined || Date.now() - jobsCache.at > 2_000)
      jobsCache = {
        at: Date.now(),
        list: listJobs(qjHome, now, options.jobs?.processStart ?? processStartOf).catch(() => []),
      };
    return jobsCache.list;
  };
  /** The tray shown under every page's header, kept per request (REQ-WEB-12/AC2): people see only their projects. */
  const trayStore = new AsyncLocalStorage<{ value: string }>();
  const setTray = (value: string): void => {
    const store = trayStore.getStore();
    if (store !== undefined) store.value = value;
  };
  const send = (res: ServerResponse, status: number, html: string, headers = PAGE_HEADERS): void => {
    res.writeHead(status, headers);
    res.end(
      html
        .replace("</header>", `</header>${trayStore.getStore()?.value ?? ""}`)
        .replaceAll('href="/', `href="${prefix}/`)
        .replaceAll('action="/', `action="${prefix}/`)
        .replaceAll(' src="/', ` src="${prefix}/`)
        .replaceAll('data-src="/', `data-src="${prefix}/`)
        .replaceAll('data-frame="/', `data-frame="${prefix}/`)
        .replaceAll('data-events="/', `data-events="${prefix}/`),
    );
  };
  // REQ-WEB-05/AC5: live streams only read; they end with the console, and a finished run is computed once.
  const streams = new Set<NodeJS.Timeout>();
  const finals = new Map<string, ReadonlyMap<string, string>>();
  // REQ-WEB-05/AC4: what the console shows of a project is masked with its own secret values too (env and .env.local).
  const maskFor = projectMaskers(options.env, options.userHome);
  const liveOf = async (root: string, slug: string, ticket: string, runId: string) =>
    liveProgress(
      options.env,
      options.userHome,
      { root, slug, ticket, runId },
      now().getTime(),
      finals,
      await maskFor(slug),
    );
  let projects: { readonly at: number; readonly list: Promise<ConsoleProject[]> } | undefined;
  /** The `.qa/` folder of a registered project whose configuration loads. */
  const projectQaDir = async (slug: string): Promise<string | undefined> => {
    if ((await projectRoot(slug)) === undefined) return undefined;
    return (await projects?.list)?.find((p) => p.slug === slug)?.qaDir;
  };

  const projectRoot = async (slug: string): Promise<string | undefined> => {
    const lookup = async (): Promise<string | undefined> => {
      if (projects === undefined || Date.now() - projects.at > PROJECTS_TTL_MS)
        projects = { at: Date.now(), list: consoleProjects(options.env, options.userHome) };
      return (await projects.list).find((p) => p.slug === slug)?.runsRoot;
    };
    const found = await lookup();
    if (found !== undefined || !ProjectSlugSchema.safeParse(slug).success) return found;
    // A project registered since the list was read (qj init from the console or a terminal) is found at once.
    projects = undefined;
    return lookup();
  };

  /**
   * Serves one file of a run's `report/` or `evidence/`: the folder must be a real folder inside the run (not a link),
   * the file must resolve inside it, and it is opened without following a link and checked on the handle.
   */
  const serveFile = async (
    res: ServerResponse,
    head: boolean,
    runDir: string,
    rest: readonly string[],
  ): Promise<boolean> => {
    const [top = "", ...inner] = rest;
    if (
      !(SERVED as readonly string[]).includes(top) ||
      inner.length === 0 ||
      inner.some((s) => s === ".." || s === "." || s === "" || s.includes("/") || s.includes("\\"))
    )
      return false;
    const runReal = await realpath(runDir).catch(() => undefined);
    const folder = await lstat(join(runDir, top)).catch(() => undefined);
    if (runReal === undefined || !folder?.isDirectory()) return false;
    const root = await realpath(join(runDir, top)).catch(() => undefined);
    if (!root?.startsWith(`${runReal}${sep}`)) return false;
    const real = await realpath(join(root, ...inner)).catch(() => undefined);
    if (!real?.startsWith(`${root}${sep}`)) return false;
    const handle = await open(
      real,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    ).catch(() => undefined);
    if (!handle) return false;
    const info = await handle.stat().catch(() => undefined);
    if (!info?.isFile()) {
      await handle.close();
      return false;
    }
    res.writeHead(200, {
      "content-type": TYPES[extname(real).toLowerCase()] ?? "application/octet-stream",
      "content-length": String(info.size),
      "content-security-policy": FILE_POLICY,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    });
    if (head) {
      await handle.close();
      res.end();
      return true;
    }
    // A file that cannot be read any more ends this answer, never the console.
    await pipeline(handle.createReadStream(), res).catch(() => {
      res.destroy();
    });
    return true;
  };

  /** Starts a job from a ticket's form; a refusal is shown with its reason and starts nothing (REQ-WEB-12/AC1–AC3). */
  const startFromForm = async (
    res: ServerResponse,
    slug: string,
    ticket: string,
    form: URLSearchParams,
  ): Promise<void> => {
    const root = await projectRoot(slug);
    const command = JobCommandSchema.safeParse(form.get("command"));
    const back = `/p/${encodeURIComponent(slug)}/t/${encodeURIComponent(ticket)}`;
    if (options.jobs === undefined || root === undefined || !TicketKeySchema.safeParse(ticket).success) {
      send(res, 404, notFoundPage("Not found."));
      return;
    }
    if (!command.success || !TICKET_COMMANDS.includes(command.data)) {
      send(res, 400, actionPage("Start", back, false, `Choose ${TICKET_COMMANDS.join(", ")}.`));
      return;
    }
    const value = (name: string): string | undefined => {
      const v = form.get(name)?.trim();
      return v === undefined || v === "" ? undefined : v;
    };
    const run = value("run");
    const result = await startJob({
      qjHome,
      slug,
      command: command.data,
      form: {
        ticket,
        run,
        env: value("env"),
        ref: value("ref"),
        pr: value("pr"),
        cases: value("cases"),
        goal: value("goal"),
        timeBox: value("timeBox"),
        variant: value("variant"),
        session: value("session"),
        observation: value("observation"),
        caseId: value("caseId"),
        kind: value("kind"),
        escaped: value("escaped"),
        note: value("note"),
        baselineKey: value("baselineKey"),
      },
      ...(run !== undefined && RunIdSchema.safeParse(run).success ? { runDir: join(root, ticket, run) } : {}),
      user: who(),
      env: options.env,
      cwd: options.userHome,
      now,
      random: Math.random,
      ...(options.jobs.maxJobs === undefined ? {} : { maxJobs: options.jobs.maxJobs }),
      ...(options.jobs.spawn ? { spawn: options.jobs.spawn } : {}),
      ...(options.jobs.processStart ? { processStart: options.jobs.processStart } : {}),
      ...(options.jobs.binPath ? { binPath: options.jobs.binPath } : {}),
    });
    jobsCache = undefined;
    if (!result.ok) {
      send(res, 409, actionPage("Start", back, false, result.reason));
      return;
    }
    res.writeHead(303, {
      location: `${prefix}/jobs/${encodeURIComponent(slug)}/${encodeURIComponent(result.job.id)}`,
      "cache-control": "no-store",
    });
    res.end();
  };

  const cancelTimers = new Map<string, NodeJS.Timeout>();
  /** Set by close(): no timer starts a job after the console is gone. */
  let closed = false;

  /**
   * The run folder a run, resume or explore job holds: the job's run (or the ticket's latest) whose `run.lock` names
   * this very job's process. Any other run, even one of the same ticket, is never asked to stop on its behalf.
   */
  const heldRunDir = async (slug: string, record: JobRecord): Promise<string | undefined> => {
    if (!["run", "resume", "explore"].includes(record.command) || record.ticket === undefined)
      return undefined;
    const root = await projectRoot(slug);
    if (root === undefined) return undefined;
    const runId = record.runId ?? (await readRunIndex(root, record.ticket)).latest;
    if (runId === undefined) return undefined;
    const runDir = join(root, record.ticket, runId);
    const isRun = await lstat(join(runDir, "run.json")).then(
      (info) => info.isFile(),
      () => false,
    );
    return isRun && (await readHolder(join(runDir, "run.lock"))) === record.pid ? runDir : undefined;
  };

  /**
   * Starts a project job (REQ-WEB-13/AC2+AC5+AC6) as the matching CLI command with the same checks: `qj doctor`
   * (`--recommend`, `--online` to test the connections, whose hosts pass the allowlist as in the CLI) and `qj setup`:
   * its plan first, and the installation only with the person's confirmation of that plan.
   */
  /**
   * REQ-WEB-13/AC2: adding a project as `qj init` does: the folder is looked at first (read only), init's questions
   * are a form, then `qj init <name> --yes` runs in that folder as a job; its page then offers the project's checks.
   */
  const addProjectFromForm = async (
    req: IncomingMessage,
    res: ServerResponse,
    step: string,
    form: URLSearchParams,
  ): Promise<void> => {
    if (options.jobs === undefined) {
      send(res, 404, notFoundPage("Not found."));
      return;
    }
    const slug = form.get("slug") ?? "";
    const folder = form.get("folder") ?? "";
    const csrf = csrfOf(req) ?? "";
    const checked = await checkNewProject(options.env, options.userHome, slug, folder);
    if (!checked.ok) {
      send(
        res,
        400,
        newProjectPage(csrf, { slug, folder }).replace(
          "<form",
          `<p class="gap">${esc(checked.reason)}</p><form`,
        ),
      );
      return;
    }
    if (step === "detect") {
      send(
        res,
        200,
        detectedProjectPage(csrf, { ...checked, detected: await detectNewProject(checked.folder) }),
      );
      return;
    }
    const result = await startJob({
      qjHome,
      slug: checked.slug,
      command: "init",
      form: checked.hasConfig
        ? { slug: checked.slug }
        : {
            slug: checked.slug,
            jiraUrl: form.get("jiraUrl") ?? "",
            projectKey: form.get("projectKey") ?? "",
            envUrl: form.get("envUrl") ?? "",
          },
      user: who(),
      env: options.env,
      cwd: checked.folder,
      now,
      random: Math.random,
      ...(options.jobs.maxJobs === undefined ? {} : { maxJobs: options.jobs.maxJobs }),
      ...(options.jobs.spawn ? { spawn: options.jobs.spawn } : {}),
      ...(options.jobs.processStart ? { processStart: options.jobs.processStart } : {}),
      ...(options.jobs.binPath ? { binPath: options.jobs.binPath } : {}),
    });
    jobsCache = undefined;
    projects = undefined;
    if (!result.ok) {
      send(res, 409, actionPage("Add a project", "/projects/new", false, result.reason));
      return;
    }
    res.writeHead(303, {
      location: `${prefix}/jobs/${encodeURIComponent(checked.slug)}/${encodeURIComponent(result.job.id)}`,
      "cache-control": "no-store",
    });
    res.end();
  };

  /** REQ-WEB-06/AC2: how often a watched Environments page re-checks an environment. */
  const ENV_WATCH_MS = options.envWatchMs ?? 30_000;
  /** REQ-WEB-06/AC2: the last "Check now" of each environment, by `<slug>/<profile>`; kept while the console runs. */
  const envChecks = new Map<string, EnvironmentCheck>();
  /** Checks in flight by `<slug>/<profile>`: a check already running is joined, never started twice. */
  const envChecking = new Map<string, Promise<EnvironmentCheck | undefined>>();
  /** Checks an environment once at a time and keeps the result (REQ-WEB-06/AC2). */
  const checkEnvOnce = (slug: string, name: string): Promise<EnvironmentCheck | undefined> => {
    const key = `${slug}/${name}`;
    const pending = envChecking.get(key);
    if (pending !== undefined) return pending;
    const started = checkEnvironment({
      env: options.env,
      userHome: options.userHome,
      slug,
      name,
      fetch: options.envFetch ?? globalThis.fetch,
      now,
    })
      .then((check) => {
        if (check !== undefined) envChecks.set(key, check);
        return check;
      })
      .finally(() => envChecking.delete(key));
    envChecking.set(key, started);
    return started;
  };
  /**
   * Who watches a project's environments, until when (REQ-WEB-06/AC2): keyed by the signed-in session's form token and
   * the project, set by a POST (never by a link), for an hour at most.
   */
  const envWatchers = new Map<string, number>();
  const ENV_WATCH_FOR_MS = 60 * 60_000;

  /**
   * REQ-WEB-06/AC1+AC2: "Check now" of an environment, and a profile's edit previewed as a diff checked with the
   * schema, then saved only with a confirmation and only if the file is still the one previewed. A profile holding a
   * value the console masks is edited in the file only; a production profile stays production.
   */
  const envFromForm = async (
    req: IncomingMessage,
    res: ServerResponse,
    slug: string,
    name: string,
    step: string,
    form: URLSearchParams,
  ): Promise<void> => {
    const back = `/p/${encodeURIComponent(slug)}/envs`;
    const envs =
      options.jobs === undefined ? undefined : await projectEnvironments(options.env, options.userHome, slug);
    const file = envs === undefined ? undefined : profileFile(envs.qaDir, name);
    const current = file === undefined ? undefined : await readSettings(file);
    if (file === undefined || current === undefined || !["check", "preview", "save"].includes(step)) {
      send(res, 404, notFoundPage("Not found."));
      return;
    }
    if (step === "check") {
      await checkEnvOnce(slug, name);
      res.writeHead(303, {
        location: `${prefix}${back}#${encodeURIComponent(name)}`,
        "cache-control": "no-store",
      });
      res.end();
      return;
    }
    if (step === "save" && form.get("base") !== textHash(current.text)) {
      send(
        res,
        409,
        actionPage(
          "Environments",
          back,
          false,
          "The file changed since the preview; preview the change again.",
        ),
      );
      return;
    }
    const mask = await maskFor(slug);
    if (mask(current.text) !== current.text) {
      send(
        res,
        400,
        actionPage(
          "Environments",
          back,
          false,
          "This profile holds a value that looks like a secret; edit it in the file.",
        ),
      );
      return;
    }
    // A textarea sends CRLF line ends; the file keeps LF and ends with a newline.
    const typed = (form.get("f0") ?? "").replace(/\r\n?/g, "\n");
    const next = typed.endsWith("\n") ? typed : `${typed}\n`;
    const diff = lineDiff(current.text, next);
    const productionOrigins = (envs?.environments ?? []).flatMap((e) => {
      const origin = e.production && e.name !== name ? originOf(e.baseUrl) : undefined;
      return origin === undefined ? [] : [origin];
    });
    const problems = profileProblems(current.text, next, mask, productionOrigins);
    if (step === "preview") {
      send(
        res,
        200,
        mask(
          settingsPreviewPage(slug, {
            section: name,
            fields: [["f0", next]],
            diff,
            problems,
            base: textHash(current.text),
            next: textHash(next),
            notes: wideningNotes(diff),
            csrf: csrfOf(req) ?? "",
            place: { path: `envs/${encodeURIComponent(name)}`, title: name, file: `.qa/envs/${name}.yaml` },
          }),
        ),
      );
      return;
    }
    if (form.get("confirm") !== "1") {
      send(res, 400, actionPage("Environments", back, false, "Confirm the change after its preview."));
      return;
    }
    if (form.get("next") !== textHash(next)) {
      send(
        res,
        409,
        actionPage("Environments", back, false, "This is not the change previewed; preview it again."),
      );
      return;
    }
    if (problems.length > 0) {
      send(res, 400, actionPage("Environments", back, false, problems.join(" ")));
      return;
    }
    if ((await readSettings(file))?.text !== current.text) {
      send(
        res,
        409,
        actionPage(
          "Environments",
          back,
          false,
          "The file changed since the preview; preview the change again.",
        ),
      );
      return;
    }
    await writeSettings(file, next, current.mode);
    maskFor.forget(slug);
    envChecks.delete(`${slug}/${name}`);
    res.writeHead(303, {
      location: `${prefix}${back}#${encodeURIComponent(name)}`,
      "cache-control": "no-store",
    });
    res.end();
  };

  /**
   * REQ-WEB-13/AC3: a section's change previewed as a diff checked with the CLI's schema, then saved only with a
   * confirmation and only if the file is still the one previewed. A change holding a value that looks like a secret is
   * refused (secrets are `secret://` references, invariant 8).
   */
  const settingsFromForm = async (
    req: IncomingMessage,
    res: ServerResponse,
    slug: string,
    step: string,
    form: URLSearchParams,
  ): Promise<void> => {
    const back = `/p/${encodeURIComponent(slug)}/settings`;
    const file = await settingsFile(options.env, options.userHome, slug);
    const current = file === undefined ? undefined : await readSettings(file);
    if (
      options.jobs === undefined ||
      file === undefined ||
      current === undefined ||
      (step !== "preview" && step !== "save")
    ) {
      send(res, 404, notFoundPage("Not found."));
      return;
    }
    const section = form.get("section") ?? "";
    // A save names the file it was previewed from; anything else is previewed again first.
    if (step === "save" && form.get("base") !== textHash(current.text)) {
      send(
        res,
        409,
        actionPage("Settings", back, false, "The file changed since the preview; preview the change again."),
      );
      return;
    }
    const mask = await maskFor(slug);
    // A section holding a value the console masks is edited in the file only: masked text never goes back in.
    if (sectionMasked(current.text, section, mask)) {
      send(
        res,
        400,
        actionPage(
          "Settings",
          back,
          false,
          "This section holds a value that looks like a secret; edit it in the file.",
        ),
      );
      return;
    }
    let next: string;
    try {
      next = applySection(current.text, section, form);
    } catch (error) {
      send(
        res,
        400,
        actionPage("Settings", back, false, error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    const diff = lineDiff(current.text, next);
    const problems = validateSettings(next, file);
    if (
      diff.some((l) => l.op === "+" && (mask(l.text) !== l.text || l.text.includes("***"))) ||
      secretLikeValues(current.text, next, section, mask) > 0
    )
      problems.push("The change holds a value that looks like a secret; write it as a secret:// reference.");
    if (step === "preview") {
      const fields = [...form.entries()].filter(([k]) => /^f\d{1,2}$/.test(k));
      send(
        res,
        200,
        mask(
          settingsPreviewPage(slug, {
            section,
            fields,
            diff,
            problems,
            base: textHash(current.text),
            next: textHash(next),
            notes: wideningNotes(diff),
            csrf: csrfOf(req) ?? "",
          }),
        ),
      );
      return;
    }
    if (form.get("confirm") !== "1") {
      send(res, 400, actionPage("Settings", back, false, "Confirm the change after its preview."));
      return;
    }
    // Exactly the change previewed, nothing else.
    if (form.get("next") !== textHash(next)) {
      send(
        res,
        409,
        actionPage("Settings", back, false, "This is not the change previewed; preview it again."),
      );
      return;
    }
    if (problems.length > 0) {
      send(res, 400, actionPage("Settings", back, false, problems.join(" ")));
      return;
    }
    // Read once more just before writing, so an edit by hand in the meantime is never overwritten.
    if ((await readSettings(file))?.text !== current.text) {
      send(
        res,
        409,
        actionPage("Settings", back, false, "The file changed since the preview; preview the change again."),
      );
      return;
    }
    await writeSettings(file, next, current.mode);
    maskFor.forget(slug);
    projects = undefined;
    res.writeHead(303, {
      location: `${prefix}${back}?saved=${encodeURIComponent(section)}`,
      "cache-control": "no-store",
    });
    res.end();
  };

  const startProjectJob = async (res: ServerResponse, slug: string, form: URLSearchParams): Promise<void> => {
    const root = await projectRoot(slug);
    const back = `/p/${encodeURIComponent(slug)}`;
    const command = form.get("command");
    if (options.jobs === undefined || root === undefined) {
      send(res, 404, notFoundPage("Not found."));
      return;
    }
    const known = JobCommandSchema.safeParse(command);
    if (!known.success || !PROJECT_COMMANDS.includes(known.data)) {
      send(res, 400, actionPage("Start", back, false, `Choose ${PROJECT_COMMANDS.join(", ")}.`));
      return;
    }
    const value = (name: string): string | undefined => {
      const v = form.get(name)?.trim();
      return v === undefined || v === "" ? undefined : v;
    };
    const variant = form.get("variant") ?? "";
    // Removing documents from the knowledge base is a decision of its own.
    if (known.data === "knowledge" && variant === "remove" && form.get("confirm") !== "1") {
      send(
        res,
        400,
        actionPage("Remove", back, false, "Confirm that these documents leave the knowledge base."),
      );
      return;
    }
    const qaDir = await projectQaDir(slug);
    const projectDir = qaDir === undefined ? undefined : dirname(qaDir);
    // REQ-WEB-15/AC1: a document added from the console is a file or folder inside the project, links resolved.
    if (known.data === "knowledge" && variant === "add" && projectDir !== undefined) {
      const inside = await insideFolder(projectDir, value("query") ?? "");
      if (!inside) {
        send(res, 400, actionPage("Add", back, false, "Name an existing file or folder inside the project."));
        return;
      }
    }
    let planHash: string | undefined;
    // REQ-WEB-13/AC6: an installation names the check whose plan the person read and confirmed; setup installs
    // nothing if the plan changed since.
    if (command === "setup" && variant === "install") {
      if (form.get("confirm") !== "1") {
        send(
          res,
          400,
          actionPage("Install", back, false, "Confirm that you read the plan of what will be installed."),
        );
        return;
      }
      const plan = await setupPlanHash(qjHome, slug, form.get("plan") ?? "");
      if (!plan.ok) {
        send(res, 400, actionPage("Install", back, false, plan.reason));
        return;
      }
      planHash = plan.hash;
    }
    const result = await startJob({
      qjHome,
      slug,
      command: known.data,
      ...(projectDir === undefined ? {} : { projectDir }),
      form: {
        variant,
        planHash,
        env: value("env"),
        ref: value("ref"),
        packs: value("packs"),
        publishTo: value("publishTo"),
        name: value("name"),
        query: value("query"),
        tag: value("tag"),
        limit: value("limit"),
      },
      user: who(),
      env: options.env,
      cwd: options.userHome,
      now,
      random: Math.random,
      ...(options.jobs.maxJobs === undefined ? {} : { maxJobs: options.jobs.maxJobs }),
      ...(options.jobs.spawn ? { spawn: options.jobs.spawn } : {}),
      ...(options.jobs.processStart ? { processStart: options.jobs.processStart } : {}),
      ...(options.jobs.binPath ? { binPath: options.jobs.binPath } : {}),
    });
    jobsCache = undefined;
    if (!result.ok) {
      send(res, 409, actionPage("Start", back, false, result.reason));
      return;
    }
    res.writeHead(303, {
      location: `${prefix}/jobs/${encodeURIComponent(slug)}/${encodeURIComponent(result.job.id)}`,
      "cache-control": "no-store",
    });
    res.end();
  };

  /**
   * Cancels a job (REQ-WEB-12/AC1+AC4, ADR-0020). A run, resume or explore is asked to stop through its run's
   * control/cancel.json, so its cases end cancelled and nothing is published; if it still runs after the grace its
   * process group gets SIGTERM, then SIGKILL. Fetch, plan, publish and bug carry no statuses and get SIGTERM at once.
   * Only a job alive by its own pid and start time is ever signalled; one that does not respond needs a confirmation.
   */
  const cancelFromForm = async (
    res: ServerResponse,
    slug: string,
    id: string,
    form: URLSearchParams,
  ): Promise<void> => {
    jobsCache = undefined;
    const job = JobIdSchema.safeParse(id).success
      ? (await jobs()).find((j) => j.project === slug && j.id === id)
      : undefined;
    const back = `/jobs/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`;
    if (options.jobs === undefined || job?.job === undefined) {
      send(res, 404, notFoundPage("No such job."));
      return;
    }
    const record = job.job;
    const alive = job.liveness === "running" || job.liveness === "waiting";
    if (!alive && !(job.liveness === "not-responding" && form.get("confirm") === "1")) {
      send(
        res,
        409,
        actionPage(
          "Cancel",
          back,
          false,
          job.liveness === "not-responding"
            ? "The job does not respond: confirm to stop its process."
            : "The job is not running.",
        ),
      );
      return;
    }
    const kill = options.jobs.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
    // Never the whole system (-1), the console's own group or a pid nobody could own.
    const signalable = record.pid > 1 && record.pid !== process.pid;
    const signal = (signal: NodeJS.Signals): void => {
      if (signalable)
        try {
          kill(-record.pid, signal);
        } catch {
          // Gone in between.
        }
    };
    /** Later signals go only to a job whose own pid and start time still match; nothing unconfirmed. */
    const signalIfStillRunning = async (sig: NodeJS.Signals): Promise<void> => {
      jobsCache = undefined;
      const current = (await jobs()).find((j) => j.project === slug && j.id === id);
      if (current?.liveness === "running" || current?.liveness === "waiting") signal(sig);
    };
    const key = `${slug}/${id}`;
    const runDir = await heldRunDir(slug, record);
    if (runDir === undefined || !(await writeCancelRequest(runDir, { by: who(), at: now().toISOString() }))) {
      signal("SIGTERM");
    } else if (!cancelTimers.has(key)) {
      const grace = options.jobs.cancelGraceMs ?? 60_000;
      const first = setTimeout(() => {
        void signalIfStillRunning("SIGTERM");
        const second = setTimeout(() => {
          cancelTimers.delete(key);
          void signalIfStillRunning("SIGKILL");
        }, 15_000);
        second.unref();
        cancelTimers.set(key, second);
      }, grace);
      first.unref();
      cancelTimers.set(key, first);
    }
    res.writeHead(303, { location: `${prefix}${back}`, "cache-control": "no-store" });
    res.end();
  };

  /**
   * Restarts an environment built locally (REQ-WEB-06/AC3): its `env up` job is stopped as Ctrl+C stops it (SIGTERM;
   * env up then stops its containers and processes), and once the job has ended the same `env up` starts again as a
   * new job. Only a job alive by its own pid and start time is signalled; the wait is two minutes at most.
   */
  const restartFromForm = async (res: ServerResponse, slug: string, id: string): Promise<void> => {
    jobsCache = undefined;
    const job = JobIdSchema.safeParse(id).success
      ? (await jobs()).find((j) => j.project === slug && j.id === id)
      : undefined;
    const back = `/p/${encodeURIComponent(slug)}/envs`;
    const record = job?.job;
    const jobOptions = options.jobs;
    if (jobOptions === undefined || record?.command !== "env" || record.ticket === undefined) {
      send(res, 404, notFoundPage("No such environment job."));
      return;
    }
    if (job?.liveness !== "running" && job?.liveness !== "waiting") {
      send(res, 409, actionPage("Restart", back, false, "The environment is not running; start it again."));
      return;
    }
    const key = `restart:${slug}/${id}`;
    // One restart at a time: a second click while the job is stopping starts nothing more.
    if (cancelTimers.has(key) || closed) {
      res.writeHead(303, {
        location: `${prefix}${back}?restarting=${encodeURIComponent(id)}`,
        "cache-control": "no-store",
      });
      res.end();
      return;
    }
    const kill = jobOptions.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
    if (record.pid > 1 && record.pid !== process.pid)
      try {
        kill(-record.pid, "SIGTERM");
      } catch {
        // Gone in between.
      }
    // Who restarts it is decided now, inside the request; the later start runs from a timer.
    const user = who();
    const ticket = record.ticket;
    const runId = record.runId;
    const root = await projectRoot(slug);
    const since = Date.now();
    const later = (): void => {
      if (closed) return;
      const old = cancelTimers.get(key);
      if (old !== undefined) clearTimeout(old);
      const timer = setTimeout(() => {
        void (async () => {
          jobsCache = undefined;
          const current = (await jobs()).find((j) => j.project === slug && j.id === id);
          if (current?.liveness === "running" || current?.liveness === "waiting") {
            // Still stopping: wait on, two minutes at most (the stopped job then shows as running; Restart again).
            if (Date.now() - since < 120_000) later();
            else cancelTimers.delete(key);
            return;
          }
          // A console that closed meanwhile starts nothing: an environment nobody watches is what AC3 avoids.
          if (closed) return;
          await startJob({
            qjHome,
            slug,
            command: "env",
            form: { ticket, run: runId, variant: "up" },
            ...(root !== undefined && runId !== undefined ? { runDir: join(root, ticket, runId) } : {}),
            user,
            env: options.env,
            cwd: options.userHome,
            now,
            random: Math.random,
            ...(jobOptions.maxJobs === undefined ? {} : { maxJobs: jobOptions.maxJobs }),
            ...(jobOptions.spawn ? { spawn: jobOptions.spawn } : {}),
            ...(jobOptions.processStart ? { processStart: jobOptions.processStart } : {}),
            ...(jobOptions.binPath ? { binPath: jobOptions.binPath } : {}),
          });
          jobsCache = undefined;
        })()
          .catch(() => undefined)
          .finally(() => {
            if (cancelTimers.get(key) === timer) cancelTimers.delete(key);
          });
      }, jobOptions.restartPollMs ?? 1_000);
      timer.unref();
      cancelTimers.set(key, timer);
    };
    later();
    res.writeHead(303, {
      location: `${prefix}${back}?restarting=${encodeURIComponent(id)}`,
      "cache-control": "no-store",
    });
    res.end();
  };

  /**
   * Answers a job's question (REQ-WEB-12/AC6, ADR-0020): only the question the job waits on now, by its own pid and
   * start time, and only an answer that question offers; the reply is the person's, as if typed in the terminal.
   */
  const answerFromForm = async (
    res: ServerResponse,
    slug: string,
    id: string,
    form: URLSearchParams,
  ): Promise<void> => {
    jobsCache = undefined;
    const job = JobIdSchema.safeParse(id).success
      ? (await jobs()).find((j) => j.project === slug && j.id === id)
      : undefined;
    const back = `/jobs/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`;
    if (options.jobs === undefined || job?.job === undefined) {
      send(res, 404, notFoundPage("No such job."));
      return;
    }
    const n = Number(form.get("n") ?? "");
    const waiting = job.liveness === "waiting" ? job.state?.waiting : undefined;
    const paths = jobPaths(qjHome, slug, id);
    const question = waiting === n ? await readQuestion(paths.ask, n) : undefined;
    if (question === undefined) {
      send(res, 409, actionPage("Answer", back, false, "The job is not waiting for this answer."));
      return;
    }
    const answer = form.get("answer") ?? "";
    if (!acceptableAnswer(question.prompt, question.answers, answer)) {
      send(res, 400, actionPage("Answer", back, false, "That is not an answer this question takes."));
      return;
    }
    const written = await writeReply(paths.ask, { n, answer, by: who() });
    if (written !== true) {
      send(
        res,
        409,
        actionPage(
          "Answer",
          back,
          false,
          written === "answered"
            ? "This question has an answer already; the first one counts."
            : "The job's question folder cannot be trusted.",
        ),
      );
      return;
    }
    res.writeHead(303, { location: `${prefix}${back}`, "cache-control": "no-store" });
    res.end();
  };

  /**
   * Sets a run's step controls (REQ-WEB-05/AC7, ADR-0020 decision 8): pause, resume, one step, or a pace. The run reads
   * them before every step of a run of one case; they never change a result, only when the next step starts.
   */
  const stepFromForm = async (
    res: ServerResponse,
    slug: string,
    ticket: string,
    runId: string,
    form: URLSearchParams,
  ): Promise<void> => {
    const root = await projectRoot(slug);
    // A console without buttons only reads (REQ-WEB-01/AC3); controls go only to a run that exists.
    const runDir =
      root === undefined ||
      !TicketKeySchema.safeParse(ticket).success ||
      !RunIdSchema.safeParse(runId).success
        ? undefined
        : join(root, ticket, runId);
    const isRun =
      runDir !== undefined &&
      (await lstat(join(runDir, "run.json")).then(
        (i) => i.isFile(),
        () => false,
      ));
    if (options.actions === undefined || runDir === undefined || !isRun) {
      send(res, 404, notFoundPage("No such run."));
      return;
    }
    // From a session's page (REQ-WEB-05/AC7) the controls lead back to that session; the run's live view otherwise.
    const session = form.get("session") ?? "";
    const back = `/p/${encodeURIComponent(slug)}/t/${encodeURIComponent(ticket)}/r/${encodeURIComponent(runId)}/${
      /^S\d{2,3}$/.test(session) ? `explore/${session}` : "live"
    }`;
    const current = await readStepControl(runDir);
    const action = form.get("action");
    const pace = Number(form.get("pace") ?? "");
    const next =
      action === "pause"
        ? { ...current, paused: true }
        : action === "resume"
          ? { ...current, paused: false }
          : action === "next"
            ? { ...current, paused: true, next: current.next + 1 }
            : action === "pace" && Number.isInteger(pace) && pace >= 0 && pace <= 10_000
              ? { ...current, paceMs: pace }
              : undefined;
    if (next === undefined) {
      send(
        res,
        400,
        actionPage("Step", back, false, "Choose pause, resume, next step or a pace of 0 to 10000 ms."),
      );
      return;
    }
    const user = options.jobs?.user ?? "console";
    if (!(await writeControlFile(runDir, "step.json", { ...next, by: user, at: now().toISOString() }))) {
      send(res, 409, actionPage("Step", back, false, "The run's control folder cannot be trusted."));
      return;
    }
    res.writeHead(303, { location: `${prefix}${back}`, "cache-control": "no-store" });
    res.end();
  };

  /** The run a run, resume or explore job works on, for the link to its live view: its own, or the ticket's latest. */
  const liveRunOf = async (job: ConsoleJob): Promise<string | undefined> => {
    const record = job.job;
    if (record?.ticket === undefined || !["run", "resume", "explore"].includes(record.command))
      return undefined;
    if (record.runId !== undefined) return record.runId;
    const root = await projectRoot(job.project);
    const ticket = TicketKeySchema.safeParse(record.ticket);
    return root === undefined || !ticket.success ? undefined : (await readRunIndex(root, ticket.data)).latest;
  };

  /** A job's page; its log is scanned once more when it has ended, and masked again for display (REQ-WEB-12/AC7). */
  const showJob = async (
    req: IncomingMessage,
    res: ServerResponse,
    slug: string,
    id: string,
  ): Promise<void> => {
    const job = (await jobs()).find((j) => j.project === slug && j.id === id);
    if (job === undefined || !JobIdSchema.safeParse(id).success) {
      send(res, 404, notFoundPage("No such job."));
      return;
    }
    const mask = await maskFor(slug);
    const paths = jobPaths(qjHome, slug, id);
    const finished = job.state?.end !== undefined || job.liveness === "interrupted";
    const scan = finished ? await scanEndedJobLog(paths) : undefined;
    // Read without following a link, only this user's private log and only up to its scan limit.
    const found = scan === "unscanned" ? "refused" : await openPrivateFile(paths.output, 64 * 1024 * 1024);
    const raw = typeof found === "string" ? (found === "missing" ? "" : undefined) : found.text;
    // REQ-WEB-12/AC6: the question the job waits on, masked again for display.
    const waitingOn = job.liveness === "waiting" ? job.state?.waiting : undefined;
    // An answer already sent, the job not past it yet: the page follows the job instead of asking again.
    const answered =
      waitingOn !== undefined &&
      (await lstat(join(paths.ask, `${String(waitingOn)}.reply.json`)).then(
        () => true,
        () => false,
      ));
    const asked = waitingOn !== undefined && !answered ? await readQuestion(paths.ask, waitingOn) : undefined;
    const question =
      asked === undefined
        ? undefined
        : {
            ...asked,
            prompt: mask(asked.prompt),
            context: mask(asked.context.slice(-100_000)),
          };
    send(
      res,
      200,
      jobPage(
        job,
        raw === undefined ? undefined : mask(raw.slice(-200_000)),
        raw === undefined ? "unscanned" : scan,
        options.jobs === undefined ? undefined : (csrfOf(req) ?? ""),
        question,
        await liveRunOf(job),
        answered,
      ),
    );
  };

  const notSignedIn = (res: ServerResponse, text: string): void => {
    send(res, 403, page("Not signed in", [], `<p class="muted">${text}</p>`));
  };

  /**
   * A changing action (REQ-WEB-01/AC3, REQ-WEB-07/AC3): only from the console's own page (its Origin), with the form
   * token of the signed-in session, as a small form; it runs the same code as the matching CLI command.
   */
  /** Whether the signed-in person may make this change; answers the refusal itself when not. */
  const allowedPost = async (
    res: ServerResponse,
    parts: readonly string[],
    form: URLSearchParams,
  ): Promise<boolean> => {
    const needed = requiredRole("POST", parts, form);
    if (needed === "refused" || needed === undefined) {
      send(
        res,
        403,
        actionPage("Not allowed", "/", false, "A team console does not do this: the server's operator does."),
      );
      return false;
    }
    let role = needed.role;
    // Answering or cancelling a job that publishes, promotes or accepts baselines is that job's decision.
    if (parts[0] === "jobs" && needed.project !== undefined) {
      const job = (await jobs()).find((j) => j.project === needed.project && j.id === parts[2]);
      if (job?.job !== undefined && approverJob(job.job.command, job.job.args[0])) role = "approver";
    }
    if (needed.project === undefined || !atLeast(roleIn(needed.project), role)) {
      send(
        res,
        403,
        actionPage(
          "Not allowed",
          "/",
          false,
          `This needs the ${role} role in ${needed.project ?? "the project"}.`,
        ),
      );
      return false;
    }
    return true;
  };

  const post = async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
    const origin = req.headers.origin ?? "";
    if (
      publicUrl !== undefined ? origin !== publicUrl.origin : !hosts.some((h) => origin === `http://${h}`)
    ) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("forbidden: not from the console\n");
      return;
    }
    const type = (req.headers["content-type"] ?? "").split(";")[0]?.trim();
    if (type !== "application/x-www-form-urlencoded") {
      res.writeHead(415, { "content-type": "text/plain" });
      res.end("unsupported form\n");
      return;
    }
    // An oversized form is read to its end without being kept, then refused: the browser gets the answer, not a reset.
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size <= MAX_FORM_BYTES) chunks.push(chunk);
    }
    if (size > MAX_FORM_BYTES) {
      res.writeHead(413, { "content-type": "text/plain" });
      res.end("form too large\n");
      return;
    }
    const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    const csrf = csrfOf(req);
    if (csrf === undefined || !same(form.get("csrf") ?? "", csrf)) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("forbidden: the form is not from this session\n");
      return;
    }
    const parts = path
      .split("/")
      .filter((x) => x !== "")
      .map((x) => decodeURIComponent(x));
    // REQ-WEB-17/AC2+AC4: in a team console code decides the role each change needs before anything runs.
    if (team !== undefined && !(await allowedPost(res, parts, form))) return;
    // REQ-WEB-05/AC7 (ADR-0020 decision 8): /p/<slug>/t/<ticket>/r/<run>/step sets the run's step controls.
    if (
      parts.length === 7 &&
      parts[0] === "p" &&
      parts[2] === "t" &&
      parts[4] === "r" &&
      parts[6] === "step"
    ) {
      await stepFromForm(res, parts[1] ?? "", parts[3] ?? "", parts[5] ?? "", form);
      return;
    }
    // REQ-WEB-12/AC6: /jobs/<slug>/<id>/answer answers the question the job waits on (ADR-0020).
    if (parts.length === 4 && parts[0] === "jobs" && parts[3] === "answer") {
      await answerFromForm(res, parts[1] ?? "", parts[2] ?? "", form);
      return;
    }
    // REQ-WEB-06/AC3: /jobs/<slug>/<id>/restart restarts an environment built locally.
    if (parts.length === 4 && parts[0] === "jobs" && parts[3] === "restart") {
      await restartFromForm(res, parts[1] ?? "", parts[2] ?? "");
      return;
    }
    // REQ-WEB-06/AC3: /p/<slug>/local-env starts a run's environment locally (qj env up as a job).
    if (parts.length === 3 && parts[0] === "p" && parts[2] === "local-env") {
      const ticket = form.get("ticket")?.trim() ?? "";
      if (!TicketKeySchema.safeParse(ticket).success) {
        send(
          res,
          400,
          actionPage(
            "Start",
            `/p/${encodeURIComponent(parts[1] ?? "")}/envs`,
            false,
            "The ticket is a Jira key like SHOP-482.",
          ),
        );
        return;
      }
      const start = new URLSearchParams(form);
      start.set("command", "env");
      start.set("variant", "up");
      await startFromForm(res, parts[1] ?? "", ticket, start);
      return;
    }
    // REQ-WEB-12/AC1+AC4: /jobs/<slug>/<id>/cancel stops a job (ADR-0020).
    if (parts.length === 4 && parts[0] === "jobs" && parts[3] === "cancel") {
      await cancelFromForm(res, parts[1] ?? "", parts[2] ?? "", form);
      return;
    }
    // REQ-WEB-13/AC4: /p/<slug>/secrets replaces an env secret's value in .env.local; never shown back.
    // REQ-WEB-13/AC2: /projects/detect shows what qj init finds in a folder; /projects/add runs qj init as a job.
    if (parts.length === 2 && parts[0] === "projects" && (parts[1] === "detect" || parts[1] === "add")) {
      await addProjectFromForm(req, res, parts[1], form);
      return;
    }
    // REQ-WEB-06/AC2: /p/<slug>/envs/watch starts or stops watching the project's environments for this session.
    if (parts.length === 4 && parts[0] === "p" && parts[2] === "envs" && parts[3] === "watch") {
      const slug = parts[1] ?? "";
      const token = csrfOf(req);
      const back = `/p/${encodeURIComponent(slug)}/envs`;
      if (options.jobs === undefined || token === undefined || (await projectRoot(slug)) === undefined) {
        send(res, 404, notFoundPage("Not found."));
        return;
      }
      for (const [k, until] of envWatchers) if (until <= now().getTime()) envWatchers.delete(k);
      const key = `${token}\u0000${slug}`;
      if (form.get("action") === "stop") envWatchers.delete(key);
      else if (envWatchers.size < 1000) envWatchers.set(key, now().getTime() + ENV_WATCH_FOR_MS);
      res.writeHead(303, { location: `${prefix}${back}`, "cache-control": "no-store" });
      res.end();
      return;
    }
    // REQ-WEB-06: /p/<slug>/envs/<profile>/check|preview|save.
    if (parts.length === 5 && parts[0] === "p" && parts[2] === "envs") {
      await envFromForm(req, res, parts[1] ?? "", parts[3] ?? "", parts[4] ?? "", form);
      return;
    }
    // REQ-WEB-13/AC3: /p/<slug>/settings/preview shows a section's change; /save writes it after a confirmation.
    if (parts.length === 4 && parts[0] === "p" && parts[2] === "settings") {
      await settingsFromForm(req, res, parts[1] ?? "", parts[3] ?? "", form);
      return;
    }
    if (parts.length === 3 && parts[0] === "p" && parts[2] === "secrets") {
      const slug = parts[1] ?? "";
      const back = `/p/${encodeURIComponent(slug)}/secrets`;
      if (options.jobs === undefined || (await projectRoot(slug)) === undefined) {
        send(res, 404, notFoundPage("Not found."));
        return;
      }
      const result = await replaceEnvSecret({
        env: options.env,
        userHome: options.userHome,
        slug,
        ref: form.get("ref") ?? "",
        value: form.get("value") ?? "",
        ...(options.secretsGitIgnored ? { gitIgnored: options.secretsGitIgnored } : {}),
      });
      if (!result.ok) {
        send(res, 400, actionPage("Replace", back, false, result.reason));
        return;
      }
      maskFor.forget(slug);
      res.writeHead(303, {
        location: `${prefix}${back}?replaced=${encodeURIComponent(result.name)}`,
        "cache-control": "no-store",
      });
      res.end();
      return;
    }
    // REQ-WEB-12/AC1: /p/<slug>/t/<ticket>/jobs starts work on a ticket as a job (ADR-0020).
    // REQ-WEB-13/AC2+AC5+AC6: /p/<slug>/jobs starts a project job: doctor, its recommendation, the connection test,
    // the setup plan, and the installation a person confirmed after reading that plan.
    if (parts.length === 3 && parts[0] === "p" && parts[2] === "jobs") {
      await startProjectJob(res, parts[1] ?? "", form);
      return;
    }
    if (parts.length === 5 && parts[0] === "p" && parts[2] === "t" && parts[4] === "jobs") {
      await startFromForm(res, parts[1] ?? "", parts[3] ?? "", form);
      return;
    }
    const [p, slug = "", t, ticket = "", r, runId = "", action, ...rest] = parts;
    const actions = options.actions;
    if (
      actions === undefined ||
      p !== "p" ||
      t !== "t" ||
      r !== "r" ||
      rest.length > 0 ||
      !TicketKeySchema.safeParse(ticket).success ||
      !RunIdSchema.safeParse(runId).success ||
      (await projectRoot(slug)) === undefined
    ) {
      send(res, 404, notFoundPage("Not found."));
      return;
    }
    // A team console acts as the signed-in person; the local console as the user its actions were set up with.
    const target = { slug, ticket, runId, ...(team === undefined ? {} : { user: who() }) };
    const back = `/p/${encodeURIComponent(slug)}/t/${encodeURIComponent(ticket)}/r/${encodeURIComponent(runId)}/review`;
    let result: ActionResult;
    if (action === "approve") {
      // Exactly the version the reviewer saw, never whatever is newest on disk.
      const version = form.get("version");
      if (version === null || !/^\d{1,4}$/.test(version)) {
        send(res, 400, actionPage("Approve", back, false, "Name the version to approve."));
        return;
      }
      result = await actions.approve(target, {
        version: Number(version),
        confirmUncovered: form.get("confirm_uncovered") === "1",
        confirmPlaceholders: form.get("confirm_placeholders") === "1",
        confirmOpenQuestions: form.get("confirm_open_questions") === "1",
      });
    } else if (action === "revise") {
      const instruction = (form.get("instruction") ?? "").trim();
      if (instruction === "") {
        send(res, 400, actionPage("Revise", back, false, "Say what should change."));
        return;
      }
      result = await actions.revise(target, instruction);
    } else if (action === "edit") {
      result = await actions.edit(target, form.get("plan") ?? "");
    } else if (action === "answer" && actions.answer !== undefined) {
      const runPath = `/p/${encodeURIComponent(slug)}/t/${encodeURIComponent(ticket)}/r/${encodeURIComponent(runId)}`;
      const caseId = form.get("case") ?? "";
      const stepId = form.get("step") ?? "";
      const outcome = form.get("outcome");
      const note = (form.get("note") ?? "").trim();
      if (
        !/^TC-\d{2,4}$/.test(caseId) ||
        !/^S\d{1,3}$/.test(stepId) ||
        (outcome !== "passed" && outcome !== "failed") ||
        note.length > 2000
      ) {
        send(res, 400, actionPage("Answer", runPath, false, "Name the step and choose passed or failed."));
        return;
      }
      const root = await projectRoot(slug);
      const current = root === undefined ? undefined : await consoleRun(root, ticket, runId);
      if (current?.manual.some((m) => m.caseId === caseId && m.stepId === stepId) !== true) {
        send(res, 409, actionPage("Answer", runPath, false, "The run is not waiting for this step."));
        return;
      }
      result = await actions.answer(target, {
        caseId,
        stepId,
        outcome,
        note: note === "" ? undefined : note,
      });
      send(res, result.ok ? 200 : 422, actionPage("Answer", runPath, result.ok, result.output));
      return;
    } else {
      send(res, 404, notFoundPage("Not found."));
      return;
    }
    const title = action === "approve" ? "Approve" : action === "revise" ? "Revise" : "Edit";
    send(res, result.ok ? 200 : 422, actionPage(title, back, result.ok, result.output));
  };

  /** The provider's side of a team sign-in (REQ-WEB-17/AC1, ADR-0023): start it, or finish it on the way back. */
  const teamSignin = async (
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    url: URL,
    t: NonNullable<typeof team>,
    base: URL,
  ): Promise<void> => {
    const nowMs = now().getTime();
    for (const [state, p] of pendingSignins) if (nowMs - p.at > 600_000) pendingSignins.delete(state);
    for (const [session, p] of people)
      if (p.until < nowMs) {
        people.delete(session);
        sessions.delete(session);
      }
    const secure = base.protocol === "https:" ? "; Secure" : "";
    const signinCookie = `${cookieName}_signin`;
    const stateHash = (state: string): string => createHash("sha256").update(state).digest("base64url");
    if (path === "/signin") {
      // A flood of started sign-ins pushes out the oldest, never everyone's next one.
      while (pendingSignins.size >= 1000) {
        const oldest = pendingSignins.keys().next().value;
        if (oldest === undefined) break;
        pendingSignins.delete(oldest);
      }
      const wanted = url.searchParams.get("next") ?? "/";
      const next = SIGNIN_NEXT.test(wanted) || TEAM_NEXT.test(wanted) ? wanted : "/";
      try {
        const started = await t.oidc.start(next);
        pendingSignins.set(started.pending.state, started.pending);
        res.writeHead(303, {
          // The sign-in finishes only in the browser that started it (no login CSRF with someone else's code).
          "set-cookie": `${signinCookie}=${stateHash(started.pending.state)}; HttpOnly; SameSite=Lax; Path=${prefix}/oidc/callback; Max-Age=600${secure}`,
          location: started.url,
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        });
        res.end();
      } catch {
        notSignedIn(res, "The sign-in provider cannot be reached; try again later.");
      }
      return;
    }
    const state = url.searchParams.get("state") ?? "";
    const code = url.searchParams.get("code") ?? "";
    const pending = [...pendingSignins.entries()].find(([s]) => same(s, state))?.[1];
    const bound = (req.headers.cookie ?? "")
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${signinCookie}=`))
      ?.slice(signinCookie.length + 1);
    if (
      pending === undefined ||
      bound === undefined ||
      !same(bound, stateHash(pending.state)) ||
      code === "" ||
      code.length > 4096
    ) {
      notSignedIn(res, "This sign-in is not known or has expired; sign in again.");
      return;
    }
    pendingSignins.delete(pending.state);
    let user: TeamUser;
    try {
      user = await t.oidc.finish(pending, code);
    } catch {
      notSignedIn(res, "The sign-in could not be verified; sign in again.");
      return;
    }
    const session = randomBytes(24).toString("base64url");
    sessions.set(session, randomBytes(24).toString("base64url"));
    const hours = t.config.session_hours;
    people.set(session, { user, until: nowMs + hours * 3600_000 });
    res.writeHead(303, {
      // Lax: the provider's redirect back is a navigation from another site; changes still need the form token.
      "set-cookie": [
        `${cookieName}=${session}; HttpOnly; SameSite=Lax; Path=${prefix || "/"}${prefix ? "/" : ""}; Max-Age=${String(Math.round(hours * 3600))}${secure}`,
        `${signinCookie}=; HttpOnly; SameSite=Lax; Path=${prefix}/oidc/callback; Max-Age=0${secure}`,
      ],
      location: `${prefix}${pending.next}`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    });
    res.end();
  };

  const route = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // DNS rebinding: a request must name this address, never another host that resolves to it.
    if (!hosts.includes(req.headers.host ?? "")) {
      res.writeHead(421, { "content-type": "text/plain" });
      res.end("misdirected request\n");
      return;
    }
    const url = new URL(req.url ?? "/", "http://console.invalid");
    if (url.pathname === "/favicon.ico") {
      res.writeHead(204, { "cache-control": "max-age=86400" });
      res.end();
      return;
    }
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) {
      send(res, 404, notFoundPage("Open the address qj console printed."));
      return;
    }
    const path = url.pathname.slice(prefix.length) || "/";
    // A health check for whoever knows the console's path (an environment check, the self-test): nothing else.
    if (path === "/health" && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : "ok\n");
      return;
    }
    // REQ-WEB-17/AC1: a team console signs people in through the provider only; there is no one-time address.
    if (team !== undefined && publicUrl !== undefined) {
      if (path === "/signin" || path === "/oidc/callback") {
        await teamSignin(req, res, path, url, team, publicUrl);
        return;
      }
      const person = signedIn(req) ? personOf(req) : undefined;
      if (person === undefined) {
        const next = SIGNIN_NEXT.test(path) || TEAM_NEXT.test(path) ? path : "/";
        res.writeHead(303, {
          location: `${prefix}/signin?next=${encodeURIComponent(next)}`,
          "cache-control": "no-store",
        });
        res.end();
        return;
      }
      await current.run(person, () => serve(req, res, url, path));
      return;
    }
    if (path === "/signin") {
      const given = url.searchParams.get("token") ?? "";
      // The token signs in once: the address in a browser history or a terminal log is worth nothing afterwards.
      // `qj console --signin-url` makes more one-time links for this console (ADR-0020), each valid for 60 seconds.
      const printed = signinToken !== undefined && same(given, signinToken);
      if (
        !printed &&
        (self.info === undefined || !(await consumeSigninToken(qjHome, given, now(), self.info)))
      ) {
        notSignedIn(res, "Open a fresh address: qj console --signin-url prints one.");
        return;
      }
      if (printed) signinToken = undefined;
      const session = randomBytes(24).toString("base64url");
      sessions.set(session, randomBytes(24).toString("base64url"));
      res.writeHead(303, {
        "set-cookie": `${cookieName}=${session}; HttpOnly; SameSite=Strict; Path=${prefix}/; Max-Age=${String(SESSION_S)}`,
        // `qj watch` signs in to a run's live view; nothing else is ever a target.
        location: `${prefix}${SIGNIN_NEXT.test(url.searchParams.get("next") ?? "") ? (url.searchParams.get("next") ?? "/") : "/"}`,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      });
      res.end();
      return;
    }
    if (!signedIn(req)) {
      notSignedIn(res, "Open the address qj console printed.");
      return;
    }
    await serve(req, res, url, path);
  };

  /** Serves a request of a signed-in session (in a team console, inside the person's context). */
  const serve = async (req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<void> => {
    if (req.method === "POST") {
      await post(req, res, path);
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD, POST", "content-type": "text/plain" });
      res.end("method not allowed\n");
      return;
    }
    const parts = path
      .split("/")
      .filter((p) => p !== "")
      .map((p) => decodeURIComponent(p));
    // REQ-WEB-17/AC2: a project a person has no role in does not exist for them; adding projects is the operator's.
    if (team !== undefined) {
      const slug = parts[0] === "p" || parts[0] === "jobs" ? parts[1] : undefined;
      if (
        (slug !== undefined && !atLeast(roleIn(slug), "viewer")) ||
        parts[0] === "projects" ||
        (parts[0] === "jobs" && slug === undefined)
      ) {
        send(res, 404, notFoundPage("Not found."));
        return;
      }
    }
    let tray = jobTray((await jobs()).filter((j) => atLeast(roleIn(j.project), "viewer")));
    // REQ-WEB-13/AC1: a project switcher on every page.
    if (projects === undefined || Date.now() - projects.at > PROJECTS_TTL_MS)
      projects = { at: Date.now(), list: consoleProjects(options.env, options.userHome) };
    tray += projectSwitcher(
      (await projects.list).map((p) => p.slug).filter((slug) => atLeast(roleIn(slug), "viewer")),
      parts[0] === "p" ? parts[1] : undefined,
    );
    setTray(tray);
    if (parts.length === 2 && parts[0] === "assets" && parts[1] === "live.js") {
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      });
      res.end(LIVE_JS);
      return;
    }
    if (parts.length === 3 && parts[0] === "jobs") {
      jobsCache = undefined;
      await showJob(req, res, parts[1] ?? "", parts[2] ?? "");
      return;
    }
    if (parts.length === 0) {
      const all = (await consoleProjects(options.env, options.userHome)).filter((p) =>
        atLeast(roleIn(p.slug), "viewer"),
      );
      const add =
        options.jobs === undefined || team !== undefined
          ? ""
          : `<p><a href="/projects/new">Add a project</a></p>`;
      send(
        res,
        200,
        projectsPage(await Promise.all(all.map((p) => projectOverview(p, now())))).replace(
          "</body>",
          `${add}</body>`,
        ),
      );
      return;
    }
    // REQ-WEB-13/AC2: adding a project starts with its name and folder.
    if (parts.length === 2 && parts[0] === "projects" && parts[1] === "new" && options.jobs !== undefined) {
      send(res, 200, newProjectPage(csrfOf(req) ?? ""));
      return;
    }
    const [p, slug = "", t, ticket = "", r, runId = "", kind, ...rest] = parts;
    const root = p === "p" ? await projectRoot(slug) : undefined;
    if (root === undefined) {
      send(res, 404, notFoundPage("No such project."));
      return;
    }
    if (t === undefined) {
      send(
        res,
        200,
        ticketsPage(slug, await consoleTickets(root)).replace(
          "</body>",
          `<p><a href="/p/${encodeURIComponent(slug)}/settings">Settings</a> · <a href="/p/${encodeURIComponent(slug)}/envs">Environments</a> · <a href="/p/${encodeURIComponent(slug)}/explore">Exploratory sessions</a> · <a href="/p/${encodeURIComponent(slug)}/cost">Cost</a> · <a href="/p/${encodeURIComponent(slug)}/secrets">Secrets</a></p>${options.jobs === undefined ? "" : healthForms(slug, csrfOf(req) ?? "")}</body>`,
        ),
      );
      return;
    }
    // REQ-WEB-13/AC4: the project's secret references, whether they resolve, never a value.
    // REQ-WEB-13/AC3: the project's settings as forms.
    if (t === "settings" && parts.length === 3) {
      const file = await settingsFile(options.env, options.userHome, slug);
      const current = file === undefined ? undefined : await readSettings(file);
      if (current === undefined) {
        send(res, 404, notFoundPage("The project's .qa/qa.project.yaml cannot be read."));
        return;
      }
      const mask = await maskFor(slug);
      const saved = url.searchParams.get("saved") ?? "";
      send(
        res,
        200,
        mask(
          settingsPage(slug, current.text, {
            csrf: options.jobs === undefined ? undefined : (csrfOf(req) ?? ""),
            mask,
            ...(/^[a-z-]{1,40}$/.test(saved) ? { saved } : {}),
          }),
        ),
      );
      return;
    }
    // REQ-WEB-11: the project's spending from its ledger, a ticket's breakdown, and their export.
    if (
      (t === "cost" || t === "cost.csv" || t === "cost.xlsx") &&
      (parts.length === 3 || (t === "cost" && parts.length === 5 && parts[3] === "t"))
    ) {
      const project = await projectOf(options.env, options.userHome, slug).catch(() => undefined);
      let entries: SpendEntry[];
      try {
        entries = await fileSpendLedger(join(root, SPEND_LEDGER_FILE)).read();
      } catch {
        send(
          res,
          409,
          notFoundPage("The spend ledger does not match its schema; rebuild it with qj budget --rebuild."),
        );
        return;
      }
      const mask = await maskFor(slug);
      if (parts.length === 5) {
        const key = parts[4] ?? "";
        if (!TicketKeySchema.safeParse(key).success) {
          send(res, 404, notFoundPage("No such ticket."));
          return;
        }
        send(res, 200, mask(ticketCostPage(slug, maskStrings(mask, ticketCost(entries, key)))));
        return;
      }
      const periodParam = url.searchParams.get("period");
      const period: CostPeriod = periodParam === "week" || periodParam === "all" ? periodParam : "month";
      const models = [...new Set(entries.flatMap((e) => (e.kind === "model" ? [e.model] : [])))].sort();
      // REQ-WEB-11/AC4: labels and components as each run saw its ticket; releases as qj release recorded them.
      const { tags, truncated } = await readRunTags(root, entries);
      const labels = [...new Set([...tags.values()].flatMap((x) => x.labels))].sort();
      const components = [...new Set([...tags.values()].flatMap((x) => x.components))].sort();
      // A sprint and a fix version may share a name: a sprint is shown as "sprint <name>"; the newest record wins.
      const releases: CostRelease[] = [];
      for (const r of await readReleaseTickets(join(projectPaths(qjHome, slug).exports, "releases"))) {
        const name = r.by === "sprint" ? `sprint ${r.name}` : r.name;
        if (!releases.some((x) => x.name === name)) releases.push({ name, tickets: r.tickets });
      }
      // Only a value the view offers is used: anything else shows the unfiltered view.
      const pick = (name: string, known: readonly string[]): string | undefined => {
        const v = url.searchParams.get(name) ?? undefined;
        return v !== undefined && known.includes(v) ? v : undefined;
      };
      const model = pick("model", models);
      const label = pick("label", labels);
      const component = pick("component", components);
      const releaseName = pick(
        "release",
        releases.map((r) => r.name),
      );
      const release = releases.find((r) => r.name === releaseName);
      const by = url.searchParams.get("by");
      const compare: CostCompare = by === "week" || by === "release" ? by : "month";
      const timeZone = project?.config.budget.time_zone ?? "UTC";
      const filter = { model, label, component, release, tags };
      const report = maskStrings(
        mask,
        costReport(entries, {
          period,
          now: now(),
          timeZone,
          monthLimitUsd: project?.config.budget.month?.max_cost_usd,
          model,
          filter,
        }),
      );
      const trend = maskStrings(
        mask,
        compare === "release"
          ? releaseCost(entries, releases, { ...filter, release: undefined })
          : costTrend(entries, {
              by: compare,
              count: compare === "week" ? 8 : 6,
              now: now(),
              timeZone,
              filter,
            }),
      );
      if (t === "cost") {
        send(
          res,
          200,
          mask(
            costPage(slug, report, {
              period,
              compare,
              trend,
              truncated,
              filters: maskStrings(mask, { model, label, component, release: releaseName }),
              models: maskStrings(mask, models),
              labels: maskStrings(mask, labels),
              components: maskStrings(mask, components),
              releases: maskStrings(
                mask,
                releases.map((r) => r.name),
              ),
            }),
          ),
        );
        return;
      }
      const body =
        t === "cost.csv"
          ? Buffer.from(costCsv(report, { trend: { by: compare, rows: trend } }))
          : Buffer.from(renderSheetXlsx("Cost", costTable(report, { trend: { by: compare, rows: trend } })));
      res.writeHead(200, {
        "content-type":
          t === "cost.csv"
            ? "text/csv; charset=utf-8"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${slug}-cost-${period}.${t === "cost.csv" ? "csv" : "xlsx"}"`,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    }
    // REQ-WEB-14/AC4: the project's exploratory sessions.
    if (t === "explore" && parts.length === 3) {
      const mask = await maskFor(slug);
      send(res, 200, mask(exploreSessionsPage(slug, maskStrings(mask, await exploreSessions(root)))));
      return;
    }
    // REQ-WEB-06: the project's environments, their last check, their profiles.
    if (t === "envs" && parts.length === 3) {
      const envs = await projectEnvironments(options.env, options.userHome, slug);
      if (envs === undefined) {
        send(res, 404, notFoundPage("The project's configuration does not load."));
        return;
      }
      const mask = await maskFor(slug);
      // REQ-WEB-06/AC3+AC4: the environments started locally from the console, with their service logs.
      const root = await projectRoot(slug);
      const local = await Promise.all(
        (await localEnvJobs(qjHome, slug, await jobs())).map(async (j) => {
          // A job without --run built the ticket's latest run.
          const runId =
            j.runId ??
            (root === undefined || j.ticket === undefined
              ? undefined
              : // A run index that does not read leaves the job without a run, never fails the page.
                (
                  await readRunIndex(root, TicketKeySchema.parse(j.ticket)).catch(() => ({
                    latest: undefined,
                  }))
                ).latest);
          // REQ-WEB-06/AC4 + INV-8: what env up printed is masked as text, before it becomes HTML.
          return {
            ...maskStrings(mask, j),
            runId,
            logFiles:
              root === undefined || j.ticket === undefined || runId === undefined
                ? []
                : await runLogFiles(join(root, j.ticket, runId)),
          };
        }),
      );
      // REQ-WEB-06/AC2: watching re-checks each environment runs may reach when its last check is older than the
      // watch interval, as Check now would (same role, same allowlist); the page then reloads on that interval.
      const canCheck = options.jobs !== undefined && atLeast(roleIn(slug), "admin");
      const token = csrfOf(req);
      const watchUntil = token === undefined ? undefined : envWatchers.get(`${token}\u0000${slug}`);
      const watch = canCheck && watchUntil !== undefined && watchUntil > now().getTime();
      if (watch)
        await Promise.all(
          envs.environments
            .filter((e) => e.reachable.ok)
            .filter((e) => {
              const last = envChecks.get(`${slug}/${e.name}`);
              return last === undefined || now().getTime() - Date.parse(last.at) >= ENV_WATCH_MS;
            })
            .map((e) => checkEnvOnce(slug, e.name)),
        );
      const checks = new Map(
        envs.environments.flatMap((e) => {
          const c = envChecks.get(`${slug}/${e.name}`);
          return c === undefined ? [] : [[e.name, c] as const];
        }),
      );
      // REQ-WEB-06/AC2 + REQ-ENV-02: the deployed version against a ticket's change (its latest run).
      const ticketParam = url.searchParams.get("ticket") ?? "";
      const change =
        root === undefined || ticketParam === "" ? undefined : await ticketChange(root, ticketParam);
      send(
        res,
        200,
        mask(
          environmentsPage(slug, envs, {
            csrf: options.jobs === undefined ? undefined : (csrfOf(req) ?? ""),
            mask,
            checks,
            local,
            restarting: url.searchParams.get("restarting") ?? undefined,
            watch: canCheck
              ? {
                  on: watch,
                  everyMs: ENV_WATCH_MS,
                  ...(watch ? { until: new Date(watchUntil).toISOString() } : {}),
                }
              : undefined,
            compare: TicketKeySchema.safeParse(ticketParam).success
              ? { ticket: ticketParam, change }
              : undefined,
          }),
        ),
      );
      return;
    }
    if (t === "secrets" && parts.length === 3) {
      const secrets = (await projectSecrets(options.env, options.userHome, slug)) ?? [];
      const replaced = url.searchParams.get("replaced") ?? "";
      // Masked like every project page: a value pasted into the configuration by mistake is not shown either.
      const mask = await maskFor(slug);
      send(
        res,
        200,
        mask(
          secretsPage(slug, secrets, {
            csrf: options.jobs === undefined ? undefined : (csrfOf(req) ?? ""),
            replaced: /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(replaced) ? replaced : undefined,
          }),
        ),
      );
      return;
    }
    if (t !== "t" || !TicketKeySchema.safeParse(ticket).success) {
      send(res, 404, notFoundPage("No such ticket."));
      return;
    }
    if (r === undefined) {
      const runs = await consoleRuns(root, ticket);
      const csrf = options.jobs === undefined ? undefined : (csrfOf(req) ?? "");
      const forms =
        csrf === undefined
          ? ""
          : jobForms(
              slug,
              ticket,
              runs.map((x) => x.runId),
              csrf,
            );
      const latest = runs[0]?.runId;
      const live = (await jobs()).find(
        (j) =>
          j.project === slug &&
          j.job?.ticket === ticket &&
          (j.liveness === "running" || j.liveness === "waiting"),
      );
      const pipeline = stagesSection(
        slug,
        ticket,
        latest,
        ticketStages(
          latest === undefined ? undefined : await consoleRun(root, ticket, latest),
          live?.job === undefined ? undefined : { id: live.id, command: live.job.command },
        ),
        csrf,
      );
      send(res, 200, runsPage(slug, ticket, runs, forms, pipeline));
      return;
    }
    if (r !== "r" || !RunIdSchema.safeParse(runId).success) {
      send(res, 404, notFoundPage("No such run."));
      return;
    }
    if (kind === undefined) {
      const run = await consoleRun(root, ticket, runId);
      if (run)
        send(
          res,
          200,
          runPage(
            slug,
            ticket,
            run,
            manualSection(
              slug,
              ticket,
              runId,
              run.manual,
              options.actions?.answer === undefined ? undefined : (csrfOf(req) ?? ""),
              await maskFor(slug),
            ),
          ),
        );
      else send(res, 404, notFoundPage("No such run."));
      return;
    }
    if (kind === "review" && rest.length === 0) {
      const number = (name: string): number | undefined => {
        const v = url.searchParams.get(name);
        return v !== null && /^\d{1,4}$/.test(v) ? Number(v) : undefined;
      };
      const review = await consolePlanReview(root, ticket, runId, {
        right: number("right"),
        left: number("left"),
      });
      if (!review) {
        send(res, 404, notFoundPage("This run has no plan yet."));
        return;
      }
      const yaml = await readFile(
        join(root, ticket, runId, "plan", `plan.v${String(review.right.version)}.yaml`),
        "utf8",
      ).catch(() => "");
      // REQ-EXEC-22/AC11: the approver sees the warnings before the button; not being able to tell is said too.
      const flags =
        review.approvedVersion === undefined
          ? await options.actions?.flags?.({ slug, ticket, runId }, review.right.version).catch(() => null)
          : undefined;
      send(res, 200, reviewPage(slug, ticket, runId, review, csrfOf(req) ?? "", yaml, flags));
      return;
    }
    if (kind === "plan" && rest.length === 1) {
      const version = Number(rest[0]);
      const markdown = await consolePlan(root, ticket, runId, version);
      if (markdown !== undefined) send(res, 200, planPage(slug, ticket, runId, version, markdown));
      else send(res, 404, notFoundPage("No such plan version."));
      return;
    }
    if (kind === "files" && (await serveFile(res, req.method === "HEAD", join(root, ticket, runId), rest)))
      return;
    // REQ-WEB-14/AC2+AC3: an exploratory session as it runs or ran, and the screenshots of its actions.
    if (kind === "explore" && (rest.length === 1 || rest.length === 3)) {
      const runDir = join(root, ticket, runId);
      const id = rest[0] ?? "";
      if (rest.length === 3) {
        const png = rest[1] === "shot" ? await sessionScreenshot(runDir, id, rest[2] ?? "") : undefined;
        if (png === undefined) {
          send(res, 404, notFoundPage("No such screenshot."));
          return;
        }
        res.writeHead(200, {
          "content-type": "image/png",
          "content-length": String(png.length),
          "content-security-policy": FILE_POLICY,
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
        });
        res.end(png);
        return;
      }
      const live = await exploreLive(runDir, id);
      if (live === undefined) {
        send(res, 404, notFoundPage("No such exploratory session."));
        return;
      }
      const mask = await maskFor(slug);
      send(
        res,
        200,
        mask(
          exploreSessionPage(
            slug,
            ticket,
            runId,
            maskStrings(mask, live),
            options.jobs === undefined ? undefined : (csrfOf(req) ?? ""),
            // REQ-WEB-05/AC7: a running session's step controls (its run's control/step.json).
            options.actions === undefined || !live.running ? undefined : await readStepControl(runDir),
          ),
        ),
      );
      return;
    }
    // REQ-WEB-15/AC3: a run's screenshots to accept as baselines, image by image, and the current baseline images.
    if (kind === "baselines" && rest.length === 0) {
      const mask = await maskFor(slug);
      // Each string masked before it becomes HTML, so escaping never hides a secret from the masker.
      const candidates = maskStrings(mask, await runBaselines(join(root, ticket, runId)));
      send(
        res,
        200,
        mask(
          baselinesPage(
            slug,
            ticket,
            runId,
            candidates,
            options.jobs === undefined ? undefined : (csrfOf(req) ?? ""),
          ),
        ),
      );
      return;
    }
    if (kind === "baselines" && rest.length === 3 && rest[0] === "image") {
      const qaDir = await projectQaDir(slug);
      const png =
        qaDir === undefined ? undefined : await baselineImage(qaDir, `${rest[1] ?? ""}/${rest[2] ?? ""}`);
      if (png === undefined) {
        send(res, 404, notFoundPage("No such baseline."));
        return;
      }
      res.writeHead(200, {
        "content-type": "image/png",
        "content-length": String(png.length),
        "content-security-policy": FILE_POLICY,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      });
      res.end(png);
      return;
    }
    // REQ-WEB-16: the agents' tool calls of a run, a masked projection of its journal (ADR-0019).
    if (kind === "agents" && rest.length === 0) {
      const mask = await maskFor(slug);
      // Each string masked before it becomes JSON or HTML, so escaping never hides a secret from the masker.
      const calls = agentActivity(await readRunEvents(join(root, ticket, runId)), mask);
      send(
        res,
        200,
        mask(agentActivityPage(slug, ticket, runId, calls, url.searchParams.get("denied") === "1")),
      );
      return;
    }
    // REQ-WEB-05/AC3: a run's logs, filtered, and the download of one, masked.
    if (kind === "logs" && rest.length <= 1) {
      const runDir = join(root, ticket, runId);
      const mask = await maskFor(slug);
      const files = await runLogFiles(runDir);
      if (rest.length === 1) {
        const text = files.includes(rest[0] ?? "") ? await readRunLog(runDir, rest[0] ?? "") : undefined;
        if (text === undefined) {
          send(res, 404, notFoundPage("No such log."));
          return;
        }
        res.writeHead(200, {
          "content-type": "text/plain; charset=utf-8",
          "content-disposition": `attachment; filename="${(rest[0] ?? "log").replace(/[^\w.-]/g, "_")}"`,
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
        });
        res.end(mask(text));
        return;
      }
      const file = url.searchParams.get("file") ?? files[0];
      const levelParam = url.searchParams.get("level");
      const level = levelParam === "warn" || levelParam === "error" ? levelParam : undefined;
      const caseParam = url.searchParams.get("case") ?? "";
      const caseId = /^TC-\d{2,4}$/.test(caseParam) ? caseParam : undefined;
      const q = (url.searchParams.get("q") ?? "").slice(0, 200) || undefined;
      const text = file !== undefined && files.includes(file) ? await readRunLog(runDir, file) : undefined;
      const lines = text === undefined ? [] : filterLog(mask(text), { level, caseId, q });
      send(
        res,
        200,
        logsPage(slug, ticket, runId, {
          files,
          file: text === undefined ? undefined : file,
          lines,
          level,
          caseId,
          q,
        }),
      );
      return;
    }
    // REQ-WEB-05/AC1+AC4+AC5 (ADR-0020): the run's live view, its event stream and the latest screen of a case.
    if (kind === "live" && rest.length === 0) {
      const progress = await liveOf(root, slug, ticket, runId);
      if (progress === undefined) {
        send(res, 404, notFoundPage("This run has no approved plan to follow yet."));
        return;
      }
      send(
        res,
        200,
        livePage(
          slug,
          ticket,
          runId,
          progress,
          options.actions === undefined
            ? undefined
            : { csrf: csrfOf(req) ?? "", control: await readStepControl(join(root, ticket, runId)) },
        ),
        LIVE_PAGE_HEADERS,
      );
      return;
    }
    if (kind === "live" && rest.length === 1 && rest[0] === "events") {
      if (streams.size >= MAX_LIVE_STREAMS) {
        res.writeHead(503, { "content-type": "text/plain", "retry-after": "10" });
        res.end("too many live views are open\n");
        return;
      }
      if (req.method === "HEAD") {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end();
        return;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      let busy = false;
      const push = async (): Promise<void> => {
        if (busy) return;
        // A team sign-in that ended ends its live views too.
        if (team !== undefined && !signedIn(req)) {
          stopStream();
          return;
        }
        busy = true;
        try {
          const progress = await liveOf(root, slug, ticket, runId);
          if (progress === undefined) {
            stopStream();
            return;
          }
          // Masked value by value in liveOf: serializing it changes nothing a reader would need masked.
          res.write(`event: progress\ndata: ${JSON.stringify(progress)}\n\n`);
          if (progress.state === "finished" || progress.state === "stopped") stopStream();
        } finally {
          busy = false;
        }
      };
      const timer = setInterval(() => {
        void push().catch(() => {
          stopStream();
        });
      }, LIVE_INTERVAL_MS);
      timer.unref();
      streams.add(timer);
      const stopStream = (): void => {
        clearInterval(timer);
        streams.delete(timer);
        res.end();
      };
      res.on("close", () => {
        clearInterval(timer);
        streams.delete(timer);
      });
      await push();
      return;
    }
    if (kind === "live" && rest.length === 1) {
      const shot = /^(TC-\d{2,4})(\.frame)?\.png$/.exec(rest[0] ?? "");
      const caseId = shot?.[1];
      const bytes =
        caseId === undefined
          ? undefined
          : await liveScreenshot(
              join(root, ticket, runId),
              caseId,
              shot?.[2] === undefined ? "screenshot" : "frame",
            );
      if (bytes !== undefined) {
        res.writeHead(200, {
          "content-type": "image/png",
          "content-length": String(bytes.length),
          "content-security-policy": FILE_POLICY,
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
        });
        res.end(bytes);
        return;
      }
    }
    send(res, 404, notFoundPage("Not found."));
  };

  const server: Server = createServer((req, res) => {
    trayStore
      .run({ value: "" }, () => route(req, res))
      .catch(() => {
        if (!res.headersSent)
          send(res, 500, page("Error", [], `<p class="muted">The page could not be read.</p>`));
        else res.destroy();
      });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(
      team === undefined ? (options.port ?? 0) : (options.port ?? team.config.listen.port),
      team === undefined ? "127.0.0.1" : team.config.listen.host,
      () => {
        resolve();
      },
    );
  });
  const port = (server.address() as { port: number }).port;
  // A team console answers only to its public address (behind the TLS proxy); the local one to 127.0.0.1.
  hosts =
    publicUrl === undefined ? [`127.0.0.1:${String(port)}`, `localhost:${String(port)}`] : [publicUrl.host];
  // Two consoles on one machine never overwrite each other's sign-in.
  cookieName = `qj_console_${String(port)}`;
  // Where it listens, for qj watch and qj console --signin-url; no token (ADR-0020). A team console has no
  // one-time addresses: people sign in through the provider.
  if (team === undefined) {
    self.info = { schema: 1, port, prefix, pid: process.pid, startedAt: now().toISOString() };
    await writeConsoleInfo(qjHome, self.info);
  } else signinToken = undefined;
  return {
    url:
      publicUrl === undefined
        ? `http://127.0.0.1:${String(port)}${prefix}/signin?token=${signinToken ?? ""}`
        : `${publicUrl.origin}${prefix}/`,
    port,
    close: async () => {
      closed = true;
      for (const timer of cancelTimers.values()) clearTimeout(timer);
      for (const timer of streams) clearInterval(timer);
      streams.clear();
      cancelTimers.clear();
      if (team === undefined) await removeConsoleInfo(qjHome, process.pid, port);
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
