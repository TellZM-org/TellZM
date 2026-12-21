import type { PrismaClient } from "@prisma/client";

/** Deleted items are kept 30 days; those deleted before this rule came into an environment keep their 90. */
export const PURGE_DAYS_AFTER_CUTOVER = 30;
export const PURGE_DAYS_BEFORE_CUTOVER = 90;
export const PURGE_CUTOVER_KEY = "purge_cutover_at";
const DAY_MS = 24 * 60 * 60 * 1000;

/** When the 30 days began here; null before the purge has run for the first time. */
export async function readPurgeCutOver(prisma: PrismaClient): Promise<Date | null> {
  const row = await prisma.systemSettings.findUnique({ where: { key: PURGE_CUTOVER_KEY } });
  if (typeof row?.value !== "string") return null;
  const cutOver = new Date(row.value);
  return Number.isNaN(cutOver.getTime()) ? null : cutOver;
}

/** Days left until the purge deletes an item for good: what the trash shows. */
export function daysUntilPurge(deletedAt: Date, cutOver: Date | null, now = new Date()): number {
  const kept =
  cutOver !== null && deletedAt < cutOver
    ? PURGE_DAYS_BEFORE_CUTOVER
    : PURGE_DAYS_AFTER_CUTOVER;
  return Math.max(0, Math.round(kept - (now.getTime() - deletedAt.getTime()) / DAY_MS));
}
