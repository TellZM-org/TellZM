/**
 * Ends the live connections of people who lost access (spec 081 T058).
 *
 * A socket is asked for its rights when it connects. Without this, a person who
 * was removed keeps getting the workspace's events until their tab is closed.
 *
 * Call these after the write has been committed. They never reject, because the
 * removal itself has succeeded. A socket is found through its rooms, so with a shared adapter
 * between several API processes it is found in all of them; without one, in
 * this process only, like every event.
 *
 * A socket closed by the server does not connect again by itself. That is right
 * here: the person's next request is refused and the page shows it.
 */
import type { Redis } from "ioredis";
import type { PrismaClient } from "@prisma/client";
import { getRealtimeIo } from "../lib/realtime-io-slot.js";
import { reportError } from "../lib/instrument.js";
import { userAccessRechecked } from "./page/live/access-notify.js";

async function quietly(what: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    console.error(`[access-cutoff] ${what} failed:`, err);
    reportError(err, { tags: { kind: "access_cutoff", what } });
  }
}

/** A database that answers slowly must not keep a removed person connected. */
const NOTICE_MAX_MS = 2_000;

/** An open page says "no access" only when it was told before the connection ended. */
async function tellOpenPages(userId: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    userAccessRechecked(userId),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, NOTICE_MAX_MS);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * The person may not use the product any more, or must sign in again everywhere. Wait for this one: their
 * cached sign-in is gone when it settles, so the next request is refused. The sockets follow by themselves.
 */
export async function endUserAccess(
  deps: { prisma: PrismaClient; redis?: Redis | null | undefined },
  userId: string,
): Promise<void> {
  const { redis } = deps;
  if (redis) {
    await quietly("forgetting a person's cached sign-in", async () => {
      const user = await deps.prisma.user.findUnique({ where: { id: userId }, select: { clerkId: true } });
      if (user) await redis.del(`user:${user.clerkId}`);
    });
  }
  void quietly("ending a person's connections", async () => {
    await tellOpenPages(userId);
    getRealtimeIo()?.in(`user:${userId}`).disconnectSockets(true);
  });
}

/**
 * The person may not use this workspace any more. A socket belongs to one
 * workspace and can enter only rooms of that one, so the sockets of this
 * workspace are closed; the person's tabs in other workspaces stay connected.
 */
export async function endWorkspaceAccess(userId: string, workspaceId: string): Promise<void> {
  await quietly("ending a person's connections to a workspace", async () => {
    await tellOpenPages(userId);
    const sockets = (await getRealtimeIo()?.in(`user:${userId}`).fetchSockets()) ?? [];
    for (const socket of sockets) {
      if (socket.data["workspaceId"] === workspaceId) socket.disconnect(true);
    }
  });
}

/** The workspaces are gone, alone or with their company: nobody stays connected to them. */
export async function endWorkspaces(workspaceIds: string[]): Promise<void> {
  if (workspaceIds.length === 0) return;
  await quietly("ending the connections to deleted workspaces", async () => {
    getRealtimeIo()
      ?.in(workspaceIds.map((id) => `workspace:${id}`))
      .disconnectSockets(true);
  });
}
