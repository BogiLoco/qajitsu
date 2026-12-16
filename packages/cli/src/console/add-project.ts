import { access, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { listProjects, ProjectSlugSchema, qajitsuHome } from "@qajitsu/core";
import { detectProject, type DetectedProject } from "../commands/init.js";

/** A folder and name a new project may use, or why not (REQ-WEB-13/AC2). */
export type NewProjectCheck =
  | { readonly ok: true; readonly slug: string; readonly folder: string; readonly hasConfig: boolean }
  | { readonly ok: false; readonly reason: string };

/**
 * Checks a new project's name and folder before anything runs: the name is free, the folder is an absolute path to an
 * existing folder on this machine (links resolved) and not inside the QAJitsu home.
 *
 * @param env - The console's environment.
 * @param userHome - The user's home.
 * @param slug - The project's name from the form.
 * @param folder - The repository folder from the form.
 */
export async function checkNewProject(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  slug: string,
  folder: string,
): Promise<NewProjectCheck> {
  if (!ProjectSlugSchema.safeParse(slug).success)
    return { ok: false, reason: "A project name is lowercase letters, digits and dashes, e.g. shop-web." };
  const home = qajitsuHome(env, userHome);
  if ((await listProjects(home, { includeArchived: true })).some((p) => p.slug === slug))
    return { ok: false, reason: `A project named ${slug} exists already; choose another name.` };
  if (folder === "" || folder.length > 1024 || !isAbsolute(folder) || /[\0\r\n]/.test(folder))
    return { ok: false, reason: "The folder is an absolute path on this machine, e.g. /home/me/git/shop." };
  const real = await realpath(folder).catch(() => undefined);
  if (real === undefined || !(await stat(real)).isDirectory())
    return { ok: false, reason: "There is no such folder on this machine." };
  const homeReal = await realpath(home).catch(() => home);
  const userReal = await realpath(userHome).catch(() => userHome);
  /** Whether `child` is `parent` or inside it (a folder named `..x` is inside). */
  const within = (parent: string, child: string): boolean => {
    const rel = relative(parent, child);
    return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
  };
  if (within(homeReal, real))
    return { ok: false, reason: "A project's folder is its repository, not a folder of QAJitsu's home." };
  // The whole disk, the home folder or a folder above QAJitsu's home is not a repository.
  if (real === "/" || real === userReal || within(real, homeReal))
    return { ok: false, reason: "Choose the repository's own folder, not / or your home folder." };
  const hasConfig = await access(join(real, ".qa", "qa.project.yaml")).then(
    () => true,
    () => false,
  );
  return { ok: true, slug, folder: real, hasConfig };
}

/**
 * What `qj init` would find in the folder (REQ-WEB-13/AC2): the code host from its git remote, Compose services, an
 * OpenAPI document and the test types that fit. Reads only.
 *
 * @param folder - A folder `checkNewProject` accepted.
 */
export function detectNewProject(folder: string): Promise<DetectedProject> {
  return detectProject(folder);
}
