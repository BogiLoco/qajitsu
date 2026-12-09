#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { homedir, userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { createGitExec } from "@qajitsu/core";
import { applyToolchainEnv } from "@qajitsu/toolchain";
import { createProgram } from "./program.js";
import { usageExitCode } from "./exit-code.js";
import { readVersion } from "./version.js";
import { jobModeFromEnv } from "./job-mode.js";

const interactive = process.stdin.isTTY && process.env["CI"] === undefined;

// ADR-0020: a CLI the console started runs in job mode: masked output, questions as files, a heartbeat and an end.
const opened = await jobModeFromEnv({
  env: process.env,
  home: homedir(),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
if (opened.error !== undefined) {
  process.stderr.write(opened.error);
  process.exit(3);
}
const job = opened.job;
if (job) {
  // A nested qj (an editor, a tool) never joins this job: the variable stays with this process only.
  delete process.env["QAJITSU_JOB_DIR"];
  // Everything this process writes passes the job's masker, Node's own warnings and traces included.
  for (const stream of [process.stdout, process.stderr]) {
    const original = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean;
    const masked = (chunk: unknown, ...rest: unknown[]): boolean =>
      original(
        typeof chunk === "string" || Buffer.isBuffer(chunk) ? job.masker.maskText(String(chunk)) : chunk,
        ...rest,
      );
    stream.write = masked;
  }
  // Every way out records the exit code, process.exit included (a run's own interrupt handler uses it).
  process.on("exit", (code) => {
    job.finishNow(code);
  });
  // A signal with no handler ends the process without an end record: the console shows it interrupted (ADR-0020).
}

const program = createProgram(readVersion(), {
  write: job ? job.write : (text) => process.stdout.write(text),
  writeError: job ? job.writeError : (text) => process.stderr.write(text),
  cwd: process.cwd(),
  nodeVersion: process.version,
  setExitCode: (code) => {
    process.exitCode = code;
  },
  // REQ-GEN-06/AC3: QAJitsu's own process and its children only; shell profiles are never edited.
  applyEnv: (env) => {
    applyToolchainEnv(process.env, env);
  },
  user: process.env["QAJITSU_USER"] ?? userInfo().username,
  openEditor: (file: string) =>
    new Promise<void>((resolve, reject) => {
      // $EDITOR may carry flags ("code -w"); split it into an argument array, never a shell string.
      const [cmd = "vi", ...args] = (process.env["VISUAL"] ?? process.env["EDITOR"] ?? "vi")
        .split(/\s+/)
        .filter(Boolean);
      spawn(cmd, [...args, file], { stdio: "inherit" })
        .on("exit", () => {
          resolve();
        })
        .on("error", reject);
    }),
  // Argument arrays only, never a shell string (security rules).
  openFile: (file: string) =>
    new Promise<void>((resolve) => {
      const [cmd, args] =
        process.platform === "darwin"
          ? ["open", [file]]
          : process.platform === "win32"
            ? ["explorer", [file]]
            : ["xdg-open", [file]];
      execFile(cmd, args, () => {
        resolve();
      });
    }),
  compressVideo: (input: string, output: string) =>
    new Promise<boolean>((resolve) => {
      execFile(
        "ffmpeg",
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          input,
          "-vf",
          "scale=960:-2",
          "-c:v",
          "libx264",
          "-crf",
          "32",
          "-preset",
          "veryfast",
          "-an",
          output,
        ],
        (error) => {
          resolve(error === null);
        },
      );
    }),
  openTrace: (file: string) =>
    new Promise<void>((resolve) => {
      // cli.js is the package's bin entry; it is not in the exports map, so resolve it next to package.json.
      const cli = join(dirname(createRequire(import.meta.url).resolve("playwright-core")), "cli.js");
      spawn(process.execPath, [cli, "show-trace", file], { stdio: "inherit" }).on("exit", () => {
        resolve();
      });
    }),
  ports: {
    env: process.env,
    home: homedir(),
    now: () => new Date(),
    random: Math.random,
    fetch: globalThis.fetch,
    gitExec: createGitExec(process.env),
    ...(job ? { masker: job.masker, jobId: job.id } : {}),
  },
  ...(job
    ? { ask: (question: string) => job.ask(question), mode: "job" as const }
    : interactive
      ? {
          ask: async (question: string) => {
            const rl = createInterface({ input: process.stdin, output: process.stderr });
            try {
              return await rl.question(question);
            } finally {
              rl.close();
            }
          },
        }
      : {}),
});

try {
  await program.parseAsync(process.argv);
} catch (error) {
  const code = usageExitCode(error);
  if (code === undefined) {
    if (job) {
      // The message only: a stack can carry values from deep inside, and the job's log is shown in a browser.
      job.writeError(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 3;
    } else throw error;
  } else process.exitCode = code;
} finally {
  const code = process.exitCode;
  await job?.finish(typeof code === "number" ? code : Number(code ?? 0));
}
