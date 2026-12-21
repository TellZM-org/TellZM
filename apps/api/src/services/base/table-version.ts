import type { PrismaClient } from "@prisma/client";

/**
 * Bump the parent table's `updatedAt` so it acts as a data-version signal for
 * consumers that cache by table (e.g. the data-table API read cache, feature
 * 069). Best-effort: a failure here must never fail the underlying write, so
 * callers `void` it. `@updatedAt` only auto-bumps when the BaseTable row itself
 * is written, which record writes don't do — hence this explicit touch.
 */
export async function touchTableVersion(prisma: PrismaClient, tableId: string): Promise<void> {
  try {
    await prisma.baseTable.update({ where: { id: tableId }, data: { updatedAt: new Date() } });
  } catch {
    /* table may be gone / concurrent delete — ignore */
  }
}
