import { dirname } from "node:path";
import { ConfigError, listProjects, projectPaths, qajitsuHome, resolveWorkspaceRoot } from "@qajitsu/core";
import { createMasker } from "@qajitsu/steps";
import { createCliSecretResolver, type RuntimePorts } from "../adapters.js";
import { deliverProjectNotifications } from "../commands/notify.js";
import { pluginLoader } from "../commands/plugin.js";
import { loadProject } from "../project.js";

/** How often the console delivers what waits in the projects' outboxes. */
export const CONSOLE_NOTIFY_MS = 60_000;

/**
 * One delivery pass over every registered project with notification channels (REQ-PUB-12/AC4, ADR-0022). Like every
 * console read it resolves `secret://env/` references only (environment and `.env.local`), never a secret manager; a
 * channel kept elsewhere is delivered by the next command of that project. Nothing throws.
 *
 * @param ports - The console's ports (environment, home, fetch, clock).
 * @param log - Where outcomes go; fields never hold a channel URL.
 */
export async function deliverConsoleNotifications(
  ports: RuntimePorts,
  log: (level: "info" | "warn", message: string, fields: Record<string, unknown>) => void,
): Promise<void> {
  const home = qajitsuHome(ports.env, ports.home);
  for (const record of await listProjects(home).catch(() => [])) {
    try {
      const project = await loadProject(dirname(record.qa_dir), {
        slug: record.slug,
        record,
        paths: projectPaths(home, record.slug),
        via: "console",
      });
      if (project.config.notifications.channels.length === 0) continue;
      const resolve = createCliSecretResolver(project, ports, createMasker());
      await deliverProjectNotifications(
        project,
        resolveWorkspaceRoot({
          configured: project.config.workspace.root,
          home: ports.home,
          cwd: project.qaDir,
        }),
        {
          resolveSecret: (ref) =>
            ref.startsWith("secret://env/")
              ? resolve(ref)
              : Promise.reject(
                  new ConfigError(
                    "NOTIFY_SECRET_NOT_READ",
                    "the console reads channel URLs from the environment only; the next command delivers this one",
                  ),
                ),
          plugins: pluginLoader(ports),
          fetch: ports.fetch,
          now: ports.now,
          log: (level, message, fields) => {
            log(level, message, { project: record.slug, ...fields });
          },
          budgetMs: 15_000,
        },
      );
    } catch (error) {
      log("warn", "notifications of a project not delivered", {
        project: record.slug,
        error: (error instanceof Error ? error.message : String(error)).split("\n")[0]?.slice(0, 200),
      });
    }
  }
}

/**
 * Delivers the outboxes now and then every {@link CONSOLE_NOTIFY_MS} while the console runs; one pass at a time.
 *
 * @returns a function that stops it
 */
export function startConsoleNotifications(
  ports: RuntimePorts,
  log: (level: "info" | "warn", message: string, fields: Record<string, unknown>) => void,
  everyMs = CONSOLE_NOTIFY_MS,
): () => void {
  let busy = false;
  const pass = (): void => {
    if (busy) return;
    busy = true;
    void deliverConsoleNotifications(ports, log).finally(() => {
      busy = false;
    });
  };
  pass();
  const timer = setInterval(pass, everyMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
