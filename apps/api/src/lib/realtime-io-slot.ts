import type { Server } from "socket.io";

/**
 * The Socket.io server of this process, for the services that must end a
 * connection (spec 081 T058). Services must not import the socket plugin; for
 * sending events they have `realtime-slot.ts`. Empty while realtime is off.
 */
let server: Server | null = null;

export function setRealtimeIo(io: Server | null): void {
  server = io;
}

export function getRealtimeIo(): Server | null {
  return server;
}
