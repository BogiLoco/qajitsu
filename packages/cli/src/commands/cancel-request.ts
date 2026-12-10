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
export async function writeCancelRequest(runDir: string, request: RunCancel): Promise<boolean> {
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
  const target = join(control, "cancel.json");
  const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, `${JSON.stringify(request)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temp, target);
  return true;
}
