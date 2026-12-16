import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { loadTeamConfig } from "./team.js";
import {
  createOidcClient,
  requiredRole,
  roleFor,
  TeamConfigSchema,
  type TeamConfig,
  type TeamUser,
} from "./team.js";

const ISSUER = "https://login.example.test";
const config = (extra: Partial<Record<string, unknown>> = {}): TeamConfig =>
  TeamConfigSchema.parse({
    public_url: "https://qa.example.test",
    oidc: { issuer: ISSUER, client_id: "qajitsu", client_secret: "secret://env/QJ_OIDC_SECRET" },
    roles: [
      { project: "*", group: "qa-team", role: "tester" },
      { project: "shop", user: "Lead@Example.test", role: "approver" },
      { project: "*", user: "admin-sub", role: "admin" },
      { project: "bank", user: "viewer@example.test", role: "viewer" },
    ],
    ...extra,
  });
const person = (over: Partial<TeamUser> = {}): TeamUser => ({ sub: "s1", name: "x", groups: [], ...over });

describe("team console configuration and roles (REQ-WEB-17/AC2, ADR-0023)", () => {
  it("REQ-WEB-17/AC1+AC4: https only (http on loopback), the client secret only from the environment, rules name a user or a group", () => {
    expect(() => config({ public_url: "http://qa.example.test" })).toThrow(/https/);
    // A provider reached over plain http could swap its keys: the issuer is https too.
    expect(() =>
      config({
        oidc: {
          issuer: "http://login.example.test",
          client_id: "q",
          client_secret: "secret://env/QJ_OIDC_SECRET",
        },
      }),
    ).toThrow(/issuer must be https/);
    expect(config({ public_url: "http://127.0.0.1:4173" }).public_url).toBe("http://127.0.0.1:4173");
    expect(() =>
      config({ oidc: { issuer: ISSUER, client_id: "q", client_secret: "secret://vault/x#y" } }),
    ).toThrow(/secret:\/\/env/);
    expect(() =>
      config({ oidc: { issuer: ISSUER, client_id: "q", client_secret: "plain-secret-value" } }),
    ).toThrow();
    expect(() => config({ roles: [{ project: "*", role: "admin" }] })).toThrow(/user or a group/);
    expect(() => config({ roles: [{ project: "*", user: "a", group: "b", role: "admin" }] })).toThrow();
    expect(() => config({ session_hours: 48 })).toThrow();
  });

  it("REQ-WEB-17/AC2: the highest matching rule wins; no rule means no access to the project", () => {
    const c = config();
    expect(roleFor(c, person({ groups: ["qa-team"] }), "shop")).toBe("tester");
    expect(roleFor(c, person({ email: "lead@example.test", groups: ["qa-team"] }), "shop")).toBe("approver");
    expect(roleFor(c, person({ email: "lead@example.test" }), "bank")).toBeUndefined();
    expect(roleFor(c, person({ sub: "admin-sub" }), "anything")).toBe("admin");
    expect(roleFor(c, person({ email: "viewer@example.test" }), "bank")).toBe("viewer");
    // A group named like a user does not match a user rule.
    expect(roleFor(c, person({ groups: ["admin-sub"] }), "shop")).toBeUndefined();
  });

  it("REQ-WEB-17/AC2+AC4: code decides the role of every change; installing tools and adding projects are refused", () => {
    const form = (o: Record<string, string>) => new URLSearchParams(o);
    expect(requiredRole("GET", ["p", "shop", "t", "SHOP-1"])).toEqual({ project: "shop", role: "viewer" });
    expect(requiredRole("POST", ["p", "shop", "t", "SHOP-1", "jobs"], form({ command: "run" }))).toEqual({
      project: "shop",
      role: "tester",
    });
    for (const command of ["publish", "bug", "promote", "baseline"])
      expect(requiredRole("POST", ["p", "shop", "t", "SHOP-1", "jobs"], form({ command }))).toEqual({
        project: "shop",
        role: "approver",
      });
    for (const action of ["approve", "revise", "edit"])
      expect(requiredRole("POST", ["p", "shop", "t", "SHOP-1", "r", "20261216-1000-abcd", action])).toEqual({
        project: "shop",
        role: "approver",
      });
    for (const section of ["settings", "envs", "secrets"])
      expect(requiredRole("POST", ["p", "shop", section, "x"])).toEqual({ project: "shop", role: "admin" });
    expect(requiredRole("POST", ["p", "shop", "jobs"], form({ command: "setup", variant: "install" }))).toBe(
      "refused",
    );
    expect(requiredRole("POST", ["projects", "add"])).toBe("refused");
    expect(
      requiredRole("POST", ["p", "shop", "jobs"], form({ command: "knowledge", variant: "remove" })),
    ).toEqual({
      project: "shop",
      role: "approver",
    });
    // Reporting an exploratory observation as a bug files it in Jira: an approver's decision too.
    expect(
      requiredRole(
        "POST",
        ["p", "shop", "t", "SHOP-1", "jobs"],
        form({ command: "explore", variant: "bug" }),
      ),
    ).toEqual({ project: "shop", role: "approver" });
    expect(
      requiredRole(
        "POST",
        ["p", "shop", "t", "SHOP-1", "jobs"],
        form({ command: "explore", variant: "promote" }),
      ),
    ).toEqual({ project: "shop", role: "tester" });
    // A regression or release report published to Jira is an approver's decision, as publish is.
    for (const command of ["regression", "release"])
      expect(requiredRole("POST", ["p", "shop", "jobs"], form({ command, publishTo: "SHOP-9" }))).toEqual({
        project: "shop",
        role: "approver",
      });
    expect(requiredRole("POST", ["p", "shop", "jobs"], form({ command: "regression" }))).toEqual({
      project: "shop",
      role: "tester",
    });
    // Starting, stopping and restarting a run's local environment is a tester's work, as a run is.
    expect(requiredRole("POST", ["p", "shop", "local-env"])).toEqual({ project: "shop", role: "tester" });
    expect(requiredRole("POST", ["jobs", "shop", "20261216-100000-abcd", "restart"])).toEqual({
      project: "shop",
      role: "tester",
    });
    // Anything unknown that changes something needs the highest role.
    expect(requiredRole("POST", ["p", "shop", "something-new"])).toEqual({ project: "shop", role: "admin" });
  });
});

