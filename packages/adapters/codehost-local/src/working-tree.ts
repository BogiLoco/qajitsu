import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/** The ref a person gives to test the code as it is on disk (REQ-CTX-22/AC1). */
export const WORKING_TREE = "@working-tree";

/** Runs git in the repository and returns its standard output. */
export type RepoGit = (args: readonly string[], env?: Readonly<Record<string, string>>) => Promise<string>;

/** The uncommitted state of a repository, frozen into a commit. */
export interface WorkingTreeSnapshot {
  /** The frozen commit, or `HEAD` when nothing is uncommitted. */
  readonly sha: string;
  readonly head: string;
  /** Files that differ from `HEAD` in the snapshot. */
  readonly files: number;
  /** Uncommitted files that usually hold secrets, left out of the snapshot. */
  readonly leftOut: readonly string[];
}

const list = (out: string): string[] => [...new Set(out.split("\0").filter((p) => p !== ""))].sort();

/**
 * Files that usually hold secrets and so never leave the person's folder (REQ-CTX-22/AC4).
 *
 * @param path - Path inside the repository.
 */
export function isSecretFile(path: string): boolean {
  const name = basename(path).toLowerCase();
  if (/^\.env(\..+)?$|^.+\.env$/.test(name)) return !/\.(example|sample|template|dist)$/.test(name);
  return (
    /\.(pem|key|p8|p12|pfx|jks|keystore)$/.test(name) ||
    /^id_(rsa|dsa|ecdsa|ed25519)$/.test(name) ||
    /^(key\.properties|\.netrc|\.npmrc|\.pypirc)$/.test(name)
  );
}

/**
 * Counts the files that differ from `HEAD`, new ones included and ignored ones not (REQ-CTX-22/AC5).
 *
 * @param git - Git in the repository.
 */
export async function countUncommitted(git: RepoGit): Promise<number> {
  const changed = list(await git(["diff", "--name-only", "--no-renames", "-z", "HEAD"]));
  const added = list(await git(["ls-files", "--others", "--exclude-standard", "-z"]));
  return new Set([...changed, ...added]).size;
}

/**
 * Freezes the working tree into a commit on top of `HEAD` (REQ-CTX-22). It works in an index of its own, so the
 * person's index, branches and files stay as they are. Author, date and message are fixed, so the same content on the
 * same `HEAD` gives the same SHA; the ref `refs/qajitsu/working-tree/<sha>` keeps the commit and lets it be fetched.
 *
 * @param git - Git in the repository.
 */
export async function freezeWorkingTree(git: RepoGit): Promise<WorkingTreeSnapshot> {
  const head = (await git(["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  const dir = await mkdtemp(join(tmpdir(), "qj-index-"));
  try {
    const index = { GIT_INDEX_FILE: join(dir, "index") };
    await git(["read-tree", head], index);
    const uncommitted = await git(["ls-files", "--others", "--modified", "--exclude-standard", "-z"], index);
    const leftOut = list(uncommitted).filter(isSecretFile);
    await git(["add", "-A", "--", ".", ...leftOut.map((p) => `:(exclude,literal)${p}`)], index);
    const tree = (await git(["write-tree"], index)).trim();
    if (tree === (await git(["rev-parse", `${head}^{tree}`])).trim())
      return { sha: head, head, files: 0, leftOut };
    const date = (await git(["show", "-s", "--format=%ct +0000", head])).trim();
    const who = { NAME: "QAJitsu", EMAIL: "qajitsu@localhost", DATE: date };
    const env = Object.fromEntries(
      Object.entries(who).flatMap(([k, v]) => [
        [`GIT_AUTHOR_${k}`, v],
        [`GIT_COMMITTER_${k}`, v],
      ]),
    );
    const sha = (
      await git(["commit-tree", tree, "-p", head, "-m", "QAJitsu: uncommitted working tree"], env)
    ).trim();
    await git(["update-ref", `refs/qajitsu/working-tree/${sha}`, sha]);
    const files = list(await git(["diff", "--name-only", "--no-renames", "-z", head, sha])).length;
    return { sha, head, files, leftOut };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
