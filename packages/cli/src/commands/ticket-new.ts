import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ConfigError, QajitsuError, TicketKeySchema } from "@qajitsu/core";
import type { RuntimePorts } from "../adapters.js";
import { loadProject, resolveConfigPath } from "../project.js";
import type { CommandIO } from "./fetch.js";

/**
 * `qajitsu ticket new <KEY> --title "<summary>"` (REQ-CTX-21/AC2): writes a local requirement as `<tickets_dir>/<KEY>.md`
 * for a project that uses file tickets (`jira.type: file`), from a template with its front matter, a description and
 * an example criterion, ready to be edited and fetched. An existing ticket is never overwritten.
 *
 * @returns 0 with the file's path printed, 3 on errors.
 */
export async function runTicketNew(
  rawKey: string,
  options: { readonly title: string },
  io: CommandIO,
  ports: RuntimePorts,
): Promise<number> {
  try {
    const key = TicketKeySchema.safeParse(rawKey);
    if (!key.success)
      throw new ConfigError(
        "TICKET_KEY_INVALID",
        `Invalid ticket key '${rawKey.slice(0, 40)}': e.g. SHOP-482.`,
        {},
      );
    const title = options.title.trim();
    if (title === "" || title.length > 200 || /[\r\n]/.test(title))
      throw new ConfigError("TICKET_TITLE_INVALID", "--title is one line of at most 200 characters.", {});
    const project = await loadProject(io.cwd, ports.project);
    const jira = project.config.jira;
    if (jira.type !== "file")
      throw new ConfigError(
        "TICKETS_NOT_LOCAL",
        "This project takes tickets from Jira; local tickets need jira: { type: file, tickets_dir: <folder> }.",
        {},
      );
    const dir = resolveConfigPath(jira.tickets_dir ?? ".", project.qaDir, ports.home);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${key.data}.md`);
    const template = [
      "---",
      `key: ${key.data}`,
      `summary: ${title}`,
      "status: Ready for QA",
      "labels: []",
      "---",
      "",
      "## Description",
      "",
      "What the change does and for whom; the details a tester needs.",
      "",
      "## Acceptance criteria",
      "",
      "- Replace this with the first criterion: one observable outcome per line (AC1, AC2, ... in this order).",
      "",
    ].join("\n");
    // Never overwrites an existing ticket in either format.
    const json = `${key.data}.json`;
    if (
      await stat(join(dir, json)).then(
        () => true,
        () => false,
      )
    )
      throw new ConfigError("TICKET_EXISTS", `${key.data} exists already as ${json}.`, {});
    await writeFile(file, template, { flag: "wx" }).catch((error: unknown) => {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")
        throw new ConfigError("TICKET_EXISTS", `${key.data} exists already: ${file}.`, {});
      throw error;
    });
    io.write(
      `Wrote ${file}\nEdit its description and criteria, then: qajitsu fetch ${key.data} --ref <repo>=<branch>\n`,
    );
    return 0;
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(`Error${code}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 3;
  }
}
