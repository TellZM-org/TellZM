import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { installAuthPortSessionStub } from "../../__tests__/auth-test-port.js";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin, { type SocketPluginOptions } from "../socket.plugin.js";

export type LiveTab = { events: { event: string; payload: unknown }[]; names(): string[]; ask(event: string, data: unknown): Promise<unknown>; close(): void };

/** The real socket plugin behind a real server, and browser tabs that note everything they receive. */
export async function liveConnections(options: SocketPluginOptions = {}) {
  installAuthPortSessionStub();
  const app: FastifyInstance = Fastify();
  app.decorate("prisma", prisma);
  await app.register(socketPlugin, options);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const clients: ClientSocket[] = [];

  /** Settles once the connection is in its rooms: they are joined in the turn in which it comes to exist. */
  async function tab(userId: string, workspaceId: string): Promise<LiveTab> {
    const { clerkId } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { clerkId: true } });
    const client = ioClient(`http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`, {
      auth: { token: clerkId },
      query: { workspaceId },
      reconnection: false,
      forceNew: true,
      transports: ["websocket"],
    });
    clients.push(client);
    const events: LiveTab["events"] = [];
    client.onAny((event: string, payload: unknown) => {
      if (event !== "presence:update") events.push({ event, payload });
    });
    await new Promise<void>((resolve, reject) => {
      client.on("connect", resolve);
      client.on("connect_error", reject);
    });
    return {
      events,
      names: () => events.map((entry) => entry.event),
      ask: (event, data) => client.timeout(5_000).emitWithAck(event, data),
      close: () => client.disconnect(),
    };
  }

  /** Everything sent before this call has arrived: a last event to every tab comes after it on the same connection. */
  async function arrived(...tabs: LiveTab[]): Promise<void> {
    const mark = `mark:${Math.random()}`;
    app.socketService?.["io"].emit(mark);
    const until = Date.now() + 5_000;
    while (!tabs.every((entry) => entry.names().includes(mark))) {
      if (Date.now() > until) throw new Error("events did not arrive");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    for (const entry of tabs) entry.events.splice(entry.names().indexOf(mark), 1);
  }

  async function close(): Promise<void> {
    for (const client of clients) client.disconnect();
    await app.close();
  }
  return { app, tab, arrived, close };
}