/** A fake provider: discovery, token endpoint and keys, with ID tokens signed by a real key. */
const provider = async (claims: (nonce: string) => Record<string, unknown>, sign = true) => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const posted: URLSearchParams[] = [];
  let nonce = "";
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url === `${ISSUER}/.well-known/openid-configuration`)
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
      });
    if (url === `${ISSUER}/jwks`) return Response.json({ keys: [jwk] });
    if (url === `${ISSUER}/token`) {
      posted.push(new URLSearchParams(typeof init?.body === "string" ? init.body : ""));
      const body = claims(nonce);
      const token = await new SignJWT(body)
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(ISSUER)
        .setAudience(Array.isArray(body["aud"]) ? (body["aud"] as string[]) : "qajitsu")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(sign ? privateKey : other.privateKey);
      return Response.json({ id_token: token, access_token: "fictional-access" });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch, posted, setNonce: (n: string) => (nonce = n) };
};

describe("team console sign-in through OIDC (REQ-WEB-17/AC1)", () => {
  const client = (fetch: typeof globalThis.fetch) =>
    createOidcClient(config().oidc, {
      redirectUri: "https://qa.example.test/oidc/callback",
      clientSecret: "fictional-client-secret",
      fetch,
      now: () => new Date(),
    });

  it("REQ-WEB-17/AC1: the code flow uses PKCE, state and nonce, and the person comes from a verified ID token", async () => {
    const p = await provider((nonce) => ({
      sub: "u-42",
      email: "tester@example.test",
      email_verified: true,
      nonce,
      groups: ["qa-team"],
    }));
    const c = client(p.fetch);
    const { pending, url } = await c.start("/p/shop");
    const authorize = new URL(url);
    expect(authorize.origin + authorize.pathname).toBe(`${ISSUER}/authorize`);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("state")).toBe(pending.state);
    expect(authorize.searchParams.get("nonce")).toBe(pending.nonce);
    expect(url).not.toContain("fictional-client-secret");
    p.setNonce(pending.nonce);
    const user = await c.finish(pending, "code-1");
    expect(user).toEqual({
      sub: "u-42",
      name: "tester@example.test",
      email: "tester@example.test",
      groups: ["qa-team"],
    });
    expect(p.posted[0]?.get("code_verifier")).toBe(pending.verifier);
  });

  it("REQ-WEB-17/AC1: a token signed by another key, for another sign-in or without a subject is refused", async () => {
    const forged = await provider((nonce) => ({ sub: "u-42", nonce }), false);
    const c1 = client(forged.fetch);
    const s1 = await c1.start("/");
    forged.setNonce(s1.pending.nonce);
    await expect(c1.finish(s1.pending, "code")).rejects.toThrow(/does not verify/);

    const replay = await provider(() => ({ sub: "u-42", nonce: "another-sign-in" }));
    const c2 = client(replay.fetch);
    const s2 = await c2.start("/");
    await expect(c2.finish(s2.pending, "code")).rejects.toThrow(/another sign-in/);

    const nobody = await provider((nonce) => ({ nonce }));
    const c3 = client(nobody.fetch);
    const s3 = await c3.start("/");
    nobody.setNonce(s3.pending.nonce);
    await expect(c3.finish(s3.pending, "code")).rejects.toThrow(/names no person/);

    const elsewhere = await provider((nonce) => ({
      sub: "u-42",
      nonce,
      aud: ["qajitsu", "other"],
      azp: "other",
    }));
    const c4 = client(elsewhere.fetch);
    const s4 = await c4.start("/");
    elsewhere.setNonce(s4.pending.nonce);
    await expect(c4.finish(s4.pending, "code")).rejects.toThrow(/another client/);
  });

  it("REQ-WEB-17/AC1+AC2: an e-mail the provider did not verify names nobody and matches no rule", async () => {
    const p = await provider((nonce) => ({
      sub: "u-7",
      email: "lead@example.test",
      email_verified: false,
      nonce,
    }));
    const c = client(p.fetch);
    const { pending } = await c.start("/");
    p.setNonce(pending.nonce);
    const user = await c.finish(pending, "code");
    expect(user).toEqual({ sub: "u-7", name: "u-7", groups: [] });
    expect(roleFor(config(), user, "shop")).toBeUndefined();
  });

  it("REQ-WEB-17/AC1: discovery pointing at plain http endpoints is refused", async () => {
    const fetch: typeof globalThis.fetch = () =>
      Promise.resolve(
        Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: "http://evil.example.test/token",
          jwks_uri: `${ISSUER}/jwks`,
        }),
      );
    await expect(client(fetch).start("/")).rejects.toThrow(/discovery document is not valid/);
  });
});

describe("team console template (REQ-WEB-17)", () => {
  it("REQ-WEB-17/AC1+AC2: templates/team-console.yaml is a valid team configuration", async () => {
    const c = await loadTeamConfig(
      new URL("../../../../templates/team-console.yaml", import.meta.url).pathname,
    );
    expect(c.public_url).toBe("https://qa.example.com");
    expect(c.roles.map((r) => r.role)).toEqual(["tester", "approver", "admin"]);
  });
});
