import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ConfigError } from "@qajitsu/core";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { parse } from "yaml";
import { z } from "zod";

/** Roles of the team console, lowest first (REQ-WEB-17/AC2, ADR-0023). */
export const TEAM_ROLES = ["viewer", "tester", "approver", "admin"] as const;

/** A role of a person in a project. */
export type TeamRole = (typeof TEAM_ROLES)[number];

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** An https address, or http on a loopback address (tests, a local provider). */
const secureUrl = (u: string): boolean => {
  try {
    const url = new URL(u);
    return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  } catch {
    return false;
  }
};

/** The team console's configuration (`qj console --team <file>`). */
export const TeamConfigSchema = z.strictObject({
  /** Where people open it; https, or http on a loopback address (tests, a tunnel). */
  public_url: z
    .url({ protocol: /^https?$/ })
    .refine(
      (u) => new URL(u).protocol === "https:" || LOOPBACK.has(new URL(u).hostname),
      "public_url must be https (http only on a loopback address)",
    ),
  listen: z
    .strictObject({
      host: z.string().min(1).max(100).default("127.0.0.1"),
      port: z.number().int().min(1).max(65535).default(4173),
    })
    .default({ host: "127.0.0.1", port: 4173 }),
  oidc: z.strictObject({
    issuer: z
      .url({ protocol: /^https?$/ })
      .refine(secureUrl, "the issuer must be https (http only on a loopback address)"),
    client_id: z.string().min(1).max(200),
    /** A `secret://env/NAME` reference: the console reads the environment only. */
    client_secret: z
      .string()
      .regex(/^secret:\/\/env\/[A-Za-z_][A-Za-z0-9_]*$/, "client_secret is a secret://env/NAME reference"),
    scopes: z.array(z.string().regex(/^[\w:.-]{1,64}$/)).default(["openid", "email", "profile"]),
    /** The ID token claim with the person's groups. */
    groups_claim: z
      .string()
      .regex(/^[\w:./-]{1,100}$/)
      .default("groups"),
  }),
  roles: z
    .array(
      z
        .strictObject({
          project: z.string().regex(/^(\*|[a-z0-9][a-z0-9-]{0,62})$/),
          user: z.string().min(1).max(200).optional(),
          group: z.string().min(1).max(200).optional(),
          role: z.enum(TEAM_ROLES),
        })
        .refine((r) => (r.user === undefined) !== (r.group === undefined), "a rule names a user or a group"),
    )
    .min(1),
  /** Hours a sign-in lasts (at most 12). */
  session_hours: z.number().min(0.25).max(12).default(12),
});

/** The team console's configuration. */
export type TeamConfig = z.infer<typeof TeamConfigSchema>;

/** A signed-in person. */
export interface TeamUser {
  /** The provider's subject. */
  readonly sub: string;
  /** How actions name the person: the verified e-mail, else the subject. */
  readonly name: string;
  readonly email?: string;
  readonly groups: readonly string[];
}

/**
 * Reads and checks a team configuration file.
 *
 * @throws {ConfigError} `TEAM_CONFIG_INVALID` with the problems.
 */
