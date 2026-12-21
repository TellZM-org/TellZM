/**
 * Retention of kept originals (`PageBlockLegacy`, spec 079 T054, research.md R-C5).
 *
 * A kept original is the whole row of a page block as it was before a writer
 * or the conversion rewrote it. The table has no foreign key (the copy is meant
 * to outlive the row), so nothing removes it by cascade. Two rules remove it,
 * and nothing else in this file deletes anything:
 *  1. 30 days after it was saved (`savedAt`);
 *  2. when its page is permanently deleted: in the transaction that deletes the
 *     page (directly, as a child page by cascade, or with its workspace), and
 *     by the daily purge for a page that is gone by any other path.
 * Customer content must not outlive its page.
 */
import type { Prisma, PrismaClient } from "@prisma/client";

/** Days a kept original is kept after it was saved. */
export const KEPT_ORIGINAL_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

type Db = PrismaClient | Prisma.TransactionClient;

/** The pages given and every page below them (a page's permanent delete takes its child pages by cascade). */
export async function pageIdsWithDescendants(db: Db, pageIds: string[]): Promise<string[]> {
  if (pageIds.length === 0) return [];
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    WITH RECURSIVE tree(id) AS (
      SELECT "id" FROM "Page" WHERE "id" = ANY(${pageIds}::text[])
      UNION
      SELECT p."id" FROM "Page" p JOIN tree t ON p."parentPageId" = t."id"
    )
    SELECT "id" FROM tree`;
  return rows.map((row) => row.id);
}

/**
 * Deletes the kept originals of those of `pageIds` that no longer exist. Call
 * it in the transaction that deleted the pages, after the delete: a page that
 * was not deleted after all keeps its originals.
 */
export async function deleteKeptOriginalsOfGonePages(tx: Db, pageIds: string[]): Promise<number> {
  if (pageIds.length === 0) return 0;
  return tx.$executeRaw`
    DELETE FROM "PageBlockLegacy" l
    WHERE l."pageId" = ANY(${pageIds}::text[])
      AND NOT EXISTS (SELECT 1 FROM "Page" p WHERE p."id" = l."pageId")`;
}

/** Permanently deletes the pages `where` names (and, by cascade, their child pages) with their kept originals, in one transaction. */
export async function deletePagesWithKeptOriginals(
  prisma: PrismaClient,
  where: Prisma.PageWhereInput,
): Promise<{ pages: number; keptOriginals: number }> {
  return prisma.$transaction(
    async (tx) => {
      const due = (await tx.page.findMany({ where, select: { id: true } })).map((p) => p.id);
      if (due.length === 0) return { pages: 0, keptOriginals: 0 };
      const affected = await pageIdsWithDescendants(tx, due);
      const deleted = await tx.page.deleteMany({ where: { AND: [{ id: { in: due } }, where] } });
      const keptOriginals = await deleteKeptOriginalsOfGonePages(tx, affected);
      return { pages: deleted.count, keptOriginals };
    },
    { timeout: 120_000 },
  );
}

/** Permanently deletes the workspaces `where` names (their pages go by cascade) with the kept originals of those pages, in one transaction. */
export async function deleteWorkspacesWithKeptOriginals(
  prisma: PrismaClient,
  where: Prisma.WorkspaceWhereInput,
): Promise<{ workspaces: number; keptOriginals: number }> {
  return prisma.$transaction((tx) => deleteWorkspacesWithKeptOriginalsIn(tx, where), { timeout: 120_000 });
}

/** `deleteWorkspacesWithKeptOriginals` in the caller's transaction, for a caller that deletes more in it. */
export async function deleteWorkspacesWithKeptOriginalsIn(
  tx: Prisma.TransactionClient,
  where: Prisma.WorkspaceWhereInput,
): Promise<{ workspaces: number; keptOriginals: number }> {
  const pages = (await tx.page.findMany({ where: { workspace: where }, select: { id: true } })).map((p) => p.id);
  const deleted = await tx.workspace.deleteMany({ where });
  const keptOriginals = await deleteKeptOriginalsOfGonePages(tx, pages);
  return { workspaces: deleted.count, keptOriginals };
}

function expiryOf(now: Date): Date {
  return new Date(now.getTime() - KEPT_ORIGINAL_DAYS * DAY_MS);
}

/** Rule 1: kept originals saved more than 30 days before `now`. */
export async function deleteExpiredKeptOriginals(prisma: PrismaClient, now: Date): Promise<number> {
  return (await prisma.pageBlockLegacy.deleteMany({ where: { savedAt: { lt: expiryOf(now) } } })).count;
}

/** Rule 2, for a page gone by a path that did not take its kept originals with it. */
export async function deleteKeptOriginalsOfMissingPages(prisma: PrismaClient): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "PageBlockLegacy" l
    WHERE NOT EXISTS (SELECT 1 FROM "Page" p WHERE p."id" = l."pageId")`;
}

/**
 * What a purge run would delete, counted once each: kept originals older than
 * 30 days, of a page that is gone, or of a page the run is about to delete
 * (`duePageIds`, descendants included).
 */
export async function countKeptOriginalsDue(prisma: PrismaClient, now: Date, duePageIds: string[]): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ count: number }>>`
    SELECT COUNT(*)::int AS count FROM "PageBlockLegacy" l
    WHERE l."savedAt" < ${expiryOf(now)}
       OR l."pageId" = ANY(${duePageIds}::text[])
       OR NOT EXISTS (SELECT 1 FROM "Page" p WHERE p."id" = l."pageId")`;
  return rows[0]?.count ?? 0;
}
