import { ConfigError } from "../errors.js";

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * The URL of a path of the application (REQ-ENV-14): `base_url` may carry a path (`https://host/shop`), and every path
 * a plan, a spec or a profile names belongs under it, `/cart` becoming `https://host/shop/cart`. A trailing slash on
 * `base_url` makes no difference; a full URL is returned as it is (the allowlist checks it elsewhere).
 *
 * @param baseUrl - The environment's base URL.
 * @param path - A path of the application, or a full URL.
 * @throws {ConfigError} `PATH_OUTSIDE_APP` when the path would leave the application's path (`/../admin`).
 */
export function appUrl(baseUrl: string, path: string): URL {
  if (ABSOLUTE.test(path)) return new URL(path);
  const base = new URL(baseUrl);
  const root = base.pathname.replace(/\/+$/, "");
  // Encoded dots count as dots: a server may decode them before routing.
  const decoded = path.replace(/%2e/gi, ".").replace(/%2f/gi, "/");
  const probe = new URL(`${root}${decoded.startsWith("/") ? "" : "/"}${decoded}`, base.origin);
  if (root !== "" && probe.pathname !== root && !probe.pathname.startsWith(`${root}/`))
    throw new ConfigError(
      "PATH_OUTSIDE_APP",
      `${path} is outside the application at ${base.origin}${root}/.`,
      {
        path,
      },
    );
  return new URL(`${root}${path.startsWith("/") ? "" : "/"}${path}`, base.origin);
}
