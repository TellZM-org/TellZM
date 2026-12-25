/**
 * Feature 057 — whiteboard_embed PageBlock create/delete + access resolution.
 *
 * NOT wired through SyncedBlockRef (research.md §4). The embed block is just
 * a PageBlock(type='whiteboard_embed', props.whiteboardId=...). Live propagation
 * goes over the existing socket layer keyed on whiteboardId.
 */
import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "./whiteboard.service.js";
import { boardPageIsOpen, canViewWhiteboard } from "../../lib/whiteboard-permissions.js";
import { checkPageAccess } from "../page/page-permission.service.js";
import { deleteBlock, insertBlock } from "../page/page-block.service.js";

type Ctx = { userId: string; workspaceId: string };

export async function createWhiteboardEmbedBlock(
  prisma: PrismaClient,
  ctx: Ctx,
  pageId: string,
  whiteboardId: string,
  blockPosition?: number,
  /** Accepted for older callers; not stored (R-B10). */
  _parentBlockId?: string | null,
): Promise<ServiceResult<{ block: { id: string; pageId: string; type: string; position: number; props: Record<string, unknown> } }>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null }, select: { workspaceId: true } });
  if (!page || !(await checkPageAccess(prisma, pageId, ctx.userId, "view"))) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Page not found" } };
  }
  if (page.workspaceId !== ctx.workspaceId) return { ok: false, error: { code: "FORBIDDEN", message: "Page is in a different workspace" } };
  const canEdit = await checkPageAccess(prisma, pageId, ctx.userId, "edit");
  if (!canEdit) return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on this page" } };

  const wb = await prisma.whiteboard.findUnique({ where: { id: whiteboardId }, select: { id: true, deletedAt: true, homePageId: true } });
  if (!wb || wb.deletedAt || !(await boardPageIsOpen(prisma, ctx.userId, wb.homePageId))) {
    return { ok: false, error: { code: "WHITEBOARD_DELETED", message: "Source whiteboard not available" } };
  }
  const canView = await canViewWhiteboard(prisma, ctx.userId, whiteboardId);
  if (!canView) return { ok: false, error: { code: "FORBIDDEN", message: "No view access on the source whiteboard" } };

  // Through the page's live document when there is one (C2); appended when no position is given. No block
  // is stored with a parent (R-B10).
  const inserted = await insertBlock(prisma, {
    pageId,
    type: "whiteboard_embed",
    content: {},
    props: { whiteboardId },
    position: blockPosition,
    createdById: ctx.userId,
  });
  if ("error" in inserted) return { ok: false, error: { code: inserted.error, message: inserted.message } };
  const block = inserted.data;

  return {
    ok: true,
    data: {
      block: {
        id: block.id,
        pageId: block.pageId,
        type: block.type,
        position: block.position,
        props: block.props,
      },
    },
  };
}

export async function deleteWhiteboardEmbedBlock(
  prisma: PrismaClient,
  ctx: Ctx,
  pageId: string,
  blockId: string,
): Promise<ServiceResult<{ id: string }>> {
  const block = await prisma.pageBlock.findFirst({
    where: { id: blockId, pageId, type: "whiteboard_embed" },
    select: { id: true, pageId: true },
  });
  if (!block) return { ok: false, error: { code: "NOT_FOUND", message: "Embed block not found" } };
  const canEdit = await checkPageAccess(prisma, pageId, ctx.userId, "edit");
  if (!canEdit) return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on this page" } };

  // Through the page's live document when there is one (C2).
  const removed = await deleteBlock(prisma, blockId, ctx.userId);
  if ("error" in removed) return { ok: false, error: { code: removed.error, message: removed.message } };
  return { ok: true, data: { id: blockId } };
}
