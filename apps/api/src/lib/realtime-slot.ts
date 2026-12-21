import type { SocketService } from "./socket-service.js";

// The realtime slot (spec 080, T020, R5). Services, workers and the publishers of
// spec 080 reach the Socket.io layer through this slot instead of holding the
// Fastify instance. The billing socket events of the hosted edition use the same idea.
//
// `index.ts` registers a lazy getter. The getter reads `fastify.socketService`,
// which is undefined when REALTIME_ENABLED is off, so callers get `undefined` and
// must treat that as "send nothing" (`getRealtimeSocketService()?.emit…`).

type SocketServiceAccessor =
  | SocketService
  | (() => SocketService | null | undefined)
  | null
  | undefined;

let accessor: SocketServiceAccessor = null;

/** Registers the socket service, or a getter that returns it. Call once at boot. */
export function setRealtimeSocketService(svc: SocketServiceAccessor): void {
  accessor = svc;
}

/** The socket service now, or undefined when realtime is off or not yet wired. */
export function getRealtimeSocketService(): SocketService | undefined {
  const current = typeof accessor === "function" ? accessor() : accessor;
  return current ?? undefined;
}
