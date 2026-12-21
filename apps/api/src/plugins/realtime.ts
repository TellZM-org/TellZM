import type { FastifyInstance } from "fastify";
import socketPlugin from "./socket.plugin.js";

/**
 * The realtime (Socket.io) layer is a load-bearing, app-wide change gated by a
 * single kill-switch. Default OFF — with the flag unset the plugin is never
 * registered, `fastify.socketService` stays undefined, and every guarded
 * `socketService?.emit…` call across the API is a no-op, exactly as before.
 */
export function isRealtimeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["REALTIME_ENABLED"] === "true";
}

export async function registerRealtime(fastify: FastifyInstance): Promise<void> {
  if (!isRealtimeEnabled()) return;
  await fastify.register(socketPlugin);
  fastify.log.info("Realtime enabled: socket.io plugin registered");
}
