import { execFile, spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, constants as fsConstants, openSync } from "node:fs";
import { lstat, mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ConfigError,
  JobCommandSchema,
  JobRecordSchema,
  ProjectSlugSchema,
  RunIdSchema,
  TicketKeySchema,
  createJobId,
  jobLiveness,
  jobPaths,
  maskCredentials,
  processAlive,
  readHolder,
  readJobs,
  withFileLock,
  type JobCommand,
  type JobLiveness,
  type JobPaths,
  type JobRecord,
  type StoredJob,
} from "@qajitsu/core";
import { BASELINE_KEY } from "../commands/baseline.js";

/** Commands that drive a browser or a device (ADR-0020, decisions for stage A1: at most two at once). */
export const BROWSER_COMMANDS: ReadonlySet<JobCommand> = new Set([
  "run",
  "resume",
  "explore",
  "reproduce",
  "regression",
]);

/** One line of text: no control characters, line separators or direction overrides. */
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

const FEEDBACK_KINDS = ["product-bug", "test-bug", "environment", "data"];
/** How many jobs the machine runs at once by default (`qj console --max-jobs` changes it). */
export const DEFAULT_MAX_JOBS = 6;
const MAX_BROWSER_JOBS = 2;
/** Liveness states that still hold the work (a job that does not respond might still run). */
const HOLDING: ReadonlySet<JobLiveness> = new Set(["running", "waiting", "not-responding"]);
/** The largest job log the console scans; a larger one is reported unscanned. */
const MAX_SCANNED_LOG = 64 * 1024 * 1024;

/** Starts the CLI for a job: an argument array, never a shell; output goes to the job's log. */
export type JobSpawn = (
  cmd: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly logFd: number;
  },
) => { readonly pid: number };

/** The real spawn: detached in its own process group, stdin closed, stdout and stderr to the log (ADR-0020). */
export const spawnJob: JobSpawn = (cmd, args, options) => {
  const child = nodeSpawn(cmd, [...args], {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    shell: false,
    stdio: ["ignore", options.logFd, options.logFd],
  });
  // A failed spawn reports on the next tick; without a listener it would end the console.
  child.on("error", () => undefined);
  child.unref();
  if (child.pid === undefined)
    throw new ConfigError("JOB_NOT_STARTED", "The job's process did not start.", { cmd });
  return { pid: child.pid };
};

/** The start time of the process holding a pid: ms, undefined when none does, "unknown" when it cannot be told. */
export type ProcessStart = number | undefined | "unknown";

/**
 * The start time of the process holding a pid now, from `ps` in the C locale and UTC (ADR-0020: a pid the system gave
 * to another process is never taken for the job). When `ps` fails or prints something unreadable the answer is
 * "unknown", which holds the work for the refusals and is never signalled without asking.
 */
export const processStartOf = (pid: number): Promise<ProcessStart> =>
  new Promise((resolve) => {
    execFile(
      "ps",
      ["-o", "lstart=", "-p", String(pid)],
      { timeout: 5_000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } },
      (error, stdout) => {
        const text = stdout.trim();
        // `ps -p` exits 1 with nothing printed when no process has the pid.
        if (error && text === "" && (error as { code?: unknown }).code === 1) {
          resolve(undefined);
          return;
        }
        const at = Date.parse(`${text} UTC`);
        resolve(error || Number.isNaN(at) ? "unknown" : at);
      },
    );
  });

