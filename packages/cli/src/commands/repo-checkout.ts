import { join } from "node:path";
import { ConfigError, createGitRepos } from "@qajitsu/core";
import type { Masker } from "@qajitsu/steps";
import { buildAdapters, createCliSecretResolver, type RuntimePorts } from "../adapters.js";
import { createCliLogger } from "../logger.js";
import { resolveConfigPath, type LoadedProject } from "../project.js";

/** A repository checked out for one command. */
export interface RepoCheckout {
  readonly dir: string;
  /** `<alias>@<first 12 characters of the commit>`. */
  readonly label: string;
  /** Removes the checkout. */
  readonly done: () => Promise<void>;
}

/**
 * Checks out a repository of the project into its own folder: committed files only, nothing of the developer's folder.
 *
 * @param options - Repository alias, branch, tag or commit (default: its `default_ref`), and the parent folder.
 * @throws {ConfigError} `REPO_UNKNOWN` when the repository or its code host is not configured.
 */
export async function checkoutRepo(
  project: LoadedProject,
  ports: RuntimePorts,
  masker: Masker,
  options: { readonly alias: string; readonly ref?: string | undefined; readonly target: string },
): Promise<RepoCheckout> {
  const { alias, target } = options;
  const repo = project.config.repos[alias];
  if (!repo) throw new ConfigError("REPO_UNKNOWN", `Repository '${alias}' is not configured.`, {});
  const resolveSecret = createCliSecretResolver(project, ports, masker);
  const logger = createCliLogger({ file: join(target, "qajitsu.log"), mask: (v) => masker.maskJson(v) });
  const { codeHosts } = await buildAdapters(
    project,
    {
      fetch: ports.fetch,
      logger,
      now: ports.now,
      resolveSecret,
      registerSecret: (v) => {
        masker.register(v);
      },
    },
    ports,
  );
  const host = codeHosts[repo.host];
  if (!host) throw new ConfigError("REPO_UNKNOWN", `Code host '${repo.host}' is not configured.`, {});
  const head = await host.resolveChange({
    repo: repo.path,
    kind: "branch",
    id: options.ref ?? repo.default_ref,
  });
  const git = createGitRepos({
    cacheDir: resolveConfigPath(
      project.config.workspace.git_cache ?? "~/.qa-cache/git",
      project.qaDir,
      ports.home,
    ),
    exec: ports.gitExec,
  });
  const cloneUrl = await host.cloneUrl(repo.path);
  const mirror = await git.ensureMirror(repo.host, repo.path, cloneUrl);
  const dir = join(target, alias);
  await git.addWorktree(mirror, head.headSha, dir, cloneUrl);
  return {
    dir,
    label: `${alias}@${head.headSha.slice(0, 12)}`,
    done: async () => {
      await ports.gitExec(["-C", mirror, "worktree", "remove", "--force", dir]).catch(() => undefined);
    },
  };
}
