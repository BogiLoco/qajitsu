import type { ProjectConfig } from "@qajitsu/core";

/** A plugin the project needs and the setting that needs it (REQ-GEN-11/AC2). */
export interface PluginNeed {
  readonly id: string;
  readonly setting: string;
}

/**
 * The official plugins a project's configuration needs (REQ-GEN-11/AC2, AC10), each with the setting that needs it,
 * so `qj doctor` can name what is missing and `qj plugin remove` what still uses a plugin. The API runner is needed by
 * every run, the web and mobile runners by the test types that use them, the knowledge store only when the project has
 * a knowledge base.
 *
 * @param config - The project's configuration.
 * @param options - Whether the project has a knowledge base on disk, and its online knowledge sources.
 */
export function pluginNeeds(
  config: ProjectConfig,
  options: { readonly knowledge: boolean; readonly onlineSources?: readonly string[] },
): PluginNeed[] {
  const needs: PluginNeed[] = [];
  const need = (id: string, setting: string): void => {
    if (!needs.some((n) => n.id === id && n.setting === setting)) needs.push({ id, setting });
  };
  if (config.jira.type !== "file") {
    need("ticket-jira", `jira.type: ${config.jira.type}`);
    need("publish-jira", `jira.type: ${config.jira.type}`);
  }
  for (const [alias, host] of Object.entries(config.code_hosts))
    need(
      host.type === "local" ? "codehost-local" : `codehost-${host.type}`,
      `code_hosts.${alias}.type: ${host.type}`,
    );
  // Every lane runs through the API runner; the web and mobile runners only for the test types the project has.
  need("runner-api", "test runs");
  if (config.test_types.includes("web")) need("runner-web", "test_types: web");
  if (config.test_types.includes("mobile") || config.mobile !== undefined)
    need("runner-mobile", config.test_types.includes("mobile") ? "test_types: mobile" : "mobile");
  if (config.build !== undefined || Object.values(config.services).some((s) => s.kind === "compose"))
    need("env-compose", config.build !== undefined ? "build" : "services (compose)");
  if (config.secrets.vault) need("secrets-vault", "secrets.vault");
  if (config.secrets.doppler) need("secrets-doppler", "secrets.doppler");
  for (const cli of ["op", "aws", "gcp"] as const)
    if (config.secrets[cli]) need("secrets-cli", `secrets.${cli}`);
  if (config.messages !== undefined)
    need("messages-webhooksite", `messages.provider: ${config.messages.provider}`);
  for (const channel of config.notifications.channels)
    need(
      channel.type === "email" ? "notify-email" : "notify-webhook",
      `notifications.channels.${channel.name}.type: ${channel.type}`,
    );
  for (const [i, source] of config.test_cases.entries())
    if (source.type !== "file") need("testcases", `test_cases[${String(i)}].type: ${source.type}`);
  if (config.archive !== undefined) need("evidence-s3", `archive.type: ${config.archive.type}`);
  if (config.publish.oversized !== undefined)
    need("evidence-s3", `publish.oversized.type: ${config.publish.oversized.type}`);
  if (options.knowledge)
    need(`knowledge-${config.knowledge.store}`, `knowledge.store: ${config.knowledge.store}`);
  if (config.knowledge.confluence !== undefined) need("knowledge-confluence", "knowledge.confluence");
  // Knowledge sources added from online systems (`confluence:SHOP`, `jira:payments`) need their plugin too.
  for (const source of options.onlineSources ?? []) {
    if (source.startsWith("confluence:")) need("knowledge-confluence", `knowledge source ${source}`);
    if (source.startsWith("jira:") && config.jira.type !== "file")
      need("ticket-jira", `knowledge source ${source}`);
  }
  return needs;
}
