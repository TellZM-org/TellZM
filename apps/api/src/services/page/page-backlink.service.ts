import type { PrismaClient } from "@prisma/client";
import { BLOCK_LOAD_ORDER } from "./block-order.js";
import { blockMentions, fillerBudget, sharingFillers } from "@axon/page-doc";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PageBacklinkDTO } from "@axon/shared-types";
import { getPageAccess, pageWhere } from "../project-access/index.js";

// ─── Recompute Backlinks ────────────────────────────────────

export async function recomputeBacklinks(
  prisma: PrismaClient,
  pageId: string,
): Promise<ServiceResult<{ count: number }>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  // A stable order: `position` counts within each parent, so this is not document
  // order across nested blocks, but the same block is "the first one mentioning a
  // target" on every run.
  const blocks = await prisma.pageBlock.findMany({
    where: { pageId },
    select: { id: true, type: true, content: true, props: true, direction: true },
    orderBy: BLOCK_LOAD_ORDER,
  });

  // Collect all page mentions from blocks
  const mentions = new Map<string, string>(); // targetPageId -> sourceBlockId

  // A filler cell mentions nothing: the whole page is read without one.
  const mentionsOf = sharingFillers(fillerBudget(0), () => blocks.map((block) => blockMentions(block)));
  for (const [index, block] of blocks.entries()) {
    const targetIds = (mentionsOf[index] ?? [])
      .filter((m) => m.kind === "page")
      .map((m) => m.id);
    for (const targetId of targetIds) {
      if (targetId !== pageId) {
        // Only the first block mentioning each target is kept
        if (!mentions.has(targetId)) {
          mentions.set(targetId, block.id);
        }
      }
    }
  }

  // Only pages that exist, are not deleted and are in the source page's workspace are linked:
  // a backlink shows the source's title on the target, so it never crosses a workspace.
  const validTargets = new Set<string>();
  if (mentions.size > 0) {
    const existing = await prisma.page.findMany({
      where: { id: { in: Array.from(mentions.keys()) }, deletedAt: null, workspaceId: page.workspaceId },
      select: { id: true },
    });
    for (const p of existing) validTargets.add(p.id);
  }

  const data = Array.from(mentions.entries())
    .filter(([targetId]) => validTargets.has(targetId))
    .map(([targetId, blockId]) => ({
      sourcePageId: pageId,
      targetPageId: targetId,
      sourceBlockId: blockId,
    }));
  const stored = data.length;

  await prisma.$transaction(async (tx) => {
    // Delete all existing backlinks from this page
    await tx.pageBacklink.deleteMany({ where: { sourcePageId: pageId } });

    // Insert new backlinks

    if (data.length > 0) {
      await tx.pageBacklink.createMany({ data });
    }
  });

  // The backlinks stored: a target that was ignored (another workspace, missing, deleted) is not counted,
  // so the count does not tell a page of another workspace from an id that names no page.
  return { data: { count: stored } };
}

// ─── List Backlinks ─────────────────────────────────────────

export async function listBacklinks(
  prisma: PrismaClient,
  pageId: string,
  viewerId: string,
): Promise<ServiceResult<PageBacklinkDTO[]>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  // Only sources of the target's workspace that are not deleted and that the reader may open. Other rows stay unlisted.
  const access = await getPageAccess(prisma, viewerId, page.workspaceId);
  const backlinks = await prisma.pageBacklink.findMany({
    where: { targetPageId: pageId, sourcePage: pageWhere(access, { deletedAt: null }) },
    include: {
      sourcePage: { select: { title: true } },
      sourceBlock: { select: { content: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  const dtos: PageBacklinkDTO[] = backlinks.map((bl) => ({
    id: bl.id,
    sourcePageId: bl.sourcePageId,
    targetPageId: bl.targetPageId,
    sourceBlockId: bl.sourceBlockId,
    sourcePageTitle: bl.sourcePage.title,
    createdAt: bl.createdAt.toISOString(),
  }));

  return { data: dtos };
}
