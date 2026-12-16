import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ConfigError } from "../errors.js";
import { NotificationSchema, type Notification, type Notifier } from "../interfaces/notifier.js";

/** The outbox of a project, under its runs root (ADR-0022). */
export const NOTIFICATION_OUTBOX = "notifications";

/** Attempts before a message moves to `failed/`. */
export const MAX_NOTIFICATION_ATTEMPTS = 10;

const EntrySchema = z.strictObject({
  channel: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  message: NotificationSchema,
  attempts: z.number().int().nonnegative(),
  next: z.iso.datetime(),
  lastError: z.string().max(500).optional(),
});
type Entry = z.infer<typeof EntrySchema>;

const FILE = /^[0-9]{8}T[0-9]{6}-[a-z0-9]{6}\.[a-z0-9-]{1,40}\.json$/;

/**
 * A notification id: the time and six random characters, sortable.
 *
 * @param now - The clock.
 * @param random - Bytes for the suffix (injected in tests).
 */
export function notificationId(now: Date, random: (n: number) => Buffer = randomBytes): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").slice(0, 15);
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const suffix = [...random(6)].map((b) => alphabet[b % alphabet.length] ?? "a").join("");
  return `${stamp}-${suffix}`;
}

/** Writes a file through a fresh temporary name opened exclusively, then renames it: never a partial file or a link. */
async function writeAtomically(file: string, text: string): Promise<void> {
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, text, { flag: "wx", mode: 0o600 });
  await rename(temp, file);
}

/**
 * Puts a message in the outbox for each channel that wants its event (REQ-PUB-12/AC1+AC4, ADR-0022). The caller goes on
 * at once: delivery is {@link deliverNotifications}' job.
 *
 * @param root - The project's runs root.
 * @param message - The message, masked already.
 * @param channels - The project's channels.
 * @returns the channels it was queued for
 */
export async function enqueueNotification(
  root: string,
  message: Notification,
  channels: readonly { readonly name: string; readonly on: readonly string[] }[],
): Promise<string[]> {
  const parsed = NotificationSchema.parse(message);
  const wanted = channels.filter((c) => c.on.includes(parsed.event));
  if (wanted.length === 0) return [];
  const dir = join(root, NOTIFICATION_OUTBOX, "outbox");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const c of wanted) {
    const entry: Entry = { channel: c.name, message: parsed, attempts: 0, next: parsed.at };
    await writeAtomically(join(dir, `${parsed.id}.${c.name}.json`), `${JSON.stringify(entry)}\n`);
  }
  return wanted.map((c) => c.name);
}

/** Reads an outbox entry without following a link; undefined when it is not one. */
async function readEntry(file: string): Promise<Entry | undefined> {
  const handle = await open(
    file,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  ).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 64 * 1024) return undefined;
    const parsed = EntrySchema.safeParse(JSON.parse((await handle.readFile()).toString("utf8")) as unknown);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/** What one delivery pass did. */
export interface DeliveryReport {
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
}

/**
 * Delivers the messages that are due (REQ-PUB-12/AC4, ADR-0022): each through its channel's notifier, with a time limit
 * per message and for the pass. A delivered message moves to `sent/`; one that failed waits (30 s doubled per attempt,
 * at most an hour) and after {@link MAX_NOTIFICATION_ATTEMPTS} moves to `failed/`. Every outcome is logged; nothing
 * throws.
 *
 * @param root - The project's runs root.
 * @param deps - The notifier of a channel (undefined: the channel is gone, the message fails), the clock, the log and the
 *   time limits.
 */
