/** A fact the release check read, or why it could not be read (REQ-VER-26/AC5). */
export type Fact<T> = { readonly value: T } | { readonly unknown: string };

/** What the project expects of its release build (`mobile.android.release`); a missing setting is not checked. */
export interface ReleaseExpectations {
  /** HTTPS origin the app must talk to. */
  readonly server?: string | undefined;
  /** Addresses of developer machines that must not be in the app. */
  readonly forbiddenAddresses: readonly string[];
  /** Every permission the app may ask for. */
  readonly permissions?: readonly string[] | undefined;
  /** Whether Android may back up the app's data: `rules` means limited by backup rules in the manifest. */
  readonly backup?: "allowed" | "forbidden" | "rules" | undefined;
  readonly links?: readonly string[] | undefined;
}

/** What was read from the build, the file, the phone and the network. */
export interface ReleaseFacts {
  /** `ok` with the commit, or the reason the build failed. */
  readonly cleanBuild: Fact<{ readonly ok: boolean; readonly detail: string }>;
  /** Names of the signing certificates; empty when the file is not signed or its signature does not verify. */
  readonly signers: Fact<readonly string[]>;
  readonly appId: Fact<{ readonly actual: string; readonly expected: string }>;
  readonly debuggable: Fact<boolean>;
  readonly permissions: Fact<readonly string[]>;
  readonly backup: Fact<"allowed" | "forbidden" | "rules">;
  /** The asked addresses that are in the file, and where. */
  readonly addresses: Fact<readonly { readonly address: string; readonly where: string }[]>;
  readonly start: Fact<{ readonly ok: boolean; readonly detail: string }>;
  /** Per configured link: the HTTP status and whether a page came back. */
  readonly links: ReadonlyMap<string, Fact<{ readonly ok: boolean; readonly detail: string }>>;
}

/** One line of the release check. */
export interface ReleaseCheckRow {
  readonly id: string;
  readonly title: string;
  readonly result: "OK" | "PROBLEM" | "NOT CHECKED";
  readonly observed: string;
  readonly expected: string;
}

/** Verdict of a release check (REQ-VER-26/AC5). */
export type ReleaseVerdict = "READY" | "NOT READY" | "INCOMPLETE";

const DEBUG_KEY = /\bCN\s*=\s*Android Debug\b/i;
/** Checks every release check has; a report without one of them is never READY. */
const REQUIRED = [
  "clean-build",
  "app-id",
  "signed",
  "not-debuggable",
  "permissions",
  "backup",
  "server",
  "developer-addresses",
  "starts",
  "links",
] as const;

/**
 * Judges the facts of a release build (REQ-VER-26/AC2..AC5). A fact that could not be read and a setting the project left
 * out are NOT CHECKED, never OK.
 *
 * @param facts - What was read.
 * @param expected - What the project expects.
 */
export function checkRelease(facts: ReleaseFacts, expected: ReleaseExpectations): ReleaseCheckRow[] {
  const row = <T>(
    id: string,
    title: string,
    want: string | undefined,
    fact: Fact<T>,
    judge: (value: T) => { readonly ok: boolean; readonly observed: string },
  ): ReleaseCheckRow => {
    if ("unknown" in fact)
      return { id, title, result: "NOT CHECKED", observed: fact.unknown, expected: want ?? "not configured" };
    const { ok, observed } = judge(fact.value);
    if (want === undefined) return { id, title, result: "NOT CHECKED", observed, expected: "not configured" };
    return { id, title, result: ok ? "OK" : "PROBLEM", observed, expected: want };
  };
  const outcome = (v: { readonly ok: boolean; readonly detail: string }) => ({
    ok: v.ok,
    observed: v.detail,
  });
  const { server, permissions, backup, links, forbiddenAddresses } = expected;
  return [
    row("clean-build", "Builds from a clean checkout", "the build succeeds", facts.cleanBuild, outcome),
    row("app-id", "Is the project's app", "the configured app id", facts.appId, (v) => ({
      ok: v.actual !== "" && v.actual === v.expected,
      observed: v.actual || "none",
    })),
    row(
      "signed",
      "Signed with a release key",
      "a valid signature, not the debug key",
      facts.signers,
      (v) => ({
        ok: v.length > 0 && !v.some((s) => DEBUG_KEY.test(s) || s.trim() === ""),
        observed: v.length > 0 ? v.join("; ") : "no valid signature",
      }),
    ),
    row("not-debuggable", "Not debuggable", "no", facts.debuggable, (v) => ({
      ok: !v,
      observed: v ? "debuggable" : "no",
    })),
    row(
      "permissions",
      "Asks only for expected permissions",
      permissions === undefined ? undefined : permissions.join(", ") || "none",
      facts.permissions,
      (v) => {
        const extra = permissions === undefined ? v : v.filter((p) => !permissions.includes(p));
        return {
          ok: extra.length === 0,
          observed:
            extra.length === 0
              ? "nothing unexpected"
              : `${permissions === undefined ? "asks for" : "unexpected"}: ${extra.join(", ")}`,
        };
      },
    ),
    row("backup", "Backup of the app's data by Android", backup, facts.backup, (v) => ({
      ok: v === backup,
      observed: v,
    })),
    row("server", "Talks to the release server", server, facts.addresses, (v) => ({
      ok: server?.startsWith("https://") === true && v.some((a) => a.address === server),
      observed: server === undefined ? "-" : (v.find((a) => a.address === server)?.where ?? "not in the app"),
    })),
    row(
      "developer-addresses",
      "No address of a developer machine",
      forbiddenAddresses.length === 0 ? undefined : `none of ${forbiddenAddresses.join(", ")}`,
      facts.addresses,
      (v) => {
        const found = v.filter((a) => forbiddenAddresses.includes(a.address));
        return {
          ok: found.length === 0,
          observed: found.map((a) => `${a.address} in ${a.where}`).join(", ") || "none",
        };
      },
    ),
    row("starts", "Installs, starts and keeps running", "in front, no crash", facts.start, outcome),
    ...(links === undefined || links.length === 0
      ? [
          row("links", "Links answer", undefined, { value: undefined }, () => ({
            ok: false,
            observed: "no links",
          })),
        ]
      : links.map((url) =>
          row(
            "links",
            `Link answers: ${url}`,
            "a page over HTTPS",
            facts.links.get(url) ?? { unknown: "the link was not opened" },
            outcome,
          ),
        )),
  ];
}

/**
 * The verdict of a release check (REQ-VER-26/AC5): NOT READY with any problem, READY only when every check exists and is
 * OK, INCOMPLETE otherwise.
 *
 * @param rows - The checks of {@link checkRelease}.
 */
export function releaseVerdict(rows: readonly ReleaseCheckRow[]): ReleaseVerdict {
  if (rows.some((r) => r.result === "PROBLEM")) return "NOT READY";
  const complete = REQUIRED.every((id) => rows.some((r) => r.id === id));
  return complete && rows.every((r) => r.result === "OK") ? "READY" : "INCOMPLETE";
}
