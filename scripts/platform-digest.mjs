#!/usr/bin/env node
// REQ-GEN-09/AC2+AC6: the digest of one platform's manifest in a published multi-platform image. Docker cannot pull a
// second platform of an index it already holds by the index digest ("cannot overwrite digest"), so the release runs
// arm64 by the digest of its own manifest. The index must hash to the published digest, so the platform digest comes
// from the very index that was signed and verified.
//
//   docker buildx imagetools inspect --raw "$IMAGE@$DIGEST" | node scripts/platform-digest.mjs "$DIGEST" linux/arm64

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIGEST = /^sha256:[0-9a-f]{64}$/;

/**
 * The manifest digest of a platform in an image index.
 *
 * @param {Buffer} raw - The index exactly as the registry serves it (a trailing newline added by a tool is ignored).
 * @param {string} indexDigest - The digest the index must have.
 * @param {string} platform - `os/architecture`, e.g. `linux/arm64`.
 * @returns {{ digest?: string, problem?: string }}
 */
export function platformDigest(raw, indexDigest, platform) {
  const sha = (b) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
  const trimmed = raw.at(-1) === 0x0a ? raw.subarray(0, -1) : raw;
  if (!DIGEST.test(indexDigest)) return { problem: `${indexDigest} is not an image digest` };
  if (sha(raw) !== indexDigest && sha(trimmed) !== indexDigest)
    return { problem: `the index does not have the digest ${indexDigest}` };
  let index;
  try {
    index = JSON.parse(trimmed.toString("utf8"));
  } catch {
    return { problem: "the index is not JSON" };
  }
  const [os, architecture] = platform.split("/");
  const found = (Array.isArray(index?.manifests) ? index.manifests : []).filter(
    (m) => m?.platform?.os === os && m?.platform?.architecture === architecture,
  );
  if (found.length !== 1)
    return { problem: `the index has ${String(found.length)} manifests for ${platform}, not one` };
  const digest = found[0]?.digest;
  if (typeof digest !== "string" || !DIGEST.test(digest))
    return { problem: `the ${platform} manifest has no valid digest` };
  return { digest };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [indexDigest = "", platform = ""] = process.argv.slice(2);
  const { digest, problem } = platformDigest(readFileSync(0), indexDigest, platform);
  if (digest === undefined) {
    process.stderr.write(`::error::${problem ?? "no digest"}\n`);
    process.exitCode = 1;
  } else process.stdout.write(`${digest}\n`);
}