/** Values of a console form for a job: each is checked like the CLI checks it. */
export interface JobForm {
  readonly ticket?: string | undefined;
  readonly run?: string | undefined;
  /** An environment profile name or an http(s) URL. */
  readonly env?: string | undefined;
  /** `repo=branch|tag|sha`. */
  readonly ref?: string | undefined;
  /** A pull or merge request URL. */
  readonly pr?: string | undefined;
  /** `qj bug --cases`: comma-separated case ids. */
  readonly cases?: string | undefined;
  /**
   * A project job's variant: `doctor` (none), `recommend` or `online` for `qj doctor`; `check` (the plan) or `install`
   * (after a person confirmed that plan) for `qj setup`.
   */
  readonly variant?: string | undefined;
  /** `qj setup` install: the hash of the plan the person read (from that check job's output). */
  readonly planHash?: string | undefined;
  /** `qj init` (REQ-WEB-13/AC2): the new project's name and init's answers. */
  readonly slug?: string | undefined;
  readonly jiraUrl?: string | undefined;
  readonly projectKey?: string | undefined;
  readonly envUrl?: string | undefined;
  /** `qj explore` (REQ-WEB-14/AC1): what to explore and the time box in minutes. */
  readonly goal?: string | undefined;
  readonly timeBox?: string | undefined;
  /** `qj explore promote` (REQ-WEB-14/AC3): the session and the observation to propose as a case. */
  readonly session?: string | undefined;
  readonly observation?: string | undefined;
  /** `qj feedback` (REQ-WEB-15/AC2): the FAILED case, what it really was, or an escaped defect; with a note. */
  readonly caseId?: string | undefined;
  readonly kind?: string | undefined;
  readonly escaped?: string | undefined;
  /** `qj note` text, or the note of a feedback. */
  readonly note?: string | undefined;
  /**
   * The run's folder, set by the console from the validated ticket and run, never from the form: what
   * `qj verify-report` and `qj reproduce` read (REQ-WEB-15/AC4).
   */
  readonly runDir?: string | undefined;
  /** `qj release` (REQ-WEB-15/AC1): the fix version or, with the `sprint` variant, the sprint. */
  readonly name?: string | undefined;
  /** `--publish <ticket>` of regression and release: the report goes there after a preview the person answers. */
  readonly publishTo?: string | undefined;
  /** `qj regression --packs`: ticket keys. */
  readonly packs?: string | undefined;
  /** `qj knowledge search` text, the file or folder `add` reads, or the source or file `remove` drops. */
  readonly query?: string | undefined;
  readonly tag?: string | undefined;
  readonly limit?: string | undefined;
  /** `qj baseline accept --key` (REQ-WEB-15/AC3): the one screenshot a person accepts. */
  readonly baselineKey?: string | undefined;
  /**
   * The project's folder, set by the console, never from the form: `knowledge add` from the console reads only inside
   * it (REQ-WEB-15/AC1, invariant 8).
   */
  readonly projectDir?: string | undefined;
}

const invalid = (message: string): never => {
  throw new ConfigError("JOB_FORM_INVALID", message, {});
};

/** Whether a value holds whitespace or a control character (a parser would quietly drop some of them). */
const hasSpaceOrControl = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || /\s/.test(value.charAt(i))) return true;
  }
  return false;
};

