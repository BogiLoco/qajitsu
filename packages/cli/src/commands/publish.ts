import { formatDecision } from "@qajitsu/verifier";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createFilePublisher } from "@qajitsu/adapter-files";
import type * as JiraPublishPlugin from "@qajitsu/adapter-publish-jira";
import { lazyPublisher } from "../plugins/lazy.js";
import { jiraMediaHosts, pluginFetch, sessionPlugins } from "./plugin.js";
import {
  ConfigError,
  GateFailedError,
  QajitsuError,
  type PublishAttachment,
  type Publisher,
} from "@qajitsu/core";
import {
  renderCommentPreview,
  renderJiraAdf,
  renderJiraWiki,
  zip,
  type CommentFailure,
  type CommentModel,
  type StoredLink,
} from "@qajitsu/report";
import { createMasker } from "@qajitsu/steps";
import { gateNoSecrets } from "@qajitsu/verifier";
import type { RuntimePorts } from "../adapters.js";
import { openSession, type ModelPorts, type RunSession } from "../session.js";
import { annotatedFirst } from "./annotated.js";
import type { CommandIO } from "./fetch.js";
import { exportRunTelemetry } from "./telemetry.js";
import { certificateForPublish, certifiedVerdict } from "./certificate.js";
import { applyVerdictPolicy, runWorkflow } from "./workflow.js";
import { collectAndReport } from "./audit-collect.js";
import { notificationPath, notifyNow, runEndedLines } from "./notify.js";
import { attachmentLimitOf, attachmentStoreOf, storableOversized, storedKey } from "../attachment-store.js";
import { anchorJournal, codeAccessNote, computeVerdict, writeReports, type RunVerdict } from "./verdict.js";

/** Options of `qajitsu publish`. */
export interface PublishOptions {
  readonly run?: string | undefined;
  /** Skip the confirmation preview (REQ-VER-10/AC2). */
  readonly autoPublish?: boolean | undefined;
}

/** What `run.json` remembers about publishing (REQ-PUB-04/AC1, REQ-VER-10/AC2). */
interface PublishRecord {
  readonly commentId: string;
  readonly url?: string | undefined;
  readonly at: string;
  readonly publisher: string;
  readonly preview: "confirmed" | "auto";
  readonly attachmentNames: readonly string[];
  readonly skipped: readonly { readonly name: string; readonly reason: string }[];
  /** Files put into object storage (REQ-PUB-02/AC3); their links are in the comment only, never in run.json. */
  readonly stored?: readonly Omit<StoredLink, "url">[];
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webm: "video/webm",
  mp4: "video/mp4",
  zip: "application/zip",
};

/**
 * Builds `<TICKET>_<RUN-ID>_evidence.zip` from the manifest entries, the manifest and the reports only
 * (REQ-PUB-02/AC1, invariant 7). Every entry is secret-scanned uncompressed before zipping.
 *
 * @throws {GateFailedError} `PUBLISH_GATES_FAILED` when an entry contains a registered secret.
 */
export async function buildEvidenceZip(session: RunSession, v: RunVerdict): Promise<PublishAttachment> {
  const { ws, masker } = session;
  const paths = [
    // Playwright traces stay local: they hold network headers (session tokens) inside compressed data.
    ...v.manifest.filter((m) => m.kind !== "trace").map((m) => `evidence/${m.path}`),
    // A run in which no case ran (all BLOCKED or NOT_RUN) wrote no evidence and has no manifest; its statuses still
    // publish (found by the console self-test). With evidence the manifest is always there: invariant 7 holds.
    ...(v.manifest.length > 0 ||
    (await stat(ws.path("evidence", "manifest.json")).then(
      () => true,
      () => false,
    ))
      ? ["evidence/manifest.json"]
      : []),
    "report/report.html",
    "report/matrix.md",
    "report/matrix.csv",
    "report/junit.xml",
  ];
  const entries = await Promise.all(
    paths.map(async (p) => ({ name: p, data: new Uint8Array(await readFile(join(ws.dir, p))) })),
  );
  const leaking = entries
    .filter((e) => masker.containsSecret(Buffer.from(e.data).toString("utf8")))
    .map((e) => e.name);
  if (leaking.length > 0)
    throw new GateFailedError(
      "PUBLISH_GATES_FAILED",
      `Secret scan failed: ${leaking.join(", ")} contain a secret value.`,
      {},
    );
  const name = `${ws.ticket}_${ws.runId}_evidence.zip`;
  // REQ-PRJ-10/AC2, REQ-PUB-02/AC1: the zip is an export of the project, kept in its exports/ folder.
  const exportsDir = session.project.project
    ? join(session.project.project.paths.exports, ws.ticket)
    : ws.path("report");
  await mkdir(exportsDir, { recursive: true });
  const path = join(exportsDir, name);
  const data = zip(entries);
  await writeFile(path, data);
  return { path, name, mimeType: "application/zip", bytes: data.byteLength };
}

