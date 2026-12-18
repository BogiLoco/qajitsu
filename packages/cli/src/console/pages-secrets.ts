import { esc, page } from "./pages.js";
import type { ConsoleSecret, SecretState } from "./secrets.js";

const seg = (s: string): string => encodeURIComponent(s);

const STATE: Record<SecretState, string> = {
  environment: "resolves (the console's environment)",
  "env-file": "resolves (.env.local)",
  missing: "missing: not set in the environment or .env.local",
  elsewhere: "in a secret manager: the console does not read it; Check the project resolves it",
  invalid: "not a valid reference",
};

/**
 * A project's secrets (REQ-WEB-13/AC4): every `secret://` reference with where it is used and whether it resolves,
 * never a value. With a csrf token, an `env` secret's value can be replaced in `.env.local`; the field is a password
 * field that is never filled.
 *
 * @param slug - The project.
 * @param secrets - Its references, from `projectSecrets`.
 * @param options - The csrf token when the console has actions, and the name just replaced.
 */
export function secretsPage(
  slug: string,
  secrets: readonly ConsoleSecret[],
  options: { readonly csrf?: string | undefined; readonly replaced?: string | undefined },
): string {
  const crumbs = [
    [slug, `/p/${seg(slug)}`],
    ["secrets", `/p/${seg(slug)}/secrets`],
  ] as const;
  const done =
    options.replaced === undefined
      ? ""
      : `<p class="muted">Replaced ${esc(options.replaced)} in .env.local. Jobs started from now on use it.</p>`;
  if (secrets.length === 0)
    return page(
      `${slug} · secrets`,
      crumbs,
      `${done}<p class="muted">The project uses no secret:// references.</p>`,
    );
  const replace = (s: ConsoleSecret): string =>
    options.csrf === undefined || !s.replaceable
      ? ""
      : `<form method="post" action="/p/${seg(slug)}/secrets"><input type="hidden" name="csrf" value="${esc(options.csrf)}"><input type="hidden" name="ref" value="${esc(s.ref)}"><label>New value <input type="password" name="value" autocomplete="new-password" required></label> <button type="submit">Replace</button></form>`;
  const rows = secrets
    .map(
      (s) =>
        `<tr><td><code>${esc(s.ref)}</code></td><td>${esc(STATE[s.state])}</td><td>${s.uses.map((u) => esc(u)).join("<br>")}</td><td>${replace(s)}</td></tr>`,
    )
    .join("");
  return page(
    `${slug} · secrets`,
    crumbs,
    `${done}<p class="muted">References only: no value is ever shown or read back. A replaced value is written to the project's .env.local (mode 0600), which git must ignore.</p><table><tr><th>Reference</th><th>State</th><th>Used in</th><th></th></tr>${rows}</table>`,
  );
}