/** An http(s) address without credentials, spaces or control characters, as the parser reads it. */
const httpUrl = (value: string, what: string): string => {
  if (value.length > 2000 || hasSpaceOrControl(value)) invalid(`${what} is not a plain http(s) address.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalid(`${what} is not a plain http(s) address.`);
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username !== "" || url.password !== "")
    invalid(`${what} is an http(s) address without a user or password.`);
  return url.href;
};

/** A git reference by git's own rules: no leading dash, no `..`, `//`, trailing `/` or `.lock`. */
const gitRef = (ref: string): boolean =>
  /^[\w][\w./-]{0,199}$/.test(ref) && !ref.includes("..") && !ref.includes("//") && !/(\/|\.lock)$/.test(ref);

/** A note or reason: one line of 1 to `max` characters, or undefined when the field is empty. */
function oneLine(value: string | undefined, max: number, what: string): string | undefined {
  const text = (value ?? "").trim();
  if (text === "") return undefined;
  if (text.length > max || UNPRINTABLE.test(text))
    return invalid(`${what} is one line of at most ${String(max)} characters.`);
  return text;
}

const envArg = (env: string): string =>
  `--env=${/^[a-z0-9][a-z0-9_-]{0,39}$/.test(env) ? env : httpUrl(env, "The environment")}`;

/** `--publish=<ticket>` when the form names one: the CLI shows the report and asks before it posts (never `--yes`). */
function publishArg(form: JobForm): string[] {
  if (form.publishTo === undefined || form.publishTo === "") return [];
  if (!TicketKeySchema.safeParse(form.publishTo).success)
    return invalid("Publish to a ticket key like SHOP-482.");
  return [`--publish=${form.publishTo}`];
}

/**
 * The arguments of the project workflows (REQ-WEB-15/AC1): regression packs, release readiness, the application map and
 * the knowledge base, as the CLI commands with their checks; free text always after `--`, never `--yes`. Undefined for
 * every other command.
 */
function projectWorkflowArgs(command: JobCommand, form: JobForm): string[] | undefined {
  if (command === "map") return [];
  if (command === "regression") {
    const args: string[] = [];
    if (form.env !== undefined && form.env !== "") args.push(envArg(form.env));
    if (form.packs !== undefined && form.packs !== "") {
      if (!form.packs.split(",").every((k) => TicketKeySchema.safeParse(k).success))
        return invalid("Packs are ticket keys like SHOP-482,SHOP-490.");
      args.push(`--packs=${form.packs}`);
    }
    if (form.ref !== undefined && form.ref !== "") {
      if (!gitRef(form.ref)) return invalid("The reference is a branch, tag or commit.");
      args.push(`--ref=${form.ref}`);
    }
    return [...args, ...publishArg(form)];
  }
  if (command === "release") {
    const name = oneLine(form.name, 80, "A release name");
    if (name === undefined) return invalid("Name the fix version, e.g. 2.4.0, or the sprint.");
    const sprint = form.variant === "sprint" ? ["--sprint"] : [];
    if (form.variant !== undefined && form.variant !== "" && form.variant !== "sprint")
      return invalid("A release is a fix version or a sprint.");
    return [...sprint, ...publishArg(form), "--", name];
  }
  if (command === "knowledge") {
    const tags = (): string[] => {
      if (form.tag === undefined || form.tag === "") return [];
      if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(form.tag)) return invalid("A tag is letters, digits, - and _.");
      return [`--tag=${form.tag}`];
    };
    if (form.variant === "qa-knowledge") return ["add", "--qa-knowledge", ...tags()];
    const text = oneLine(form.query, 1000, "The text");
    if (text === undefined) return invalid("Say what to add, remove or search.");
    if (form.variant === "add") {
      // From the console only a file or folder of the project, named relative to it: never the home folder or the
      // machine's other files, whose secrets would reach the embedder and the agents.
      if (form.projectDir === undefined) return invalid("Documents are added from the project's folder.");
      if (
        isAbsolute(text) ||
        text.startsWith("~") ||
        text.includes("\\") ||
        text.split("/").some((part) => part === ".." || part === "") ||
        text === "."
      )
        return invalid("Name a file or folder inside the project, relative to it, e.g. docs/payments.");
      return ["add", ...tags(), "--", join(form.projectDir, text)];
    }
    if (form.variant === "remove") return ["remove", "--", text];
    if (form.variant === "search") {
      const limit =
        form.limit === undefined || form.limit === ""
          ? []
          : /^\d{1,2}$/.test(form.limit) && Number(form.limit) >= 1
            ? [`--limit=${form.limit}`]
            : invalid("Show 1 to 99 results.");
      return ["search", ...tags(), ...limit, "--", text];
    }
    return invalid("The knowledge base adds, removes or searches.");
  }
  return undefined;
}

/**
 * The arguments of the workflow jobs of a ticket (REQ-WEB-15/AC2+AC4): promote, feedback and note with the CLI's own
 * confirmations (never `--yes`), and verify-report and reproduce of a run folder the console named. Undefined for
 * every other command.
 */
function workflowArgs(command: JobCommand, ticket: string, form: JobForm): string[] | undefined {
  const run = (): string[] => {
    if (form.run === undefined || form.run === "") return [];
    if (!RunIdSchema.safeParse(form.run).success) invalid("The run is an id like 20261209-1500-k7f3.");
    return [`--run=${form.run}`];
  };
  if (command === "verify-report" || command === "reproduce") {
    if (form.runDir === undefined || !RunIdSchema.safeParse(form.run).success)
      return invalid("Choose the run to check.");
    if (command === "verify-report") return [form.runDir];
    if (form.env === undefined || form.env === "") return [form.runDir];
    return [
      form.runDir,
      `--env=${/^[a-z0-9][a-z0-9_-]{0,39}$/.test(form.env) ? form.env : httpUrl(form.env, "The environment")}`,
    ];
  }
  if (command === "export") return [ticket, ...run()];
  if (command === "baseline") {
    // One image per job, from one named run; the CLI still asks before it writes .qa/baselines/ (never --yes).
    if (!RunIdSchema.safeParse(form.run).success) return invalid("Choose the run of the screenshot.");
    if (!BASELINE_KEY.test(form.baselineKey ?? ""))
      return invalid("Name the screenshot by its baseline key.");
    if (form.variant !== "new" && form.variant !== "changed")
      return invalid("A screenshot is new (no baseline) or changed.");
    return [
      "accept",
      ticket,
      `--run=${form.run ?? ""}`,
      `--key=${form.baselineKey ?? ""}`,
      ...(form.variant === "changed" ? ["--include-failed"] : []),
    ];
  }
  if (command === "note") {
    const text = oneLine(form.note, 2000, "A note");
    if (text === undefined) return invalid("Write the note.");
    // After `--` the text is never read as an option, whatever it starts with.
    return [ticket, "--", text];
  }
  if (command === "feedback") {
    const note = oneLine(form.note, 2000, "The note");
    const tail = note === undefined ? [] : [`--note=${note}`];
    if (form.variant === "escaped") {
      if (!TicketKeySchema.safeParse(form.escaped).success)
        return invalid("The escaped defect is a key like SHOP-512.");
      return [ticket, ...run(), `--escaped=${form.escaped ?? ""}`, ...tail];
    }
    if (!/^TC-\d{2,4}$/.test(form.caseId ?? "")) return invalid("Name the FAILED case, e.g. TC-02.");
    if (!FEEDBACK_KINDS.includes(form.kind ?? ""))
      return invalid("Say what it was: product-bug, test-bug, environment or data.");
    return [ticket, ...run(), `--case=${form.caseId ?? ""}`, `--is=${form.kind ?? ""}`, ...tail];
  }
  if (command === "promote") {
    const args = [ticket, ...run()];
    if (form.cases !== undefined && form.cases !== "") {
      if (!/^TC-\d{2,4}(,TC-\d{2,4})*$/.test(form.cases)) return invalid("Cases are like TC-01,TC-03.");
      args.push(`--cases=${form.cases}`);
    }
    if (form.variant === "dry-run") args.push("--dry-run");
    else if (form.variant !== undefined && form.variant !== "")
      return invalid("Promote proposes the cases, or writes the pack only (dry run).");
    // Never --yes: the push waits for the person's confirmation in the console, as in a terminal.
    return args;
  }
  return undefined;
}

/**
 * The CLI arguments of a job from a console form (ADR-0020, decision 7): the ticket first, then `--opt=value`, so no
 * value is ever read as another option. Every value is checked with the CLI's own rules first.
 *
 * @throws {ConfigError} `JOB_FORM_INVALID` when a value is not valid; the console shows it and starts nothing.
 */
export function jobArgs(command: JobCommand, form: JobForm): string[] {
  JobCommandSchema.parse(command);
  // REQ-WEB-13: project jobs take no ticket; only these variants, never a free option.
  if (command === "doctor") {
    const variant = form.variant ?? "";
    if (variant === "") return [];
    if (variant === "recommend" || variant === "online") return [`--${variant}`];
    return invalid("Doctor checks the project, or recommends, or tests the connections (online).");
  }
  // REQ-WEB-13/AC2: qj init with the form's answers, never asking (the console is not a terminal), never relinking.
  if (command === "init") {
    if (!ProjectSlugSchema.safeParse(form.slug).success)
      return invalid("A project name is lowercase letters, digits and dashes, e.g. shop-web.");
    // --no-use: adding a project from the console does not change the terminal's active project.
    const args = [form.slug ?? "", "--yes", "--no-use"];
    if (form.jiraUrl !== undefined && form.jiraUrl !== "")
      args.push(`--jira-url=${httpUrl(form.jiraUrl, "The Jira address")}`);
    if (form.projectKey !== undefined && form.projectKey !== "") {
      if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(form.projectKey))
        invalid("The Jira project key is like SHOP or BANK_2.");
      args.push(`--project-key=${form.projectKey}`, `--jira-prefix=${form.projectKey}`);
    }
    if (form.envUrl !== undefined && form.envUrl !== "")
      args.push(`--env-url=${httpUrl(form.envUrl, "The test environment")}`);
    return args;
  }
  if (command === "setup") {
    if (form.variant === "check") return ["--check"];
    // The installation a person confirmed after reading the plan (licences accepted on their behalf, as listed).
    if (form.variant === "install") {
      if (!/^[0-9a-f]{64}$/.test(form.planHash ?? ""))
        return invalid("Tools are installed only from the plan a finished check printed.");
      return ["--yes", `--plan-hash=${form.planHash ?? ""}`];
    }
    return invalid("Setup shows its plan first (check), then installs it after a confirmation.");
  }
  const project = projectWorkflowArgs(command, form);
  if (project !== undefined) return project;
  const ticket = TicketKeySchema.safeParse(form.ticket);
  if (!ticket.success) return invalid("The ticket is a Jira key like SHOP-482.");
  // REQ-WEB-06/AC3: a run's environment built locally, held up while the job runs; stopping the job stops it. Never
  // --detach (containers nobody watches) and never --set.
  if (command === "env") {
    if (form.variant !== "up") return invalid("A local environment is started with up.");
    const foreign = [
      form.goal,
      form.timeBox,
      form.env,
      form.ref,
      form.pr,
      form.cases,
      form.session,
      form.observation,
      form.caseId,
      form.kind,
      form.escaped,
      form.note,
      form.baselineKey,
    ];
    if (foreign.some((v) => v !== undefined && v !== ""))
      return invalid("A local environment takes a run only.");
    if (form.run === undefined || form.run === "") return ["up", ticket.data];
    const run = RunIdSchema.safeParse(form.run);
    if (!run.success) return invalid("The run is an id like 20261209-1500-k7f3.");
    return ["up", ticket.data, `--run=${run.data}`];
  }
  // REQ-WEB-14: explore takes its own fields only, never a free option.
  if (command === "explore") {
    if (
      form.variant !== undefined &&
      form.variant !== "" &&
      form.variant !== "promote" &&
      form.variant !== "bug"
    )
      return invalid("Explore starts a session, proposes an observation (promote) or reports it as a bug.");
    const foreign =
      form.variant === "promote" || form.variant === "bug"
        ? [form.goal, form.timeBox, form.env, form.ref, form.pr, form.cases]
        : [form.ref, form.pr, form.cases, form.session, form.observation];
    if (foreign.some((v) => v !== undefined && v !== ""))
      return invalid(
        "Explore takes a goal, an environment, a run and a time box; promote a session and an observation.",
      );
  }
  // REQ-WEB-14/AC3: an observation proposed as a draft case of the ticket's next plan version.
  // REQ-WEB-14/AC3: or reported as a bug, after the person's create, link or skip on the job's page (never --yes).
  if (command === "explore" && (form.variant === "promote" || form.variant === "bug")) {
    if (!/^S\d{2,3}$/.test(form.session ?? "") || !/^O\d{1,3}$/.test(form.observation ?? ""))
      return invalid("Propose an observation of a session, e.g. O1 of S01.");
    const run = RunIdSchema.safeParse(form.run);
    if (!run.success) return invalid("The run is an id like 20261209-1500-k7f3.");
    return [
      form.variant,
      ticket.data,
      `--session=${form.session ?? ""}`,
      `--observation=${form.observation ?? ""}`,
      `--run=${run.data}`,
    ];
  }
  const workflow = workflowArgs(command, ticket.data, form);
  if (workflow !== undefined) return workflow;
  const args: string[] = [ticket.data];
  // REQ-WEB-14/AC1: an exploratory session's goal and time box.
  if (command === "explore") {
    const goal = (form.goal ?? "").trim();
    // One line: no control characters, line separators or direction overrides.
    // eslint-disable-next-line no-control-regex
    const unprintable = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
    if (goal.length < 3 || goal.length > 1000 || unprintable.test(goal))
      return invalid("Say what to explore in one line, e.g. checkout around the terms change.");
    args.push(`--goal=${goal}`);
    if (form.timeBox !== undefined && form.timeBox !== "") {
      if (!/^\d{1,3}$/.test(form.timeBox) || Number(form.timeBox) < 1 || Number(form.timeBox) > 240)
        return invalid("The time box is 1 to 240 minutes.");
      args.push(`--time-box=${form.timeBox}`);
    }
  }
  if (form.run !== undefined && form.run !== "") {
    const run = RunIdSchema.safeParse(form.run);
    if (!run.success) invalid("The run is an id like 20261209-1500-k7f3.");
    args.push(`--run=${form.run}`);
  }
  if (form.env !== undefined && form.env !== "")
    args.push(
      `--env=${/^[a-z0-9][a-z0-9_-]{0,39}$/.test(form.env) ? form.env : httpUrl(form.env, "The environment")}`,
    );
  if (form.ref !== undefined && form.ref !== "") {
    const [repo = "", ref = ""] = form.ref.split(/=(.*)/s);
    if (!/^[a-z0-9][\w.-]{0,63}$/i.test(repo) || !gitRef(ref))
      invalid("A reference is repo=branch, tag or commit.");
    args.push(`--ref=${form.ref}`);
  }
  if (form.pr !== undefined && form.pr !== "")
    args.push(`--pr=${httpUrl(form.pr, "The pull or merge request")}`);
  if (form.cases !== undefined && form.cases !== "") {
    if (!/^TC-\d{2,4}(,TC-\d{2,4}){0,49}$/.test(form.cases)) invalid("Cases are ids like TC-01,TC-03.");
    args.push(`--cases=${form.cases}`);
  }
  return args;
}