/** Builds the comment model from the computed verdict (REQ-PUB-01). */
function commentModel(
  session: RunSession,
  v: RunVerdict,
  user: string,
  now: Date,
  attachments: readonly PublishAttachment[],
  notes: readonly string[],
  stored: readonly StoredLink[] = [],
): CommentModel {
  const { ws, masker } = session;
  const failures: CommentFailure[] = v.cases.flatMap((c) => {
    if (c.status !== "FAILED" && c.status !== "FLAKY") return [];
    const title = v.plan.cases.find((p) => p.id === c.caseId)?.title ?? c.caseId;
    return c.failures.map((f) => ({
      caseId: c.caseId,
      title,
      status: c.status,
      stepId: f.stepId,
      field: f.field,
      expected: masker.maskJson(f.expected),
      actual: masker.maskJson(f.actual),
      attachments: attachments.filter((a) => a.name.startsWith(`${c.caseId}_${f.stepId}`)).map((a) => a.name),
    }));
  });
  return {
    ticket: ws.ticket,
    runId: ws.runId,
    date: now.toISOString(),
    environment: v.environment,
    repos: Object.fromEntries(Object.entries(ws.record.repos).map(([k, r]) => [k, r.sha])),
    ...(codeAccessNote(ws.record.data) ? { codeAccess: codeAccessNote(ws.record.data) } : {}),
    executor: user,
    planVersion: v.approval.version,
    planSha256: v.approval.sha256,
    ...(v.approvalNote ? { approvalNote: v.approvalNote } : {}),
    decision: formatDecision(v.decision),
    rows: v.rows,
    summary: v.summary,
    failures,
    reproduce: `qajitsu evidence ${ws.ticket} --run ${ws.runId} --failed`,
    ...consoleLinkOf(session),
    attachments: attachments.map((a) => a.name),
    notes,
    ...(stored.length > 0 ? { stored } : {}),
    observations: v.observations,
    fixCheck: v.fixCheck,
    budget: v.budget,
    ...(v.versions ? { versions: v.versions } : {}),
  };
}

export function publisherFor(session: RunSession, ports: RuntimePorts): Publisher {
  const { project, ws, masker, logger } = session;
  const jira = project.config.jira;
  if (jira.type === "file") return createFilePublisher(ws.path("report", "published"));
  const flavor = jira.type;
  return lazyPublisher(`jira-${flavor}`, async () =>
    (await sessionPlugins(session).load<typeof JiraPublishPlugin>("publish-jira")).createJiraPublisher(
      {
        flavor,
        baseUrl: jira.base_url ?? "",
        email: jira.email,
        token: jira.token ?? "",
        maxAttachmentBytes: project.config.publish.max_attachment_mb * 1_000_000,
      },
      {
        fetch: pluginFetch(
          sessionPlugins(session),
          ports.fetch,
          "publish-jira",
          [project.config.jira.base_url],
          jiraMediaHosts(project.config),
        ),
        logger,
        now: ports.now,
        resolveSecret: session.resolveSecret,
        registerSecret: (v) => {
          masker.register(v);
        },
      },
    ),
  );
}

/**
 * `qajitsu publish <TICKET>`: posts the results comment and attachments to the ticket (REQ-PUB-01..04).
 * Statuses and gates are recomputed from disk first; nothing is published unless every gate passes
 * and a human confirmed the preview, or auto-publish was chosen explicitly (REQ-VER-07, REQ-VER-10).
 *
 * @returns 0 published, 2 preview declined (not published), 3 refused or failed.
 */
