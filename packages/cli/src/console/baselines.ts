import { constants as fsConstants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import {
  BASELINE_KEY,
  baselineCandidates,
  readRunResults,
  type BaselineCandidate,
} from "../commands/baseline.js";

/** Most bytes of a baseline image the console serves. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * The screenshots of a run a person can accept as baselines, image by image (REQ-WEB-15/AC3): new ones (no baseline)
 * and changed ones (they differ from theirs), from the run's results files; a run without visual checks has none.
 *
 * @param runDir - The run folder.
 */
export async function runBaselines(runDir: string): Promise<BaselineCandidate[]> {
  return baselineCandidates(await readRunResults(runDir), { includeFailed: true });
}

/**
 * The current baseline image of a key from the project's `.qa/baselines/`, or undefined: the key must be a baseline key,
 * the folder a real folder, the file inside it, opened without following a link.
 *
 * @param qaDir - The project's `.qa/` folder.
 * @param key - The baseline key.
 */
export async function baselineImage(qaDir: string, key: string): Promise<Buffer | undefined> {
  if (!BASELINE_KEY.test(key)) return undefined;
  const folder = join(qaDir, "baselines");
  const info = await lstat(folder).catch(() => undefined);
  if (info?.isDirectory() !== true) return undefined;
  const root = await realpath(folder).catch(() => undefined);
  const real = await realpath(join(folder, `${key}.png`)).catch(() => undefined);
  if (root === undefined || real?.startsWith(`${root}${sep}`) !== true) return undefined;
  const handle = await open(
    real,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  ).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return undefined;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