/**
 * The hash of the tools plan a finished `qj setup --check` job of the project printed (REQ-WEB-13/AC6), so an
 * installation is bound to the plan the person read: setup then installs nothing if the plan changed.
 *
 * @param qjHome - The QAJitsu home.
 * @param slug - The project.
 * @param id - The check job's id, as the Install form sends it.
 * @returns the hash, or why that job is not a plan to install from
 */
export async function setupPlanHash(
  qjHome: string,
  slug: string,
  id: string,
): Promise<{ readonly ok: true; readonly hash: string } | { readonly ok: false; readonly reason: string }> {
  const refused = { ok: false, reason: "Install from the page of a tools check that ended well." } as const;
  let paths: JobPaths;
  try {
    paths = jobPaths(qjHome, slug, id);
  } catch {
    return refused;
  }
  const stored = (await readJobs(qjHome)).find((j) => j.project === slug && j.id === id);
  const job = stored?.job;
  if (
    stored?.problem !== undefined ||
    job?.command !== "setup" ||
    job.args.join(" ") !== "--check" ||
    stored?.state?.end?.code !== 0
  )
    return refused;
  const output = await readFile(paths.output, "utf8").catch(() => "");
  const hash = [...output.matchAll(/^Plan hash: ([0-9a-f]{64})$/gm)].at(-1)?.[1];
  return hash === undefined ? refused : { ok: true, hash };
}

