/**
 * Page snapshot adapter.
 *
 * Serializes a Page (title + ordered blocks) into a PageSnapshotPayload and
 * applies the inverse during a restore.
 *
 * Mapping summary — PageBlock (Prisma row) → PageBlockDTO:
 *   id, pageId, parentBlockId, type, content, props, position, direction,
 *   createdById, updatedById      → straight copy
 *   createdAt, updatedAt           → ISO string via .toISOString()
 *   childBlocks                    → omitted (DTO field is optional; blocks
 *                                    are returned flat, ordered by position,
 *                                    and the parentBlockId edges preserve
 *                                    the tree)
 *
 * On restore we wipe + recreate. `position` is reset to the array index so
 * that successive saves produce stable, dense ordinals. Other fields
 * round-trip exactly. `updatedAt` is necessarily fresh after restore
 * (Prisma @updatedAt) — that's expected; the snapshot tracks intent, not
 * the original timestamp of every individual block.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { BLOCK_LOAD_ORDER } from "../../page/block-order.js";
import type { PageBlockDTO, PageSnapshotPayload } from "@axon/shared-types";
import type { SnapshotAdapter } from "./index.js";

// The page services are loaded on first use, not imported: they import the
// snapshot service (and through the live document its projection does), and
// the snapshot service imports this adapter. A static import makes that a
// load-time cycle, in which a module of the cycle can bind another before it
// has finished loading.
async function pageServices() {
  const [blocks, documents, registry, rows, projection] = await Promise.all([
    import("../../page/page-block.service.js"),
    import("../../page/page-document.service.js"),
    import("../../page/live/registry.js"),
    import("../../page/document-rows.js"),
    import("../../page/live/projection.js"),
  ]);
  return {
    replacePageBlocksRaw: blocks.replacePageBlocksRaw,
    ...documents,
    currentLiveDeps: registry.currentLiveDeps,
    restoredRows: rows.restoredRows,
    newServerBlockId: projection.newServerBlockId,
  };
}

/** A snapshot's blocks as the rows a restore writes: ids, authors and creation times kept. */
function restoredBlocks(payload: PageSnapshotPayload) {
  return payload.blocks.map((b) => ({
    // Preserve the original id so backlinks / synced-block refs that
    // pointed at this block survive a restore. The replace clears the
    // pre-restore rows first.
    id: b.id,
    parentBlockId: b.parentBlockId,
    type: b.type,
    content: b.content,
    props: b.props,
    direction: b.direction,
    createdById: b.createdById,
    updatedById: b.updatedById,
    createdAt: new Date(b.createdAt),
    // updatedAt is @updatedAt — Prisma will refresh it; passing it here
    // would be ignored anyway.
  }));
}

export const pageAdapter: SnapshotAdapter<PageSnapshotPayload> = {
  entityType: "PAGE",

  async serialize(prisma: PrismaClient, pageId: string): Promise<PageSnapshotPayload | null> {
    const page = await prisma.page.findUnique({
      where: { id: pageId },
      select: { id: true, title: true, deletedAt: true },
    });
    if (!page || page.deletedAt) return null;

    const blocks = await prisma.pageBlock.findMany({
      where: { pageId },
      orderBy: BLOCK_LOAD_ORDER,
    });

    const blockDTOs: PageBlockDTO[] = blocks.map((b) => ({
      id: b.id,
      pageId: b.pageId,
      parentBlockId: b.parentBlockId,
      // PageBlock.type is `String` in Prisma but constrained to the BlockType
      // union in shared-types. Narrow via a plain `as` cast (matching
      // page-block.service.ts:blockToDTO). `as unknown as` is forbidden.
      type: b.type as PageBlockDTO["type"],
      content: b.content,
      props: b.props as Record<string, unknown>,
      position: b.position,
      direction: b.direction,
      createdById: b.createdById,
      updatedById: b.updatedById,
      createdAt: b.createdAt.toISOString(),
      updatedAt: b.updatedAt.toISOString(),
    }));

    return {
      entityType: "PAGE",
      title: page.title,
      blocks: blockDTOs,
    };
  },

  async apply(
    tx: Prisma.TransactionClient,
    pageId: string,
    payload: PageSnapshotPayload,
  ): Promise<void> {
    await tx.page.update({
      where: { id: pageId },
      data: { title: payload.title },
    });

    // Wipe and recreate in the block service (one version bump). The rows are
    // restored as they were saved: never refused or altered for content the
    // package does not recognise, authors and creation times kept.
    const { replacePageBlocksRaw, restoredRows, newServerBlockId } = await pageServices();
    // A paragraph row holding a whole document is restored as its typed rows (T107).
    const rows = await restoredRows(tx, restoredBlocks(payload), newServerBlockId);
    await replacePageBlocksRaw(
      tx,
      pageId,
      // dense 1-based ordinal, reset on apply
      rows.map((b, idx) => ({ ...b, position: idx + 1 })),
      null,
      { onUnrecognised: "keep" },
    );
  },

  // What people typed in the page's live document is stored (and so in the pre-restore version) first.
  async settle(_prisma: PrismaClient, pageId: string): Promise<void> {
    const { settleLiveDoc, currentLiveDeps } = await pageServices();
    await settleLiveDoc(currentLiveDeps(), pageId);
  },

  // The same rows as `apply`, then the live document of the page is rebuilt from them (`page:reset`, reason "restore").
  async restore(prisma: PrismaClient, pageId: string, payload: PageSnapshotPayload, actorId: string): Promise<void> {
    const { replacePageBlocks, currentLiveDeps } = await pageServices();
    await replacePageBlocks(currentLiveDeps(), pageId, restoredBlocks(payload), { id: actorId, name: "" }, "restore", {
      prisma,
      alsoInTransaction: async (tx) => {
        await tx.page.update({ where: { id: pageId }, data: { title: payload.title } });
      },
    });
  },

  async resolveWorkspaceId(prisma: PrismaClient, pageId: string): Promise<string | null> {
    // Honor soft-delete (parity with serialize). A soft-deleted page is
    // not snapshottable and should not resolve to a workspace from the
    // adapter's perspective.
    const row = await prisma.page.findUnique({
      where: { id: pageId },
      select: { workspaceId: true, deletedAt: true },
    });
    if (!row || row.deletedAt) return null;
    return row.workspaceId;
  },
};