export async function loadTeamConfig(file: string): Promise<TeamConfig> {
  let raw: unknown;
  try {
    raw = parse(await readFile(file, "utf8")) as unknown;
  } catch (error) {
    throw new ConfigError("TEAM_CONFIG_INVALID", `${file} cannot be read as YAML.`, {
      cause: error instanceof Error ? error.message.split("\n")[0] : String(error),
    });
  }
  const parsed = TeamConfigSchema.safeParse(raw);
  if (!parsed.success)
    throw new ConfigError(
      "TEAM_CONFIG_INVALID",
      `${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      {},
    );
  return parsed.data;
}

const rank = (role: TeamRole): number => TEAM_ROLES.indexOf(role);

/**
 * A person's role in a project (REQ-WEB-17/AC2): the highest of the rules that name the project (or `*`) and the
 * person (by verified e-mail or subject, case-insensitive for e-mail) or one of their groups; undefined when none does.
 */
export function roleFor(config: TeamConfig, user: TeamUser, project: string): TeamRole | undefined {
  let best: TeamRole | undefined;
  const ids = new Set([user.sub, ...(user.email ? [user.email.toLowerCase()] : [])]);
  for (const rule of config.roles) {
    if (rule.project !== "*" && rule.project !== project) continue;
    const matches =
      (rule.user !== undefined && (ids.has(rule.user) || ids.has(rule.user.toLowerCase()))) ||
      (rule.group !== undefined && user.groups.includes(rule.group));
    if (matches && (best === undefined || rank(rule.role) > rank(best))) best = rule.role;
  }
  return best;
}

/** Whether a role is at least another. */
export const atLeast = (role: TeamRole | undefined, needed: TeamRole): boolean =>
  role !== undefined && rank(role) >= rank(needed);

/**
 * Ticket jobs that publish, file bugs, promote or write the project's baselines: decisions of an approver, answers
 * included.
 */
export const APPROVER_JOBS = new Set(["publish", "bug", "promote", "baseline"]);

/**
 * Whether a job is an approver's decision: one of {@link APPROVER_JOBS}, or an observation reported as a bug
 * (`explore bug`, REQ-WEB-14/AC3).
 *
 * @param command - The job's command.
 * @param variant - The form's variant, or the job's first argument.
 */
export const approverJob = (command: string, variant: string | undefined): boolean =>
  APPROVER_JOBS.has(command) || (command === "explore" && variant === "bug");
/** Project jobs that install or add: never in a team console (REQ-WEB-17/AC4). */
const REFUSED_PROJECT_JOBS = new Set(["setup", "init"]);

/**
 * The role a request needs in its project (REQ-WEB-17/AC2+AC4, ADR-0023), decided by code before anything runs:
 * `undefined` for a page outside any project, "refused" for what a team console never does.
 *
 * @param method - The HTTP method.
 * @param parts - The path's segments, decoded.
 * @param form - A POST's form.
 */
export function requiredRole(
  method: string,
  parts: readonly string[],
  form?: URLSearchParams,
): { readonly project?: string; readonly role: TeamRole } | "refused" | undefined {
  // Adding a project (`/add-project`) and anything outside /p/<slug> that changes something.
  if (parts[0] !== "p") {
    if (method !== "POST") return undefined;
    if (parts[0] === "jobs" && (parts[3] === "cancel" || parts[3] === "restart") && parts[1] !== undefined)
      return { project: parts[1], role: "tester" };
    if (parts[0] === "jobs" && parts[3] === "answer" && parts[1] !== undefined)
      return { project: parts[1], role: "tester" };
    return "refused";
  }
  const project = parts[1];
  if (project === undefined) return undefined;
  if (method !== "POST") return { project, role: "viewer" };
  const section = parts[2];
  if (section === "jobs") {
    const command = form?.get("command") ?? "";
    if (REFUSED_PROJECT_JOBS.has(command)) return "refused";
    // A report published to Jira (regression or release --publish) is an approver's decision, as publish is.
    if ((form?.get("publishTo") ?? "") !== "") return { project, role: "approver" };
    // Removing documents from the knowledge base changes what every agent reads: an approver's decision.
    if (command === "knowledge" && form?.get("variant") === "remove") return { project, role: "approver" };
    return { project, role: "tester" };
  }
  // Starting a run's environment locally (REQ-WEB-06/AC3) is a tester's work, as a run is.
  if (section === "local-env") return { project, role: "tester" };
  if (section === "settings" || section === "envs" || section === "secrets")
    return { project, role: "admin" };
  if (section === "t") {
    if (parts[4] === "jobs") {
      const command = form?.get("command") ?? "";
      return {
        project,
        role: approverJob(command, form?.get("variant") ?? undefined) ? "approver" : "tester",
      };
    }
    // /p/<s>/t/<T>/r/<run>/<action>
    const action = parts[6];
    if (action === "answer" || action === "step") return { project, role: "tester" };
    if (action === "approve" || action === "revise" || action === "edit")
      return { project, role: "approver" };
  }
  // Anything else that changes something needs the highest role; nothing falls through unchecked.
  return { project, role: "admin" };
}

/** A pending sign-in: what the provider must send back. */
export interface PendingSignin {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly next: string;
  readonly at: number;
}

/** The provider's endpoints from its discovery document. */
const DiscoverySchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.url({ protocol: /^https?$/ }).refine(secureUrl),
  token_endpoint: z.url({ protocol: /^https?$/ }).refine(secureUrl),
  jwks_uri: z.url({ protocol: /^https?$/ }).refine(secureUrl),
});

/** The most a provider's answer may hold (discovery, token, keys). */
const MAX_PROVIDER_BYTES = 512 * 1024;

const TokenSchema = z.object({ id_token: z.string().min(1).max(20_000) });

/** An OIDC client for the team console's sign-in (REQ-WEB-17/AC1, ADR-0023). */
export interface OidcClient {
  /** A new pending sign-in and the address to send the browser to. */
  start(next: string): Promise<{ readonly pending: PendingSignin; readonly url: string }>;
  /**
   * The person, from the code the provider sent back for a pending sign-in; the ID token is verified with the
   * provider's keys (signature, issuer, audience, expiry, nonce).
   *
   * @throws {ConfigError} `OIDC_SIGNIN_FAILED` when anything does not hold.
   */
  finish(pending: PendingSignin, code: string): Promise<TeamUser>;
}

const b64 = (bytes: Buffer): string => bytes.toString("base64url");

/**
 * Creates the OIDC client of a team console.
 *
 * @param config - The OIDC section of the team configuration.
 * @param deps - The callback address, the client secret (resolved), the fetch and the clock.
 */
export function createOidcClient(
  config: TeamConfig["oidc"],
  deps: {
    readonly redirectUri: string;
    readonly clientSecret: string;
    readonly fetch: typeof globalThis.fetch;
    readonly now: () => Date;
  },
): OidcClient {
  const fail = (why: string): never => {
    throw new ConfigError("OIDC_SIGNIN_FAILED", `Sign-in failed: ${why}.`, {});
  };
  const getJson = async (url: string, init?: RequestInit): Promise<unknown> => {
    const res = await deps.fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) fail(`${new URL(url).host} answered HTTP ${String(res.status)}`);
    if (Number(res.headers.get("content-length") ?? "0") > MAX_PROVIDER_BYTES)
      fail(`${new URL(url).host} answered too much`);
    const text = await res.text();
    if (text.length > MAX_PROVIDER_BYTES) fail(`${new URL(url).host} answered too much`);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return fail(`${new URL(url).host} answered no JSON`);
    }
  };
  let discovery: Promise<z.infer<typeof DiscoverySchema>> | undefined;
  const discover = (): Promise<z.infer<typeof DiscoverySchema>> => {
    discovery ??= getJson(`${config.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`)
      .then((json) => {
        const d = DiscoverySchema.safeParse(json);
        if (!d.success) return fail("the provider's discovery document is not valid");
        if (d.data.issuer.replace(/\/+$/, "") !== config.issuer.replace(/\/+$/, ""))
          return fail("the provider names another issuer");
        return d.data;
      })
      .catch((error: unknown) => {
        discovery = undefined;
        throw error;
      });
    return discovery;
  };
  return {
    async start(next) {
      const d = await discover();
      const pending: PendingSignin = {
        state: b64(randomBytes(24)),
        nonce: b64(randomBytes(24)),
        verifier: b64(randomBytes(32)),
        next,
        at: deps.now().getTime(),
      };
      const url = new URL(d.authorization_endpoint);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: config.client_id,
        redirect_uri: deps.redirectUri,
        scope: config.scopes.join(" "),
        state: pending.state,
        nonce: pending.nonce,
        code_challenge: b64(createHash("sha256").update(pending.verifier).digest()),
        code_challenge_method: "S256",
      }).toString();
      return { pending, url: url.toString() };
    },
    async finish(pending, code) {
      const d = await discover();
      const token = TokenSchema.safeParse(
        await getJson(d.token_endpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: deps.redirectUri,
            client_id: config.client_id,
            client_secret: deps.clientSecret,
            code_verifier: pending.verifier,
          }).toString(),
        }),
      );
      if (!token.success) return fail("the provider sent no ID token");
      const jwks = z
        .object({
          keys: z
            .array(z.looseObject({ kty: z.string() }))
            .min(1)
            .max(50),
        })
        .safeParse(await getJson(d.jwks_uri));
      if (!jwks.success) return fail("the provider's keys are not a key set");
      const keys = jwks.data as unknown as JSONWebKeySet;
      let claims: Record<string, unknown>;
      try {
        claims = (
          await jwtVerify(token.data.id_token, createLocalJWKSet(keys), {
            issuer: d.issuer,
            audience: config.client_id,
            currentDate: deps.now(),
            algorithms: ["RS256", "RS384", "RS512", "PS256", "ES256", "ES384", "EdDSA"],
          })
        ).payload;
      } catch (error) {
        return fail(`the ID token does not verify (${error instanceof Error ? error.message : "unknown"})`);
      }
      if (claims["nonce"] !== pending.nonce) return fail("the ID token belongs to another sign-in");
      const aud = claims["aud"];
      if (Array.isArray(aud) && aud.length > 1 && claims["azp"] !== config.client_id)
        return fail("the ID token was issued to another client");
      const sub = claims["sub"];
      if (typeof sub !== "string" || sub === "" || sub.length > 255)
        return fail("the ID token names no person");
      // Only an e-mail the provider verified names the person: some providers let people set their own.
      const email =
        typeof claims["email"] === "string" && claims["email_verified"] === true
          ? claims["email"]
          : undefined;
      const rawGroups = claims[config.groups_claim];
      const groups = Array.isArray(rawGroups)
        ? rawGroups.filter((g): g is string => typeof g === "string").slice(0, 200)
        : [];
      return { sub, name: (email ?? sub).slice(0, 200), ...(email ? { email } : {}), groups };
    },
  };
}