/** A job with what the console can tell about its process. */
export interface ConsoleJob extends StoredJob {
  readonly liveness?: JobLiveness;
}

/**
 * Every job of every project with its liveness (REQ-WEB-12/AC2+AC4): after a console restart, live jobs show as
 * running again and dead ones as interrupted; a job whose process cannot be told shows as not responding. A job that
 * cannot be read carries its problem and no liveness.
 */
export async function listJobs(
  qjHome: string,
  now: () => Date,
  processStart: (pid: number) => ProcessStart | Promise<ProcessStart>,
): Promise<ConsoleJob[]> {
  const out: ConsoleJob[] = [];
  for (const stored of await readJobs(qjHome)) {
    if (stored.job === undefined || stored.problem !== undefined) {
      out.push(stored);
      continue;
    }
    const start = await processStart(stored.job.pid);
    out.push({
      ...stored,
      liveness:
        start === "unknown" && stored.state?.end === undefined
          ? "not-responding"
          : jobLiveness({
              job: stored.job,
              state: stored.state,
              now: now(),
              processStart: () => (start === "unknown" ? undefined : start),
            }),
    });
  }
  return out;
}

/** The outcome of starting a job: the job, or why it was refused (nothing started). */
export type StartResult =
  { readonly ok: true; readonly job: JobRecord } | { readonly ok: false; readonly reason: string };

