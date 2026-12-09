import { createHash, randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ConfigError } from "@qajitsu/core";
import { z } from "zod";

/** How long a sign-in link from `qj console --signin-url` works (ADR-0020, decisions for stage A1). */
export const SIGNIN_TTL_MS = 60_000;

/**
 * `<qjHome>/console.json`: where the running console listens, so `qj watch`, `qj console --signin-url` and the console's
 * self-test can find it (ADR-0020). It holds no token; the path is only half of getting in.
 */
export const ConsoleInfoSchema = z.strictObject({
  schema: z.literal(1),
  port: z.number().int().min(1).max(65535),
  prefix: z.string().regex(/^\/[A-Za-z0-9_-]{8,64}$/),
  pid: z.number().int().positive(),
  startedAt: z.iso.datetime(),
});

/** Where a running console listens. */
export type ConsoleInfo = z.infer<typeof ConsoleInfoSchema>;

const infoPath = (qjHome: string): string => join(qjHome, "console.json");
const consoleDir = (qjHome: string): string => join(qjHome, "console");
const signinDir = (qjHome: string): string => join(consoleDir(qjHome), "signin");

const uid = (): number | undefined => (typeof process.getuid === "function" ? process.getuid() : undefined);

/**
 * Makes sure a folder is a real folder of this user (not a link) and, when `closed`, that nobody else can open it;
 * a folder of this user that is too open is closed again.
 *
 * @throws {ConfigError} `CONSOLE_HOME_UNSAFE` when it is a link, another user's, or (the QAJitsu home) writable by others.
 */
async function privateFolder(path: string, closed: boolean): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  const me = uid();
  if (!info.isDirectory() || (me !== undefined && info.uid !== me))
    throw new ConfigError("CONSOLE_HOME_UNSAFE", `${path} is not a private folder of this user.`, { path });
  if (closed && (info.mode & 0o077) !== 0) await chmod(path, 0o700);
  if (!closed && (info.mode & 0o022) !== 0)
    throw new ConfigError(
      "CONSOLE_HOME_UNSAFE",
      `${path} can be written by other users; fix: chmod 700 ${path}`,
      {
        path,
      },
    );
}

/** The QAJitsu home and the sign-in folders, checked (and closed) before any sign-in file is made or read. */
async function signinFolders(qjHome: string): Promise<void> {
  await privateFolder(qjHome, false);
  await privateFolder(consoleDir(qjHome), true);
  await privateFolder(signinDir(qjHome), true);
}

