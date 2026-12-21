import { createHash, randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

export type DbClient = PrismaClient | Prisma.TransactionClient;

/** Runs inside the transaction that is given, or in one of its own. */
export async function withDbTransaction<T>(
  db: DbClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if ("$transaction" in db && typeof db.$transaction === "function") {
    return db.$transaction(fn);
  }
  return fn(db as Prisma.TransactionClient);
}

export type SessionEndReason =
  | "sign_out"
  | "password_change"
  | "password_reset"
  | "two_step_reset"
  | "removal"
  | "expired";

const SESSION_IDLE_DAYS = 30;
const SESSION_MAX_DAYS = 90;
const TOUCH_MIN_INTERVAL_MS = 5 * 60 * 1000;

const MS_DAY = 24 * 60 * 60 * 1000;

export type CreateSessionInput = {
  userId: string;
  secondFactorAt: Date | null;
  userAgent: string | null;
  ipAddress: string | null;
};

export type SessionListItem = {
  id: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  secondFactorAt: Date | null;
  userAgent: string | null;
  ipAddress: string | null;
  current: boolean;
};

function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function idleExpiry(from: Date): Date {
  return new Date(from.getTime() + SESSION_IDLE_DAYS * MS_DAY);
}

function maxExpiry(createdAt: Date): Date {
  return new Date(createdAt.getTime() + SESSION_MAX_DAYS * MS_DAY);
}

function capExpiry(createdAt: Date, candidate: Date): Date {
  const max = maxExpiry(createdAt);
  return candidate.getTime() > max.getTime() ? max : candidate;
}

export async function createSession(
  db: DbClient,
  input: CreateSessionInput,
): Promise<{ sessionId: string; token: string }> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(token);
  const now = new Date();
  const expiresAt = capExpiry(now, idleExpiry(now));
  const row = await db.localSession.create({
    data: {
      userId: input.userId,
      tokenHash,
      expiresAt,
      secondFactorAt: input.secondFactorAt,
      userAgent: input.userAgent,
      ipAddress: input.ipAddress,
    },
    select: { id: true },
  });
  return { sessionId: row.id, token };
}

const LIVE_SELECT = {
  id: true,
  userId: true,
  createdAt: true,
  secondFactorAt: true,
  endedAt: true,
  expiresAt: true,
  user: { select: { clerkId: true, deletedAt: true } },
} as const;

export type LiveSession = {
  sessionId: string;
  userId: string;
  /** `User.clerkId`: the `sub` of the short-lived token. */
  sub: string;
  createdAt: Date;
  secondFactorAt: Date | null;
};

type LiveRow = Prisma.LocalSessionGetPayload<{ select: typeof LIVE_SELECT }>;

function toLiveSession(row: LiveRow | null, now: Date): LiveSession | null {
  if (!row || !isLive(row, now)) return null;
  return {
    sessionId: row.id,
    userId: row.userId,
    sub: row.user.clerkId,
    createdAt: row.createdAt,
    secondFactorAt: row.secondFactorAt,
  };
}

function isLive(
  row: { endedAt: Date | null; expiresAt: Date; user: { deletedAt: Date | null } },
  now: Date,
): boolean {
  return row.endedAt === null && row.expiresAt.getTime() > now.getTime() && row.user.deletedAt === null;
}

export async function findLiveSession(
  db: DbClient,
  token: string,
  now: Date = new Date(),
): Promise<LiveSession | null> {
  const tokenHash = hashSessionToken(token);
  return toLiveSession(await db.localSession.findUnique({ where: { tokenHash }, select: LIVE_SELECT }), now);
}

export async function findLiveSessionById(
  db: DbClient,
  sessionId: string,
  now: Date = new Date(),
): Promise<LiveSession | null> {
  return toLiveSession(await db.localSession.findUnique({ where: { id: sessionId }, select: LIVE_SELECT }), now);
}

export async function isSessionLive(
  db: DbClient,
  sessionId: string,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  return (await findLiveSessionById(db, sessionId, now))?.userId === userId;
}

export async function touchSession(
  db: DbClient,
  sessionId: string,
  now: Date = new Date(),
): Promise<void> {
  const row = await db.localSession.findUnique({
    where: { id: sessionId },
    select: { id: true, createdAt: true, lastSeenAt: true, endedAt: true, expiresAt: true },
  });
  if (!row || row.endedAt !== null || row.expiresAt.getTime() <= now.getTime()) return;
  if (now.getTime() - row.lastSeenAt.getTime() < TOUCH_MIN_INTERVAL_MS) return;
  const nextExpiry = capExpiry(row.createdAt, idleExpiry(now));
  await db.localSession.update({
    where: { id: sessionId },
    data: { lastSeenAt: now, expiresAt: nextExpiry },
  });
}

export async function endSession(
  db: DbClient,
  args: { sessionId: string; userId: string; reason: SessionEndReason },
  now: Date = new Date(),
): Promise<string | null> {
  const result = await db.localSession.updateMany({
    where: { id: args.sessionId, userId: args.userId, endedAt: null },
    data: { endedAt: now, endedReason: args.reason },
  });
  return result.count > 0 ? args.sessionId : null;
}

/** Ends what `where` names and returns the ids. One statement, so that no session slips in between. */
async function endSessions(
  db: DbClient,
  where: Prisma.LocalSessionWhereInput,
  reason: SessionEndReason,
  now: Date,
): Promise<string[]> {
  const { count } = await db.localSession.updateMany({
    where: { ...where, endedAt: null },
    data: { endedAt: now, endedReason: reason },
  });
  if (count === 0) return [];
  const ended = await db.localSession.findMany({
    where: { ...where, endedAt: now, endedReason: reason },
    select: { id: true },
  });
  return ended.map((session) => session.id);
}

export async function endOtherSessions(
  db: DbClient,
  userId: string,
  keepSessionId: string,
  reason: SessionEndReason,
  now: Date = new Date(),
): Promise<string[]> {
  return endSessions(db, { userId, id: { not: keepSessionId } }, reason, now);
}

export async function endAllSessions(
  db: DbClient,
  userId: string,
  reason: SessionEndReason,
  now: Date = new Date(),
): Promise<string[]> {
  return endSessions(db, { userId }, reason, now);
}

/** The live sessions of a person, newest use first. */
export async function listSessions(
  db: DbClient,
  userId: string,
  currentSessionId: string | null,
  now: Date = new Date(),
): Promise<SessionListItem[]> {
  const rows = await db.localSession.findMany({
    where: { userId, endedAt: null, expiresAt: { gt: now } },
    orderBy: { lastSeenAt: "desc" },
    select: {
      id: true,
      createdAt: true,
      lastSeenAt: true,
      expiresAt: true,
      secondFactorAt: true,
      userAgent: true,
      ipAddress: true,
    },
  });
  return rows.map((row) => ({ ...row, current: row.id === currentSessionId }));
}
