/**
 * Ends realtime connections tied to built-in sign-in sessions (spec 081 FR-024).
 *
 * Clerk session ids on cloud sockets are never disconnected here — only rooms
 * joined for local sessions when `AuthPort.localAccounts` is true.
 */
import type { PrismaClient } from "@prisma/client";
import { getPort } from "../../edition/registry.js";
import { getRealtimeIo } from "../../lib/realtime-io-slot.js";
import { reportError } from "../../lib/instrument.js";
import { findLiveSessionById } from "./session.service.js";

async function quietly(what: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    console.error(`[session-cutoff] ${what} failed:`, err);
    reportError(err, { tags: { kind: "session_cutoff", what } });
  }
}

/** Room name for one local session's sockets. */
export function sessionRoom(sessionId: string): string {
  return `session:${sessionId}`;
}

/** Disconnects every socket in the given session rooms. Safe when no server is up. */
export async function disconnectLocalSessionSockets(sessionIds: readonly string[]): Promise<void> {
  if (sessionIds.length === 0 || !getPort("auth").localAccounts) return;
  await quietly("ending local session sockets", async () => {
    const rooms = sessionIds.map(sessionRoom);
    getRealtimeIo()?.in(rooms).disconnectSockets(true);
  });
}

/** A company now requires two-step sign-in: connections that were open before would go on without it. */
export async function disconnectSessionsWithoutSecondFactor(prisma: PrismaClient, companyId: string): Promise<void> {
  if (!getPort("auth").localAccounts) return;
  await quietly("ending connections without a second factor", async () => {
    const sessions = await prisma.localSession.findMany({
      where: {
        endedAt: null,
        secondFactorAt: null,
        user: { companyMemberships: { some: { companyId, isActive: true } } },
      },
      select: { id: true },
    });
    await disconnectLocalSessionSockets(sessions.map(({ id }) => id));
  });
}

type SweepDeps = {
  prisma: PrismaClient;
  log: { warn: (obj: unknown, msg?: string) => void };
};

let sweepDbFailureLogged = false;

/** One query for all candidate sids; disconnects sockets whose session is not live. */
export async function sweepStaleLocalSessionSockets(deps: SweepDeps): Promise<void> {
  if (!getPort("auth").localAccounts) return;
  const io = getRealtimeIo();
  if (!io) return;

  const sids = new Set<string>();
  for (const socket of io.sockets.sockets.values()) {
    const sid = (socket.data["authClaims"] as { sid?: string | null } | undefined)?.sid;
    if (typeof sid === "string" && sid !== "") sids.add(sid);
  }
  if (sids.size === 0) return;

  const now = new Date();
  let live: Set<string>;
  try {
    const rows = await deps.prisma.localSession.findMany({
      where: { id: { in: [...sids] }, endedAt: null, expiresAt: { gt: now } },
      select: { id: true },
    });
    live = new Set(rows.map((r) => r.id));
    sweepDbFailureLogged = false;
  } catch (err) {
    if (!sweepDbFailureLogged) {
      sweepDbFailureLogged = true;
      deps.log.warn({ err }, "local session socket sweep skipped — database unavailable");
    }
    return;
  }

  const stale = [...sids].filter((id) => !live.has(id));
  await disconnectLocalSessionSockets(stale);
}

/** Whether this session of this person goes on. Always true where the sign-in is not our own. */
export async function isLocalSessionLive(
  prisma: PrismaClient,
  sessionId: string | null,
  userId: string,
): Promise<boolean> {
  if (!getPort("auth").localAccounts || sessionId === null || sessionId === "") return true;
  const row = await findLiveSessionById(prisma, sessionId);
  return row?.userId === userId;
}

/** Test-only: reset sweep log latch. */
export function __resetSessionSweepLogForTests(): void {
  sweepDbFailureLogged = false;
}