export async function runPublish(
  rawKey: string,
  options: PublishOptions,
  io: CommandIO,
  ports: RuntimePorts & ModelPorts,
  user: string,
  compressVideo?: (input: string, output: string) => Promise<boolean>,
): Promise<number> {
  const masker = ports.masker ?? createMasker();
  try {
    const session = await openSession(rawKey, options.run, io.cwd, ports, masker);
    const { ws, events, project } = session;
    if (ws.record.data["results"] === undefined)
      throw new ConfigError("RUN_NOT_EXECUTED", "This run has no results yet; run 'qajitsu run' first.", {});
    // Benchmark runs have seeded bugs on, an overridden model and an automatic approval: never published.
    if (ws.record.data["bench"] !== undefined)
      throw new ConfigError(
        "BENCH_RUN_NOT_PUBLISHABLE",
        `Run ${ws.runId} is a benchmark run and is never published.`,
        {},
      );
    // REQ-VER-25/AC6: a retest has only the ticket's failed cases; published, it would read as the ticket's result.
    if (ws.record.data["retest"] !== undefined)
      throw new ConfigError(
        "RETEST_NOT_PUBLISHABLE",
        `Run ${ws.runId} is a retest of some cases and is not published as the ticket's result; share its report instead.`,
        {},
      );
    // REQ-VER-06/AC4: a queued audit is collected first; while its batch is unanswered nothing is published.
    if ((await collectAndReport(session, io, ports.now)) === "pending") {
      io.write(
        `Not published: the audit of run ${ws.runId} is still in the provider's batch; run qajitsu audit collect ${ws.ticket} --run ${ws.runId} --wait, then publish.\n`,
      );
      return 2;
    }
    const verdict = await computeVerdict(session, ports.now);
    await writeReports(session, verdict);
    if (!verdict.ok) {
      throw new GateFailedError(
        "PUBLISH_GATES_FAILED",
        `Publish gates failed: ${verdict.failed.map((g) => `${g.gate} (${g.problems.slice(0, 3).join("; ")})`).join(", ")}`,
        {
          gates: verdict.failed.map((g) => g.gate),
        },
      );
    }
    // REQ-VER-15: the certificate is issued before anything leaves the run, so the comment can name it.
    const certificate = await certificateForPublish(
      session,
      io,
      ports.now,
      certifiedVerdict(verdict),
      ports.fetch,
    );
    const evidenceZip = await buildEvidenceZip(session, verdict);
    // Failure screenshots and videos are attached individually so they show without unzipping (REQ-PUB-02/AC2).
    const failing = new Set(
      verdict.cases.filter((c) => c.status === "FAILED" || c.status === "FLAKY").map((c) => c.caseId),
    );
    const media: PublishAttachment[] = [];
    // REQ-EVD-08/AC5: annotated screenshots first, so the comment shows where a step failed.
    for (const m of annotatedFirst(
      verdict.manifest.filter(
        (e) => failing.has(e.caseId) && (e.kind === "screenshot" || e.kind === "video"),
      ),
      (e) => e.path,
    )) {
      const ext = m.path.split(".").at(-1) ?? "bin";
      media.push({
        path: ws.path("evidence", m.path),
        name: `${m.caseId}_${m.stepId ?? "case"}_${m.path.split("/").at(-1) ?? m.path}`,
        mimeType: MIME[ext] ?? "application/octet-stream",
        bytes: (await stat(ws.path("evidence", m.path))).size,
      });
    }
    // REQ-PUB-02/AC3: the configured limit, lowered to what the ticket system itself takes.
    const publisher = publisherFor(session, ports);
    const limit = await attachmentLimitOf(project.config.publish.max_attachment_mb, publisher, io);
    const limitMb = `${String(Math.floor(limit / 1e6))} MB`;
    const oversizedConfig = project.config.publish.oversized;
    const store = await attachmentStoreOf(session, ports.fetch, ports.now);
    // REQ-EVD-06/AC2: videos over the limit are compressed (ffmpeg) before upload when possible.
    for (let i = 0; i < media.length; i += 1) {
      const item = media[i];
      if (item?.mimeType !== "video/webm" || item.bytes <= limit || !compressVideo) continue;
      const output = ws.path("report", "media", `${item.name.replace(/\.webm$/, "")}.mp4`);
      await mkdir(ws.path("report", "media"), { recursive: true });
      if (await compressVideo(item.path, output).catch(() => false)) {
        const bytes = (await stat(output)).size;
        if (bytes < item.bytes)
          media[i] = {
            path: output,
            name: `${item.name.replace(/\.webm$/, "")}.mp4`,
            mimeType: "video/mp4",
            bytes,
          };
      }
    }
    const zipHash = createHash("sha256")
      .update(await readFile(evidenceZip.path))
      .digest("hex");
    const oversized = [evidenceZip, ...media].filter((a) => a.bytes > limit);
    // A Jira that takes no attachments at all was switched off on purpose: nothing goes elsewhere instead. A file
    // over 2 GB is not read into memory for an upload; it stays in the run folder.
    const storable = (a: PublishAttachment): boolean =>
      store !== undefined && storableOversized(a.bytes, limit);
    // The preview says where an oversized file goes; it is uploaded only once publishing is confirmed.
    const oversizedNotes = oversized.map((a) =>
      store && oversizedConfig && storable(a)
        ? `${a.name} (${String(Math.ceil(a.bytes / 1e6))} MB) is larger than the ${limitMb} limit: it goes to object storage (${store.id}) and the comment links it for ${String(oversizedConfig.link_hours)} h.`
        : `${a.name} (${String(Math.ceil(a.bytes / 1e6))} MB) is larger than the ${limitMb} limit and stays in the run folder.`,
    );
    const otherNotes = [
      `Evidence zip sha256 ${zipHash}; Playwright traces stay in the run folder.`,
      ...certificate,
    ];
    const notes = [...oversizedNotes, ...otherNotes];
    const attachments = [evidenceZip, ...media];
    const model = commentModel(
      session,
      verdict,
      user,
      ports.now(),
      attachments.filter((a) => a.bytes <= limit),
      notes,
    );
    const adf = renderJiraAdf(model);
    const wiki = renderJiraWiki(model);
    const preview = renderCommentPreview(model);
    const secrets = gateNoSecrets(
      [
        { name: "comment (ADF)", text: JSON.stringify(adf) },
        { name: "comment (wiki)", text: wiki },
      ],
      (t) => masker.containsSecret(t),
    );
    if (!secrets.ok)
      throw new GateFailedError(
        "PUBLISH_GATES_FAILED",
        `Secret scan failed: ${secrets.problems.join("; ")}`,
        {},
      );

    // REQ-VER-10: human preview by default; auto-publish only when chosen, and recorded.
    io.write(`${preview}\n`);
    const auto = options.autoPublish === true || project.config.publish.auto;
    let mode: PublishRecord["preview"];
    if (auto) {
      mode = "auto";
    } else if (io.ask) {
      // REQ-PUB-12/AC1: a console job's preview waits for a person, who may not be looking at the console.
      if (io.mode === "job")
        await notifyNow(session, ports, "publish-preview", {
          title: `${ws.ticket}: the result comment waits for a publish decision`,
          lines: runEndedLines(
            verdict.cases.map((c) => c.status),
            verdict.ok,
          ),
        });
      const answer = (await io.ask(`Publish this to ${ws.ticket}? [y/N] `)).trim().toLowerCase();
      events.emit("publish", { kind: "user", name: user }, "publish.preview", { answer });
      if (answer !== "y" && answer !== "yes") {
        io.write("Not published.\n");
        return 2;
      }
      mode = "confirmed";
    } else {
      throw new ConfigError(
        "PUBLISH_PREVIEW_REQUIRED",
        "Publishing needs a confirmed preview; pass --auto-publish or set publish.auto in CI.",
        {},
      );
    }

    const previous = ws.record.data["publish"] as PublishRecord | undefined;
    // REQ-PUB-02/AC3: after the confirmation the oversized files go to object storage; the comment links them.
    let comment = { adf, wiki };
    const stored: StoredLink[] = [];
    const toStore = oversized.filter(storable);
    if (store && oversizedConfig && toStore.length > 0) {
      for (const a of toStore) {
        const data = await readFile(a.path);
        const sha256 = createHash("sha256").update(data).digest("hex");
        const put = await store.put(
          storedKey(oversizedConfig.prefix, ws.ticket, ws.runId, sha256, a.name),
          data,
          {
            mimeType: a.mimeType,
            expiresInSeconds: oversizedConfig.link_hours * 3600,
          },
        );
        events.emit("publish", { kind: "system", name: "orchestrator" }, "attachment.stored", {
          name: a.name,
          key: put.key,
          bytes: put.bytes,
          sha256,
          expiresAt: put.expiresAt,
          store: store.id,
        });
        stored.push({ name: a.name, bytes: put.bytes, sha256, url: put.url, expiresAt: put.expiresAt });
      }
      const linked = commentModel(
        session,
        verdict,
        user,
        ports.now(),
        attachments.filter((a) => a.bytes <= limit),
        otherNotes,
        stored,
      );
      comment = { adf: renderJiraAdf(linked), wiki: renderJiraWiki(linked) };
      // The links are made by code and carry the store's key id (as every S3 link does), never a secret: the scan
      // reads the comment with each link replaced, so the key id stays masked everywhere else (INV-8).
      const unlinked = (text: string): string =>
        stored.reduce((t, l) => t.split(l.url).join("<stored link>"), text);
      const scanned = gateNoSecrets(
        [
          { name: "comment (ADF)", text: unlinked(JSON.stringify(comment.adf)) },
          { name: "comment (wiki)", text: unlinked(comment.wiki) },
        ],
        (t) => masker.containsSecret(t),
      );
      if (!scanned.ok)
        throw new GateFailedError(
          "PUBLISH_GATES_FAILED",
          `Secret scan failed: ${scanned.problems.join("; ")}; nothing was published, the uploaded files stay under ${oversizedConfig.prefix}${ws.ticket}/${ws.runId}/ in the store.`,
          {},
        );
    }
    const result = await publisher.publish({
      ticket: ws.ticket,
      runId: ws.runId,
      comment,
      // Files over the limit are linked or stay in the run folder; none is sent for the ticket to refuse.
      attachments: attachments.filter((a) => a.bytes <= limit),
      ...(previous
        ? { previous: { commentId: previous.commentId, attachmentNames: previous.attachmentNames } }
        : {}),
    });
    const record: PublishRecord = {
      commentId: result.commentId,
      url: result.url,
      at: ports.now().toISOString(),
      publisher: publisher.id,
      preview: mode,
      attachmentNames: [
        ...new Set([...(previous?.attachmentNames ?? []), ...result.attachments.map((a) => a.name)]),
      ],
      skipped: [
        ...result.skipped,
        ...oversized
          .filter((a) => !stored.some((l) => l.name === a.name))
          .map((a) => ({
            name: a.name,
            reason: `${String(Math.ceil(a.bytes / 1e6))} MB is over the ${limitMb} limit`,
          })),
      ],
      ...(stored.length > 0
        ? {
            stored: stored.map((l) => ({
              name: l.name,
              bytes: l.bytes,
              sha256: l.sha256,
              expiresAt: l.expiresAt,
            })),
          }
        : {}),
    };
    await ws.update({
      data: { ...ws.record.data, publish: record },
      checkpoints: [...ws.record.checkpoints, { stage: "publish", at: record.at }],
    });
    events.emit("publish", { kind: "user", name: user }, "publish.done", {
      commentId: result.commentId,
      updated: result.updated,
      preview: mode,
      attachments: result.attachments.length,
      skipped: result.skipped.length,
    });
    io.write(
      `${result.updated ? "Updated" : "Published"} ${ws.ticket} comment ${result.commentId}${result.url ? `: ${result.url}` : ""}\n`,
    );
    for (const s of record.skipped) io.write(`  not attached: ${s.name} (${s.reason})\n`);
    for (const l of stored)
      io.write(`  stored outside the ticket: ${l.name}, link valid until ${l.expiresAt}\n`);
    // REQ-FLOW-04: the ticket moves after the comment is up, by the computed statuses only.
    const workflow = runWorkflow(session, ports);
    if (workflow)
      await applyVerdictPolicy(
        session,
        io,
        workflow,
        publisher,
        verdict.cases.map((c) => c.status),
        verdict.budget.length > 0,
      );
    // REQ-OBS-03: export what this command added to the journal; telemetry never changes the result.
    await anchorJournal(session);
    const telemetry = await exportRunTelemetry(session, ports.fetch);
    if (telemetry?.error !== undefined) io.writeError(`Telemetry export failed: ${telemetry.error}\n`);
    return 0;
  } catch (error) {
    const code = error instanceof QajitsuError ? ` [${error.code}]` : "";
    io.writeError(
      masker.maskText(`Error${code}: ${error instanceof Error ? error.message : String(error)}\n`),
    );
    return 3;
  }
}

/** The run's page in the project's console for the comment (REQ-WEB-17/AC3), when `console_url` is set. */
function consoleLinkOf(session: RunSession): { consoleLink?: string } {
  const { config } = session.project;
  const base = (config.console_url ?? config.notifications.console_url)?.replace(/\/+$/, "");
  if (base === undefined) return {};
  const slug = session.project.project?.slug ?? config.project;
  return {
    consoleLink: `${base}${notificationPath(slug, { ticket: session.ws.ticket, runId: session.ws.runId })}`,
  };
}