const describe = (j: ConsoleJob): string =>
  `${j.project}/${j.id} (${j.job?.command ?? "?"}${j.job?.ticket ? ` ${j.job.ticket}` : ""})`;

/** Writes a file atomically, readable by its owner only. */
const writePrivate = async (path: string, text: string): Promise<void> => {
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, text, { mode: 0o600, flag: "wx" });
  await rename(temp, path);
};

const uid = (): number | undefined => (typeof process.getuid === "function" ? process.getuid() : undefined);

/** Creates the folders on the way to a project's jobs and checks each is a real folder of this user nobody else writes. */
async function jobsFolder(qjHome: string, slug: string): Promise<string | undefined> {
  const dir = join(qjHome, "projects", slug, "jobs");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const me = uid();
  for (const part of [join(qjHome, "projects"), join(qjHome, "projects", slug), dir]) {
    const info = await lstat(part);
    if (!info.isDirectory() || (info.mode & 0o022) !== 0 || (me !== undefined && info.uid !== me))
      return `${part} is not a private folder of this user; fix: chmod 700 ${part}`;
  }
  return undefined;
}

/** One start at a time in this console; the file lock keeps two consoles of one home apart too. */
let startQueue: Promise<unknown> = Promise.resolve();

/**
 * Starts a job (REQ-WEB-12/AC1–AC3, ADR-0020). Starts are checked and made one at a time, so the refusals hold: the
 * same work already running, a live process holding the run, the machine running as many jobs as it may (two that
 * drive a browser or device), a jobs folder others can write, or a record that would not read back. A refused job is
 * never queued and nothing of it starts. Otherwise the CLI is started detached with `--project` and the arguments
 * from the form, `QAJITSU_JOB_DIR` naming its private folder and its output going to the job's log; `job.json`
 * records the command, the arguments and who started it, never the environment.
 */
