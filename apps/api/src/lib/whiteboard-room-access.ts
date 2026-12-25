/**
 * Access to a board's live room (`whiteboard:{id}`, socket.plugin.ts).
 *
 * The live room follows the same rules as the REST read and save paths: the
 * level comes from `getWhiteboardAccess` (lib/whiteboard-permissions.ts), the
 * resolver behind `canViewWhiteboard` / `canEditWhiteboard`. View access
 * (`!== "NONE"`) admits a socket to the room and lets it send presence; edit
 * access (`=== "EDIT"`) is needed for patches, resyncs and the edit lock.
 *
 * A socket connects for one workspace, so a board outside that workspace, a
 * deleted board and a missing board all resolve to NONE: a refused join looks
 * the same whichever it was.
 */
import type { PrismaClient } from "@prisma/client";
import type { WhiteboardAccessLevel } from "@axon/shared-types";
import { getWhiteboardAccess } from "./whiteboard-permissions.js";

/** How long a socket's resolved level for a board is trusted before it is checked again. */
export const WHITEBOARD_ROOM_ACCESS_TTL_MS = 30_000;

export async function resolveWhiteboardRoomAccess(
  prisma: PrismaClient,
  userId: string,
  socketWorkspaceId: string,
  whiteboardId: string,
): Promise<WhiteboardAccessLevel> {
  const wb = await prisma.whiteboard.findFirst({
    where: { id: whiteboardId, workspaceId: socketWorkspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!wb) return "NONE";
  return getWhiteboardAccess(prisma, userId, whiteboardId);
}

export type WhiteboardRoomAccessCache = {
  /** The cached level while younger than the TTL, else a fresh one. `fresh` forces a new check. */
  get(whiteboardId: string, opts?: { fresh?: boolean }): Promise<WhiteboardAccessLevel>;
  /** Also a lookup under way: it may have read the state before a change, so its answer is not kept. */
  forget(whiteboardId: string): void;
};

/** A lookup that has not settled by then fails (closed: the event is refused). */
export const WHITEBOARD_ROOM_ACCESS_LOOKUP_TIMEOUT_MS = 5_000;

/** How long a failed lookup is remembered: calls in that window fail at once. */
export const WHITEBOARD_ROOM_ACCESS_FAILURE_TTL_MS = 2_000;

/**
 * One cache per socket, so a patch stream costs no query: a level is resolved
 * at most once per TTL per board (concurrent lookups share one query). A
 * failed lookup — including one that has not settled after `lookupTimeoutMs`,
 * so a hung database query cannot stall the socket's event queue — is not
 * cached and rejects; the caller refuses the event. The failure is remembered
 * for `failureTtlMs` (also for `fresh` calls): during a database stall the
 * events waiting behind it are refused at once instead of each waiting out
 * the timeout again.
 */
export function createWhiteboardRoomAccessCache(
  resolve: (whiteboardId: string) => Promise<WhiteboardAccessLevel>,
  opts: { ttlMs?: number; lookupTimeoutMs?: number; failureTtlMs?: number; now?: () => number } = {},
): WhiteboardRoomAccessCache {
  const ttlMs = opts.ttlMs ?? WHITEBOARD_ROOM_ACCESS_TTL_MS;
  const lookupTimeoutMs = opts.lookupTimeoutMs ?? WHITEBOARD_ROOM_ACCESS_LOOKUP_TIMEOUT_MS;
  const failureTtlMs = opts.failureTtlMs ?? WHITEBOARD_ROOM_ACCESS_FAILURE_TTL_MS;
  const now = opts.now ?? Date.now;
  const failedAt = new Map<string, number>();
  const entries = new Map<string, { level: WhiteboardAccessLevel; checkedAt: number }>();
  const inflight = new Map<string, Promise<WhiteboardAccessLevel>>();

  const withTimeout = (lookup: Promise<WhiteboardAccessLevel>): Promise<WhiteboardAccessLevel> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("whiteboard access lookup timed out")), lookupTimeoutMs);
    });
    return Promise.race([lookup, timeout]).finally(() => clearTimeout(timer));
  };

  return {
    get(whiteboardId, getOpts) {
      const cached = entries.get(whiteboardId);
      if (!getOpts?.fresh && cached && now() - cached.checkedAt < ttlMs) return Promise.resolve(cached.level);
      const pending = inflight.get(whiteboardId);
      if (pending) return pending;
      const failed = failedAt.get(whiteboardId);
      if (failed !== undefined && now() - failed < failureTtlMs) {
        return Promise.reject(new Error("whiteboard access lookup failed recently"));
      }
      const lookup: Promise<WhiteboardAccessLevel> = withTimeout(resolve(whiteboardId))
        .then(
          (level) => {
            if (inflight.get(whiteboardId) === lookup) {
              failedAt.delete(whiteboardId);
              entries.set(whiteboardId, { level, checkedAt: now() });
            }
            return level;
          },
          (err: unknown) => {
            failedAt.set(whiteboardId, now());
            throw err;
          },
        )
        .finally(() => {
          if (inflight.get(whiteboardId) === lookup) inflight.delete(whiteboardId);
        });
      inflight.set(whiteboardId, lookup);
      return lookup;
    },
    forget(whiteboardId) {
      entries.delete(whiteboardId);
      inflight.delete(whiteboardId);
      failedAt.delete(whiteboardId);
    },
  };
}