export async function deliverNotifications(
  root: string,
  deps: {
    readonly notifierFor: (channel: string) => Promise<Notifier | undefined>;
    readonly now: () => Date;
    readonly log: (level: "info" | "warn", message: string, fields: Record<string, unknown>) => void;
    readonly perMessageMs?: number;
    readonly budgetMs?: number;
  },
): Promise<DeliveryReport> {
  const base = join(root, NOTIFICATION_OUTBOX);
  const dir = join(base, "outbox");
  const started = deps.now().getTime();
  let sent = 0;
  let retried = 0;
  let failed = 0;
  if (!(await realFolder(base)) || !(await realFolder(dir))) return { sent, retried, failed };
  await pruneOutbox(base, deps.now());
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => FILE.test(f)).sort();
  const due: { readonly file: string; readonly name: string; readonly entry: Entry }[] = [];
  for (const name of files) {
    if (due.length >= 200) break;
    const file = join(dir, name);
    const entry = await readEntry(file);
    if (entry === undefined) {
      // Not an outbox entry (a link, a folder, a broken file): set aside, never read again.
      await rm(file, { force: true, recursive: true }).catch(() => undefined);
      continue;
    }
    if (Date.parse(entry.next) <= deps.now().getTime()) due.push({ file, name, entry });
  }
  for (const { file, name, entry } of due) {
    if (deps.now().getTime() - started > (deps.budgetMs ?? 5000)) break;
    try {
      const outcome = await deliverOne(base, file, name, entry, deps);
      if (outcome === "sent") sent += 1;
      else if (outcome === "failed") failed += 1;
      else retried += 1;
    } catch (e) {
      deps.log("warn", "notification entry not handled", {
        notification: entry.message.id,
        error: (e instanceof Error ? e.message : String(e)).slice(0, 300),
      });
    }
  }
  return { sent, retried, failed };
}

/** A folder that is a real folder, not a link to one; created when missing. */
async function realFolder(path: string): Promise<boolean> {
  await mkdir(path, { recursive: true, mode: 0o700 }).catch(() => undefined);
  const info = await lstat(path).catch(() => undefined);
  return info?.isDirectory() === true;
}

/** Removes delivered and failed messages after 30 days and temporary files left by an interrupted write. */
async function pruneOutbox(base: string, now: Date): Promise<void> {
  const cutoff = now.getTime() - 30 * 24 * 3600_000;
  for (const sub of ["sent", "failed", "outbox"]) {
    const dir = join(base, sub);
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const old = sub !== "outbox" || name.endsWith(".tmp");
      if (!old) continue;
      const info = await lstat(join(dir, name)).catch(() => undefined);
      if (info !== undefined && info.mtimeMs < (sub === "outbox" ? now.getTime() - 3600_000 : cutoff))
        await rm(join(dir, name), { force: true, recursive: true }).catch(() => undefined);
    }
  }
}

/** Delivers one due entry and moves or reschedules it. */
async function deliverOne(
  base: string,
  file: string,
  name: string,
  entry: Entry,
  deps: Parameters<typeof deliverNotifications>[1],
): Promise<"sent" | "retried" | "failed"> {
  const fields = { channel: entry.channel, notification: entry.message.id, event: entry.message.event };
  let error: string | undefined;
  try {
    const notifier = await deps.notifierFor(entry.channel);
    if (notifier === undefined)
      throw new ConfigError(
        "NOTIFY_CHANNEL_UNKNOWN",
        `no channel ${entry.channel} in notifications.channels`,
      );
    await notifier.send(entry.message, AbortSignal.timeout(deps.perMessageMs ?? 5000));
  } catch (e) {
    error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  }
  if (error === undefined) {
    await mkdir(join(base, "sent"), { recursive: true, mode: 0o700 });
    await rename(file, join(base, "sent", name));
    deps.log("info", "notification sent", fields);
    return "sent";
  }
  const attempts = entry.attempts + 1;
  if (attempts >= MAX_NOTIFICATION_ATTEMPTS) {
    await mkdir(join(base, "failed"), { recursive: true, mode: 0o700 });
    await writeAtomically(
      join(base, "failed", name),
      `${JSON.stringify({ ...entry, attempts, lastError: error })}\n`,
    );
    await rm(file, { force: true });
    deps.log("warn", "notification failed for good", { ...fields, attempts, error });
    return "failed";
  }
  const waitMs = Math.min(3600_000, 30_000 * 2 ** (attempts - 1));
  await writeAtomically(
    file,
    `${JSON.stringify({ ...entry, attempts, lastError: error, next: new Date(deps.now().getTime() + waitMs).toISOString() })}\n`,
  );
  deps.log("warn", "notification not delivered, retried later", { ...fields, attempts, error });
  return "retried";
}