export function startJob(input: {
  readonly qjHome: string;
  readonly slug: string;
  readonly command: JobCommand;
  readonly form: JobForm;
  /** The run folder, to refuse a run whose lock a live process holds. */
  readonly runDir?: string;
  /** The project's folder, for the jobs that read files of the project (knowledge add). */
  readonly projectDir?: string;
  readonly user: string;
  /** Who starts it: a person in the console (default) or an external agent through MCP. */
  readonly via?: "console" | "mcp";
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly now: () => Date;
  readonly random: () => number;
  readonly maxJobs?: number;
  readonly spawn?: JobSpawn;
  readonly processStart?: (pid: number) => ProcessStart | Promise<ProcessStart>;
  /** The CLI's entry point; by default the one next to this file. */
  readonly binPath?: string;
}): Promise<StartResult> {
  const next = startQueue.then(
    () => withFileLock(join(input.qjHome, "console-jobs.lock"), () => startNow(input)),
    () => withFileLock(join(input.qjHome, "console-jobs.lock"), () => startNow(input)),
  );
  startQueue = next.catch(() => undefined);
  return next;
}

async function startNow(input: Parameters<typeof startJob>[0]): Promise<StartResult> {
  let args: string[];
  try {
    args = jobArgs(input.command, { ...input.form, runDir: input.runDir, projectDir: input.projectDir });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const ticket = input.form.ticket;
  const runId = input.form.run === "" ? undefined : input.form.run;
  const processStart = input.processStart ?? processStartOf;
  const live = (await listJobs(input.qjHome, input.now, processStart)).filter(
    (j) => j.liveness !== undefined && HOLDING.has(j.liveness),
  );
  const same = live.find(
    (j) =>
      j.project === input.slug &&
      j.job?.command === input.command &&
      j.job.ticket === ticket &&
      j.job.runId === runId &&
      // A project job (doctor, setup) is the same work only with the same options: a check may run beside a plan.
      (ticket !== undefined || j.job.args.join("\0") === args.join("\0")),
  );
  if (same) return { ok: false, reason: `The same work already runs as job ${describe(same)}.` };
  if (input.runDir !== undefined)
    for (const lock of ["run.lock", "env.lock"]) {
      const holder = await readHolder(join(input.runDir, lock));
      if (holder !== undefined && processAlive(holder))
        return {
          ok: false,
          reason: `Process ${String(holder)} holds this run (${lock}); wait for it or stop it. A lock left by a process that is gone is taken over by the next qj command on the run.`,
        };
    }
  const maxJobs = input.maxJobs ?? DEFAULT_MAX_JOBS;
  if (live.length >= maxJobs)
    return {
      ok: false,
      reason: `This machine runs ${String(live.length)} jobs, its limit: ${live.map(describe).join(", ")}.`,
    };
  const browsers = live.filter(
    (j) =>
      j.job !== undefined &&
      BROWSER_COMMANDS.has(j.job.command) &&
      !(j.job.command === "explore" && ["promote", "bug"].includes(j.job.args[0] ?? "")),
  );
  // Proposing or reporting an observation drives no browser: it only waits for the person.
  const drivesBrowser =
    BROWSER_COMMANDS.has(input.command) &&
    !(input.command === "explore" && ["promote", "bug"].includes(args[0] ?? ""));
  if (drivesBrowser && browsers.length >= MAX_BROWSER_JOBS)
    return {
      ok: false,
      reason: `${String(MAX_BROWSER_JOBS)} jobs already drive a browser or device: ${browsers.map(describe).join(", ")}.`,
    };

  const id = createJobId(input.now(), input.random);
  // The record is checked before anything starts: a job the console could not read back would escape every limit.
  const record = JobRecordSchema.safeParse({
    schema: 1,
    id,
    project: input.slug,
    command: input.command,
    args,
    ...(ticket === undefined ? {} : { ticket }),
    ...(runId === undefined ? {} : { runId }),
    startedBy: { via: input.via ?? "console", user: input.user },
    startedAt: input.now().toISOString(),
    pid: 1,
  });
  if (!record.success) return { ok: false, reason: "The job could not be recorded; nothing was started." };
  const loose = await jobsFolder(input.qjHome, input.slug);
  if (loose !== undefined) return { ok: false, reason: loose };
  const paths = jobPaths(input.qjHome, input.slug, id);
  await mkdir(paths.dir, { mode: 0o700 });
  const logFd = openSync(paths.output, "ax", 0o600);
  let pid: number;
  try {
    pid = (input.spawn ?? spawnJob)(
      process.execPath,
      [
        input.binPath ?? fileURLToPath(new URL("../bin.js", import.meta.url)),
        // qj init creates the project the others name.
        ...(input.command === "init" ? [] : ["--project", input.slug]),
        input.command,
        ...args,
      ],
      {
        cwd: input.cwd,
        // QAJITSU_JOB_VIA is set here only, never from a form: an agent's job reads its goal as data (REQ-GEN-16).
        env: { ...input.env, QAJITSU_JOB_DIR: paths.dir, QAJITSU_JOB_VIA: input.via ?? "console" },
        logFd,
      },
    ).pid;
  } finally {
    closeSync(logFd);
  }
  const job: JobRecord = { ...record.data, pid };
  try {
    await writePrivate(paths.record, `${JSON.stringify(job, null, 2)}\n`);
  } catch (error) {
    // A job nothing tracks must not run: its process group is stopped.
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      // Already gone.
    }
    throw error;
  }
  return { ok: true, job };
}

/** What the end-of-job scan did. */
export type LogScan = "redacted" | "clean" | "unscanned";

/**
 * Scans the log of a job that has ended for credentials once more (ADR-0020): the job masks what it writes, but a tool
 * it started may have printed past it. Run after the job's process has ended and its output is drained. A log that is
 * a link, not this user's private file or too large is reported unscanned and left alone.
 */
export async function scanEndedJobLog(paths: JobPaths): Promise<LogScan> {
  let handle;
  try {
    handle = await open(paths.output, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch {
    return "unscanned";
  }
  let log: string;
  try {
    const info = await handle.stat();
    const me = uid();
    if (!info.isFile() || info.size > MAX_SCANNED_LOG || (me !== undefined && info.uid !== me))
      return "unscanned";
    log = await handle.readFile("utf8");
  } catch {
    return "unscanned";
  } finally {
    await handle.close();
  }
  const masked = maskCredentials(log);
  if (masked === log) return "clean";
  await writePrivate(paths.output, masked);
  return "redacted";
}
