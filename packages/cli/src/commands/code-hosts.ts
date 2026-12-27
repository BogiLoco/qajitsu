import type { CodeHost } from "@qajitsu/core";
import { buildAdapters, type RuntimePorts } from "../adapters.js";
import type { RunSession } from "../session.js";

/** The project's code hosts, for an app built or downloaded for the analysed commit (REQ-ENV-06/AC1). */
export const codeHostsOf = async (
  session: RunSession,
  ports: RuntimePorts,
): Promise<Readonly<Record<string, CodeHost>>> =>
  (
    await buildAdapters(
      session.project,
      {
        fetch: ports.fetch,
        logger: session.logger,
        now: ports.now,
        resolveSecret: (r) => session.resolveSecret(r),
        registerSecret: (v) => {
          session.masker.register(v);
        },
      },
      ports,
    )
  ).codeHosts;