/** Writes `console.json` atomically, readable by its owner only. */
export async function writeConsoleInfo(qjHome: string, info: ConsoleInfo): Promise<void> {
  await mkdir(qjHome, { recursive: true, mode: 0o700 });
  const temp = `${infoPath(qjHome)}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, `${JSON.stringify(ConsoleInfoSchema.parse(info), null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  await rename(temp, infoPath(qjHome));
}

/** Reads a small private file of this user without following a link; undefined when it is not one. */
async function readPrivate(path: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    // Checked on the opened file, not the path: nothing can be swapped in between.
    const info = await handle.stat();
    const me = uid();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      (info.mode & 0o077) !== 0 ||
      (me !== undefined && info.uid !== me)
    )
      return undefined;
    if (info.size > 64 * 1024) return undefined;
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/** The running console as `console.json` names it; undefined when there is none or it is not a valid private file. */
export async function readConsoleInfo(qjHome: string): Promise<ConsoleInfo | undefined> {
  const text = await readPrivate(infoPath(qjHome));
  if (text === undefined) return undefined;
  try {
    return ConsoleInfoSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** Removes `console.json` when it still names this console (another console may have started since). */
export async function removeConsoleInfo(qjHome: string, pid: number, port: number): Promise<void> {
  const info = await readConsoleInfo(qjHome);
  if (info?.pid === pid && info.port === port) await rm(infoPath(qjHome), { force: true });
}

/** The file of a sign-in token: named by the token's SHA-256, so the token itself is never stored. */
export function signinFile(qjHome: string, token: string): string {
  return join(signinDir(qjHome), createHash("sha256").update(token).digest("hex"));
}

/** The address that signs a browser in with `token`. */
export function signinUrl(info: ConsoleInfo, token: string): string {
  return `http://127.0.0.1:${String(info.port)}${info.prefix}/signin?token=${encodeURIComponent(token)}`;
}

/** A second hash of the token, kept inside its file: a file renamed to another token's name no longer matches. */
const proof = (token: string): string =>
  createHash("sha256").update(`qj-console-signin:${token}`).digest("hex");

/** The content of a sign-in file: which console it is for, when it stops working, and the token's proof. */
const SigninFileSchema = z.strictObject({
  expiresAt: z.iso.datetime(),
  console: z.strictObject({ port: z.number().int(), startedAt: z.iso.datetime() }),
  proof: z.string().regex(/^[0-9a-f]{64}$/),
});

/** Whether a sign-in file's content says it has expired; anything unreadable counts as expired. */
const expiredFile = (text: string | undefined, now: Date): boolean => {
  if (text === undefined) return true;
  try {
    return now.getTime() > Date.parse(SigninFileSchema.parse(JSON.parse(text)).expiresAt);
  } catch {
    return true;
  }
};

/** Removes sign-in files nobody opened in time. */
async function clearExpired(qjHome: string, now: Date): Promise<void> {
  for (const name of await readdir(signinDir(qjHome)).catch(() => [] as string[])) {
    const file = join(signinDir(qjHome), name);
    if (expiredFile(await readPrivate(file), now)) await rm(file, { force: true }).catch(() => undefined);
  }
}

/**
 * Creates a one-time sign-in token for one running console (`qj console --signin-url`): a private file named by the
 * token's hash, valid for 60 seconds and only for that console. Being the same user of the machine is the
 * authentication; links nobody opened are cleared first.
 *
 * @returns The token, to put in the address.
 * @throws {ConfigError} `CONSOLE_HOME_UNSAFE` when the QAJitsu home or its sign-in folders are not private.
 */
export async function createSigninToken(qjHome: string, now: Date, forConsole: ConsoleInfo): Promise<string> {
  await signinFolders(qjHome);
  await clearExpired(qjHome, now);
  const token = randomBytes(24).toString("base64url");
  const handle = await open(
    signinFile(qjHome, token),
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(
      JSON.stringify({
        expiresAt: new Date(now.getTime() + SIGNIN_TTL_MS).toISOString(),
        console: { port: forConsole.port, startedAt: forConsole.startedAt },
        proof: proof(token),
      }),
    );
  } finally {
    await handle.close();
  }
  return token;
}

/**
 * Accepts a sign-in token once (REQ-WEB-01/AC4). Its file must be a private regular file of this user with one link,
 * made for this console, for this very token (a file renamed or linked to another name does not match) and not
 * expired. The file is removed whatever the outcome, so a link works once and an expired one cannot be retried.
 *
 * @returns Whether the token signs a browser into `thisConsole`.
 */
export async function consumeSigninToken(
  qjHome: string,
  token: string,
  now: Date,
  thisConsole: ConsoleInfo,
): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return false;
  try {
    await signinFolders(qjHome);
  } catch {
    return false;
  }
  const file = signinFile(qjHome, token);
  try {
    const text = await readPrivate(file);
    if (text === undefined) return false;
    const parsed = SigninFileSchema.safeParse(JSON.parse(text));
    return (
      parsed.success &&
      parsed.data.proof === proof(token) &&
      parsed.data.console.port === thisConsole.port &&
      parsed.data.console.startedAt === thisConsole.startedAt &&
      now.getTime() <= Date.parse(parsed.data.expiresAt)
    );
  } catch {
    return false;
  } finally {
    await rm(file, { force: true }).catch(() => undefined);
  }
}
