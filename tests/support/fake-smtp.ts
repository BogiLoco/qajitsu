import { createServer, type AddressInfo, type Server } from "node:net";

/** What a fake SMTP server was told: the commands and the message data. */
export interface SmtpReceived {
  readonly commands: string[];
  data: string;
}

/** A running fake SMTP server on 127.0.0.1. */
export interface FakeSmtp {
  readonly port: number;
  readonly received: SmtpReceived;
  /** Resolves when a client connection has closed. */
  readonly disconnected: Promise<void>;
  close(): Promise<void>;
}

/**
 * A minimal SMTP server for tests (REQ-PUB-12): plain connection on 127.0.0.1, records what it is told and accepts
 * every message, or refuses the login with 535 when `refuseAuth` is set (`echoAuth`: the reply repeats the client's
 * login line, as a misbehaving server could), or never answers the end of a message when `stallData` is set.
 *
 * @param options - How the server misbehaves.
 * @returns the running server
 */
export async function startFakeSmtp(
  options: { readonly refuseAuth?: boolean; readonly echoAuth?: boolean; readonly stallData?: boolean } = {},
): Promise<FakeSmtp> {
  const received: SmtpReceived = { commands: [], data: "" };
  let onDisconnect: () => void = () => undefined;
  const disconnected = new Promise<void>((resolve) => {
    onDisconnect = resolve;
  });
  const server: Server = createServer((socket) => {
    let inData = false;
    let buffer = "";
    socket.write("220 test ESMTP\r\n");
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (inData) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end < 0) return;
          if (options.stallData === true) return;
          received.data += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          socket.write("250 queued\r\n");
          continue;
        }
        const nl = buffer.indexOf("\r\n");
        if (nl < 0) return;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        received.commands.push(line);
        const verb = line.split(" ")[0]?.toUpperCase() ?? "";
        if (verb === "EHLO") socket.write("250-test\r\n250 AUTH PLAIN LOGIN\r\n");
        else if (verb === "AUTH")
          socket.write(
            options.refuseAuth === true
              ? `535 bad login${options.echoAuth === true ? `: ${line}` : ""}\r\n`
              : "235 ok\r\n",
          );
        else if (verb === "DATA") {
          inData = true;
          socket.write("354 go on\r\n");
        } else if (verb === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      onDisconnect();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    received,
    disconnected,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
