import type { DbClient } from "./session.service.js";
import { readLogRetentionDays } from "./security-event.service.js";

const MS_DAY = 24 * 60 * 60 * 1000;
const SESSION_RETENTION_DAYS = 30;
const PASSWORD_RESET_RETENTION_DAYS = 7;
const DEFAULT_BATCH_SIZE = 500;

export type AuthCleanupCounts = {
  securityEvents: number;
  sessions: number;
  passwordResets: number;
};

export type AuthCleanupOptions = {
  now?: Date;
  batchSize?: number;
};

async function deleteInBatches(
  findIds: (take: number) => Promise<string[]>,
  deleteIds: (ids: string[]) => Promise<number>,
  batchSize: number,
): Promise<number> {
  let total = 0;
  while (true) {
    const ids = await findIds(batchSize);
    if (ids.length === 0) break;
    total += await deleteIds(ids);
    if (ids.length < batchSize) break;
  }
  return total;
}

async function pruneSecurityEvents(db: DbClient, cutoff: Date, batchSize: number): Promise<number> {
  return deleteInBatches(
    async (take) =>
      (
        await db.securityEvent.findMany({
          where: { createdAt: { lt: cutoff } },
          select: { id: true },
          orderBy: { createdAt: "asc" },
          take,
        })
      ).map((row) => row.id),
    async (ids) => (await db.securityEvent.deleteMany({ where: { id: { in: ids } } })).count,
    batchSize,
  );
}

async function pruneSessions(db: DbClient, sessionCutoff: Date, batchSize: number): Promise<number> {
  return deleteInBatches(
    async (take) =>
      (
        await db.localSession.findMany({
          where: {
            OR: [
              { endedAt: { lt: sessionCutoff } },
              { endedAt: null, expiresAt: { lt: sessionCutoff } },
            ],
          },
          select: { id: true },
          orderBy: { createdAt: "asc" },
          take,
        })
      ).map((row) => row.id),
    async (ids) => (await db.localSession.deleteMany({ where: { id: { in: ids } } })).count,
    batchSize,
  );
}

async function prunePasswordResets(db: DbClient, resetCutoff: Date, batchSize: number): Promise<number> {
  return deleteInBatches(
    async (take) =>
      (
        await db.passwordReset.findMany({
          where: {
            OR: [
              { usedAt: { lt: resetCutoff } },
              { usedAt: null, expiresAt: { lt: resetCutoff } },
            ],
          },
          select: { id: true },
          orderBy: { createdAt: "asc" },
          take,
        })
      ).map((row) => row.id),
    async (ids) => (await db.passwordReset.deleteMany({ where: { id: { in: ids } } })).count,
    batchSize,
  );
}

/** Daily sweep of short-lived built-in sign-in rows (self-hosted installations). */
export async function runAuthCleanupSweep(
  db: DbClient,
  options: AuthCleanupOptions = {},
): Promise<AuthCleanupCounts> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError(`batchSize must be a positive integer, got ${batchSize}`);
  }

  const logCutoff = new Date(now.getTime() - readLogRetentionDays() * MS_DAY);
  const sessionCutoff = new Date(now.getTime() - SESSION_RETENTION_DAYS * MS_DAY);
  const resetCutoff = new Date(now.getTime() - PASSWORD_RESET_RETENTION_DAYS * MS_DAY);

  const [securityEvents, sessions, passwordResets] = await Promise.all([
    pruneSecurityEvents(db, logCutoff, batchSize),
    pruneSessions(db, sessionCutoff, batchSize),
    prunePasswordResets(db, resetCutoff, batchSize),
  ]);

  return { securityEvents, sessions, passwordResets };
}
