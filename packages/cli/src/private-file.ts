import { constants as fsConstants } from "node:fs";
import { open } from "node:fs/promises";

const uid = (): number | undefined => (typeof process.getuid === "function" ? process.getuid() : undefined);

/** What reading a private file found: its text, nothing there, or a file that is not a private file of this user. */
export type PrivateFile = { readonly text: string } | "missing" | "refused";

/**
 * Opens a small private file of this user without following a link (ADR-0020): a regular file with one link, owned by
 * this user, that nobody else can read or write. The checks are made on the opened file, so nothing can be swapped in
 * between, and "missing" and "refused" come from that one opening.
 *
 * @param path - The file.
 * @param maxBytes - The largest file read.
 */
export async function openPrivateFile(path: string, maxBytes = 64 * 1024): Promise<PrivateFile> {
  let handle;
  try {
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return code === "ENOENT" ? "missing" : "refused";
  }
  try {
    const info = await handle.stat();
    const me = uid();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      (info.mode & 0o077) !== 0 ||
      (me !== undefined && info.uid !== me)
    )
      return "refused";
    if (info.size > maxBytes) return "refused";
    return { text: await handle.readFile("utf8") };
  } finally {
    await handle.close();
  }
}

/**
 * Reads a small private file of this user (see {@link openPrivateFile}).
 *
 * @returns Its text, or undefined when it is missing or not such a file.
 */
export async function readPrivateFile(path: string, maxBytes = 64 * 1024): Promise<string | undefined> {
  const found = await openPrivateFile(path, maxBytes);
  return typeof found === "string" ? undefined : found.text;
}
