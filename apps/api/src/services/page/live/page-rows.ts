import type { PrismaClient } from "@prisma/client";
import { BLOCK_LOAD_ORDER } from "../block-order.js";
import type { StoredBlock } from "@axon/page-doc";

/** A page row as the live document is built from it (`plainText` so a row kept opaque can be restored whole). */
export type LiveRow = StoredBlock & { plainText: string };

/**
 * A page's rows as the live document is built from them: the blocks in order,
 * and the `contentVersion` those rows were read at. Null for a page that does
 * not exist or is deleted.
 *
 * The order is `position`, then `createdAt`, then `id` (the tie-break the
 * conversion uses too). Every row is a top-level node of the document, whatever
 * its `parentBlockId`: the editor has always shown rows that way. Positions
 * count per parent, so a child's may tie with a top-level one; the tie-break
 * makes the order the same on every load.
 */
export async function readPageRowsForLive(
  prisma: PrismaClient,
  pageId: string,
): Promise<{ workspaceId: string; contentVersion: number; blocks: LiveRow[] } | null> {
  const page = await prisma.page.findFirst({
    where: { id: pageId, deletedAt: null },
    select: {
      workspaceId: true,
      contentVersion: true,
      blocks: {
        orderBy: BLOCK_LOAD_ORDER,
        select: { id: true, type: true, content: true, props: true, direction: true, plainText: true },
      },
    },
  });
  if (!page) return null;
  return { workspaceId: page.workspaceId, contentVersion: page.contentVersion, blocks: page.blocks };
}
