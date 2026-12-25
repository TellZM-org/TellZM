import type { Prisma, PrismaClient } from "@prisma/client";
import { REPORT_SNAPSHOT_YEARS } from "@axon/shared-types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Saved days are kept for two years (spec 084, FR-017). */
function expired(now: Date): Prisma.ReportSnapshotWhereInput {
  const oldest = new Date(now);
  oldest.setUTCFullYear(oldest.getUTCFullYear() - REPORT_SNAPSHOT_YEARS);
  oldest.setUTCHours(0, 0, 0, 0);
  return { snapshotDate: { lt: oldest } };
}

/** A list of projects that no tile uses any more. The day leaves alone one that a running save has just written. */
function unusedScopes(now: Date): Prisma.ReportSnapshotScopeWhereInput {
  return { tiles: { none: {} }, createdAt: { lt: new Date(now.getTime() - DAY_MS) } };
}

export async function countExpiredSnapshots(db: PrismaClient, now: Date): Promise<number> {
  return db.reportSnapshot.count({ where: expired(now) });
}

export async function deleteExpiredSnapshots(db: PrismaClient, now: Date): Promise<number> {
  const { count } = await db.reportSnapshot.deleteMany({ where: expired(now) });
  await db.reportSnapshotScope.deleteMany({ where: unusedScopes(now) });
  return count;
}
