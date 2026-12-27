import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TicketKeySchema, createGitExec } from "@qajitsu/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalCodeHost } from "./local.js";

const exec = createGitExec({ PATH: process.env["PATH"] ?? "", HOME: tmpdir() });
const key = TicketKeySchema.parse("DEMO-1");

describe("local code host (REQ-NFR-04)", () => {
  let root: string;
  let repo: string;
  let featureSha: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "qj-local-"));
    repo = join(root, "demo-org", "demo-shop");
    const g = (...args: string[]) =>
      exec(["-C", repo, "-c", "user.name=qa", "-c", "user.email=qa@example.com", ...args]);
    await exec(["init", "-q", "-b", "main", repo]);
    await writeFile(join(repo, "a.txt"), "1\n");
    await g("add", ".");
    await g("commit", "-qm", "init");
    await g("checkout", "-qb", "feature/DEMO-1-cart");
    await writeFile(join(repo, "a.txt"), "2\n");
    await g("commit", "-qam", "DEMO-1");
    featureSha = (await g("rev-parse", "HEAD")).stdout.trim();
    await g("checkout", "-q", "main");
    await g("branch", "feature/DEMO-10");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("REQ-CTX-03/AC2: finds branches mentioning the key, with exact SHA", async () => {
    const host = createLocalCodeHost({ alias: "local", root }, exec);
    const changes = await host.findChangesForTicket(key, ["demo-org/demo-shop"]);
    expect(changes).toEqual([
      {
        host: "local",
        repo: "demo-org/demo-shop",
        kind: "branch",
        id: "feature/DEMO-1-cart",
        sourceBranch: "feature/DEMO-1-cart",
        targetBranch: "main",
        headSha: featureSha,
        matchedBy: "branch",
      },
    ]);
    expect(await host.getDiff(changes[0]!)).toContain("+2");
    expect(await host.getReviewComments(changes[0]!)).toEqual([]);
    expect(await host.cloneUrl("demo-org/demo-shop")).toMatch(/^file:\/\//);
    expect(host.parseChangeUrl("https://x")).toBeUndefined();
  });

  it("REQ-CTX-03/AC3: resolves branches and SHAs; rejects PRs, option-like refs and unknown refs", async () => {
    const host = createLocalCodeHost({ alias: "local", root }, exec);
    expect(
      (await host.resolveChange({ repo: "demo-org/demo-shop", kind: "branch", id: "feature/DEMO-1-cart" }))
        .headSha,
    ).toBe(featureSha);
    expect(
      await host.resolveChange({ repo: "demo-org/demo-shop", kind: "branch", id: featureSha }),
    ).toMatchObject({ kind: "sha" });
    await expect(
      host.resolveChange({ repo: "demo-org/demo-shop", kind: "pr", id: "1" }),
    ).rejects.toMatchObject({ code: "LOCAL_REF_INVALID" });
    await expect(
      host.resolveChange({ repo: "demo-org/demo-shop", kind: "branch", id: "--output=x" }),
    ).rejects.toMatchObject({ code: "LOCAL_REF_INVALID" });
    await expect(
      host.resolveChange({ repo: "demo-org/demo-shop", kind: "branch", id: "nope" }),
    ).rejects.toMatchObject({ code: "LOCAL_GIT_FAILED" });
    await expect(host.findChangesForTicket(key, ["../x"])).rejects.toMatchObject({
      code: "LOCAL_REPO_INVALID",
    });
  });

  describe("working tree (REQ-CTX-22)", () => {
    const at = { repo: "demo-org/demo-shop", kind: "branch", id: "@working-tree" } as const;
    const git = async (...args: string[]) => (await exec(["-C", repo, ...args])).stdout;
    const files = async (sha: string) => (await git("ls-tree", "-r", "--name-only", sha)).trim().split("\n");
    const snapshot = () => createLocalCodeHost({ alias: "local", root }, exec).resolveChange(at);

    it("REQ-CTX-22/AC1: freezes changed, deleted and new files, without ignored ones", async () => {
      await writeFile(join(repo, "gone.txt"), "x\n");
      await writeFile(join(repo, ".gitignore"), "build/\n");
      await git("add", ".");
      await git("-c", "user.name=qa", "-c", "user.email=qa@example.com", "commit", "-qm", "more");
      const head = (await git("rev-parse", "HEAD")).trim();
      await rm(join(repo, "gone.txt"));
      await writeFile(join(repo, "a.txt"), "edited\n");
      await writeFile(join(repo, "nowy plik ż.txt"), "new\n");
      await mkdir(join(repo, "build"));
      await writeFile(join(repo, "build", "out.txt"), "ignored\n");
      const change = await snapshot();
      expect(change).toMatchObject({ kind: "sha", id: "working-tree", targetBranch: "main" });
      expect((await git("rev-parse", `${change.headSha}^`)).trim()).toBe(head);
      expect(await git("show", `${change.headSha}:a.txt`)).toBe("edited\n");
      expect(await git("ls-tree", "-rz", "--name-only", change.headSha)).toBe(
        [".gitignore", "a.txt", "nowy plik ż.txt", ""].join("\0"),
      );
      const host = createLocalCodeHost({ alias: "local", root }, exec);
      expect(await host.getDiff(change)).toContain("+edited");
      await writeFile(join(repo, "a.txt"), "later\n");
      expect(await git("show", `${change.headSha}:a.txt`)).toBe("edited\n");
      expect((await snapshot()).headSha).not.toBe(change.headSha);
    });

    it("REQ-CTX-22/AC2: leaves HEAD, branches, index and files alone", async () => {
      await writeFile(join(repo, "staged.txt"), "s\n");
      await git("add", "staged.txt");
      await writeFile(join(repo, "a.txt"), "edited\n");
      const state = async () => [
        await git("rev-parse", "HEAD"),
        await git("for-each-ref", "refs/heads"),
        await git("status", "--porcelain"),
        await git("ls-files", "--stage"),
        await readFile(join(repo, "a.txt"), "utf8"),
      ];
      const before = await state();
      const { headSha } = await snapshot();
      expect(await state()).toEqual(before);
      expect((await git("for-each-ref", "--format=%(refname) %(objectname)", "refs/qajitsu")).trim()).toBe(
        `refs/qajitsu/working-tree/${headSha} ${headSha}`,
      );
    });

    it("REQ-CTX-22/AC3: the same content gives the same SHA; a clean tree is HEAD", async () => {
      expect((await snapshot()).headSha).toBe((await git("rev-parse", "HEAD")).trim());
      expect(await git("for-each-ref", "refs/qajitsu")).toBe("");
      await writeFile(join(repo, "a.txt"), "edited\n");
      const first = await snapshot();
      expect((await snapshot()).headSha).toBe(first.headSha);
    });

    it("REQ-CTX-22/AC4: secret files stay out, new or changed, and are named", async () => {
      await writeFile(join(repo, ".env.local"), "TOKEN=old\n");
      await git("add", "-f", ".env.local");
      await git("-c", "user.name=qa", "-c", "user.email=qa@example.com", "commit", "-qm", "tracked env");
      await writeFile(join(repo, ".env.local"), "TOKEN=new\n");
      await mkdir(join(repo, "app"));
      await writeFile(join(repo, "app", ".env"), "TOKEN=x\n");
      await writeFile(join(repo, "app", ".env.example"), "TOKEN=\n");
      await writeFile(join(repo, "app", "upload.jks"), "k\n");
      await writeFile(join(repo, "app", "key.properties"), "k\n");
      await writeFile(join(repo, "app", "main.ts"), "ok\n");
      const change = await snapshot();
      expect(await files(change.headSha)).toEqual([".env.local", "a.txt", "app/.env.example", "app/main.ts"]);
      expect(await git("show", `${change.headSha}:.env.local`)).toBe("TOKEN=old\n");
      expect(change.title).toContain("app/.env,");
      expect(change.title).toContain(".env.local");
      expect(change.title).toContain("app/upload.jks");
      expect(change.title).toContain("app/key.properties");
    });

    it("REQ-CTX-22/AC5: counts uncommitted files", async () => {
      const host = createLocalCodeHost({ alias: "local", root }, exec);
      expect(await host.uncommittedFiles?.("demo-org/demo-shop")).toBe(0);
      await writeFile(join(repo, "a.txt"), "edited\n");
      await mkdir(join(repo, "new"));
      await writeFile(join(repo, "new", "b.txt"), "1\n");
      await writeFile(join(repo, "new", "c.txt"), "1\n");
      expect(await host.uncommittedFiles?.("demo-org/demo-shop")).toBe(3);
    });
  });
});
