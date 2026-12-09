import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { QajitsuError, RunCancelSchema, processAlive, readHolder } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import type { RuntimePorts } from "../adapters.js";
import type { ModelPorts } from "../session.js";
import { openSession } from "../session.js";
import type { CommandIO } from "./fetch.js";

/**
 * `qajitsu cancel <TICKET> [--run <id>] [--wait <s>] [--no-wait]` (REQ-WEB-12/AC4, ADR-0020): asks the running run to
 * stop by writing its `control/cancel.json`. The run aborts the case in progress (an error with the reason), leaves
 * the cases not started NOT_RUN, records the cancel in its journal and is never published. With `--wait` the command
 * waits for the run to let go of its lock; a run still holding it after that gets SIGTERM, as an interrupt would.
 *
 * @returns 0 when the run stopped (or the cancel was only requested with `--no-wait`), 2 when it still runs, 3 on errors.
 */
export async function runCancel(
  rawKey: string,
  options: {
    readonly run?: string | undefined;
    readonly wait?: string | undefined;
    readonly noWait?: boolean | undefined;
  },
  io: CommandIO,
  ports: RuntimePorts & ModelPorts,
  user: string,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<number> {
  try {
    const waitS = options.wait === undefined ? 60 : Number(options.wait);
    if (!Number.isInteger(waitS) || waitS < 0 || waitS > 3600) {
      io.writeError("--wait must be a number of seconds from 0 to 3600.\n");
      return 3;
    }
    const session = await openSession(rawKey, options.run, io.cwd, ports, ports.masker ?? createMasker());
    const { ws } = session;
    const request = RunCancelSchema.parse({ by: user, at: ports.now().toISOString() });
    await mkdir(ws.path("control"), { recursive: true, mode: 0o700 });
    const target = ws.path("control", "cancel.json");
    const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temp, `${JSON.stringify(request)}\n`, { mode: 0o600, flag: "wx" });
    await rename(temp, target);
    io.write(`Cancel requested for ${ws.ticket} run ${ws.runId}.\n`);
    if (options.noWait === true) return 0;
    const lock = ws.path("run.lock");
    for (let waited = 0; waited < waitS * 1000; waited += 500) {
      const holder = await readHolder(lock);
      if (holder === undefined || !processAlive(holder)) {
        io.write("The run stopped.\n");
        return 0;
      }
      await sleep(500);
    }
    // Still running: the interrupt, only to a qj process that still holds this run's lock. A lock left by a crashed run
    // can name a pid the system gave to another process since; that one is never signalled.
    const holder = await readHolder(lock);
    if (holder !== undefined && processAlive(holder)) {
      if (!(await isQajitsuProcess(holder))) {
        io.writeError(
          `Process ${String(holder)} holds this run's lock but is not a qj process; it was not signalled. The lock is taken over by the next qj command on the run.\n`,
        );
        return 2;
      }
      process.kill(holder, "SIGTERM");
      io.write(`The run did not stop in ${String(waitS)} s; sent it SIGTERM (process ${String(holder)}).\n`);
      return 2;
    }
    io.write("The run stopped.\n");
    return 0;
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(`Error${code}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 3;
  }
}

/** Whether a pid belongs to a qj process of this user (its command line names the CLI), asked of `ps`. */
const isQajitsuProcess = (pid: number): Promise<boolean> =>
  new Promise((resolve) => {
    execFile(
      "ps",
      ["-o", "command=", "-p", String(pid)],
      { timeout: 5_000, env: { ...process.env, LC_ALL: "C" } },
      (error, stdout) => {
        resolve(error === null && /qajitsu|\bqj\b|cli\/dist\/bin\.js|bin\.js/.test(stdout));
      },
    );
  });
