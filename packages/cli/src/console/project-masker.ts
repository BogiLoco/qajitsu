import { dirname } from "node:path";
import { createGitExec, listProjects, maskCredentials, projectPaths, qajitsuHome } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import { createCliSecretResolver } from "../adapters.js";
import { loadProject } from "../project.js";
import { registerConfiguredSecrets } from "../session.js";

/** The masking function of each project, and a way to read a project's secrets again. */
export interface ProjectMaskers {
  (slug: string): Promise<(text: string) => string>;
  /** Drops the project's cached masker. */
  forget(slug: string): void;
}

/** How long a project's masker is kept before its secrets are read again. */
const TTL_MS = 60_000;

/**
 * Maskers for what the console shows of a project (REQ-WEB-05/AC4, invariant 8): credential patterns, and the values of
 * the project's own secrets that live in the environment or `.env.local` (account passwords of its environment
 * profiles, tokens in its configuration). The console never calls a secret manager (1Password, Vault, AWS, Doppler):
 * a page view must not prompt for or fetch a secret. What jobs write is masked by the jobs themselves with every secret
 * they resolve; this is the console's second layer. A project whose configuration does not load gets the patterns only.
 *
 * @param env - The console's environment.
 * @param userHome - The user's home.
 * @returns A function giving the masking function of a project, cached for a minute; `forget` drops a project's,
 *   so a secret replaced from the console is masked from the next page on.
 */
export function projectMaskers(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
): ProjectMaskers {
  const cache = new Map<string, { readonly at: number; readonly mask: Promise<(text: string) => string> }>();
  const build = async (slug: string): Promise<(text: string) => string> => {
    const home = qajitsuHome(env, userHome);
    const record = (await listProjects(home)).find((p) => p.slug === slug);
    if (record === undefined) return maskCredentials;
    const masker = createMasker();
    try {
      const project = await loadProject(dirname(record.qa_dir), {
        slug: record.slug,
        record,
        paths: projectPaths(home, record.slug),
        via: "console",
      });
      const resolve = createCliSecretResolver(
        project,
        {
          env,
          home: userHome,
          now: () => new Date(),
          random: Math.random,
          fetch: globalThis.fetch,
          gitExec: createGitExec(env),
        },
        masker,
      );
      await registerConfiguredSecrets(project, (ref) =>
        ref.startsWith("secret://env/") ? resolve(ref) : Promise.reject(new Error("not read by the console")),
      );
    } catch {
      // A configuration that does not load: the credential patterns still mask.
    }
    return (text: string) => masker.maskText(maskCredentials(text));
  };
  const maskerOf = (slug: string) => {
    const hit = cache.get(slug);
    if (hit !== undefined && Date.now() - hit.at < TTL_MS) return hit.mask;
    const mask = build(slug);
    cache.set(slug, { at: Date.now(), mask });
    return mask;
  };
  return Object.assign(maskerOf, {
    forget: (slug: string) => {
      cache.delete(slug);
    },
  });
}
