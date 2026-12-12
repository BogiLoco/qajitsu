import { randomBytes } from "node:crypto";
import { lstat, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunCancel } from "@qajitsu/core";

/**
 * Writes a run's `control/cancel.json` (REQ-WEB-12/AC4, ADR-0020) atomically, and only into a real `control` folder of
 * this user that nobody else may write to: a folder that is a link, or one another account could swap files in, is
 * refused and nothing is written.
 *
 * @param runDir - The run's folder.
 * @param request - Who asked and when.
 * @returns `true` when the request was written, `false` when the control folder was refused.
 */
export function writeCancelRequest(runDir: string, request: RunCancel): Promise<boolean> {
  return writeControlFile(runDir, "cancel.json", request);
}

/**
 * Writes a file of a run's `control/` folder (ADR-0020: cancel, step controls) atomically, readable by its owner only,
 * and only into a real `control` folder of this user that nobody else may write to.
 *
 * @param runDir - The run's folder.
 * @param name - The file's name in `control/`.
 * @param value - Its JSON content.
 * @returns `true` when written, `false` when the control folder was refused.
 */
export async function writeControlFile(runDir: string, name: string, value: unknown): Promise<boolean> {
  const control = join(runDir, "control");
  await mkdir(control, { recursive: true, mode: 0o700 });
  const info = await lstat(control);
  const uid = process.getuid?.();
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (uid !== undefined && info.uid !== uid) ||
    (info.mode & 0o022) !== 0
  )
    return false;
  const target = join(control, name);
  const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temp, target);
  return true;
}
