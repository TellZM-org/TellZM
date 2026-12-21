import type { PrismaClient, Prisma } from "@prisma/client";
import { BLOCK_LOAD_ORDER } from "./block-order.js";
import type { DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { assertCanCreate } from "../../edition/entitlements.js";
import type { PageDTO, CreatePageInput, UpdatePageInput, MovePageInput } from "@axon/shared-types";
import { recordSnapshot } from "../entity-snapshot/entity-snapshot.service.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { checkPageAccess } from "./page-permission.service.js";
import { notifyPageAccessChanged, notifyPagesAccessChanged } from "./live/access-notify.js";
import { createBlocksRaw, updateBlockRaw } from "./page-block.service.js";
import { copiedRows } from "./document-rows.js";
import type { Redis } from "ioredis";
import { publishPageUpdated } from "../workflow/page-events.js";
import { cancelWaitingRuns } from "../workflow/waiting-runs.js";
import { ITEM_DELETED } from "../workflow/run-reasons.js";
import { reportError } from "../../lib/instrument.js";

const PAGE_INCLUDE = {
  owner: { select: { id: true, name: true, avatarUrl: true } },
  _count: { select: { backlinksTo: true } },
} satisfies Prisma.PageInclude;

const PAGE_WITH_BLOCKS_INCLUDE = {
  ...PAGE_INCLUDE,
  blocks: {
    orderBy: BLOCK_LOAD_ORDER,
  },
} satisfies Prisma.PageInclude;

type PageRow = Prisma.PageGetPayload<{ include: typeof PAGE_INCLUDE }>;

function pageToDTO(row: PageRow, blocks?: unknown[]): PageDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    parentPageId: row.parentPageId,
    projectId: row.projectId,
    spaceId: row.spaceId,
    title: row.title,
    icon: row.icon,
    coverImageUrl: row.coverImageUrl,
    ownerId: row.ownerId,
    status: row.status,
    properties: row.properties as Record<string, unknown>,
    sortOrder: row.sortOrder,
    assignedToCompanyId: row.assignedToCompanyId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt?.toISOString() ?? null,
    deletedById: row.deletedById,
    contentVersion: row.contentVersion,
    ownerName: row.owner.name ?? undefined,
    ownerAvatarUrl: row.owner.avatarUrl ?? undefined,
    blocks: blocks as PageDTO["blocks"],
  };
}

// ─── Create ─────────────────────────────────────────────────

export async function createPage(
  prisma: PrismaClient,
  input: CreatePageInput & { ownerId: string },
): Promise<DetailedResult<PageDTO>> {
  // Verify workspace membership
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: input.workspaceId, userId: input.ownerId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };

  const gate = await assertCanCreate(prisma, { workspaceId: input.workspaceId }, "page", {
    actorUserId: input.ownerId,
  });
  if (!gate.ok) return gate.error;

  // Validate parent page if provided
  if (input.parentPageId) {
    const parent = await prisma.page.findFirst({
      where: { id: input.parentPageId, workspaceId: input.workspaceId, deletedAt: null },
    });
    if (!parent) return { error: "NOT_FOUND", message: "Parent page not found" };
  }

  // Calculate sortOrder if not provided
  let sortOrder = input.sortOrder ?? 0;
  if (input.sortOrder === undefined) {
    const last = await prisma.page.findFirst({
      where: { workspaceId: input.workspaceId, parentPageId: input.parentPageId ?? null, deletedAt: null },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    sortOrder = (last?.sortOrder ?? 0) + 1;
  }

  const page = await prisma.page.create({
    data: {
      workspaceId: input.workspaceId,
      parentPageId: input.parentPageId ?? null,
      projectId: input.projectId ?? null,
      spaceId: input.spaceId ?? null,
      title: input.title ?? "",
      icon: input.icon ?? null,
      coverImageUrl: input.coverImageUrl ?? null,
      ownerId: input.ownerId,
      status: input.status ?? "draft",
      properties: (input.properties as Prisma.InputJsonValue) ?? {},
      sortOrder,
    },
    include: PAGE_INCLUDE,
  });

  return { data: pageToDTO(page) };
}

// ─── Get ────────────────────────────────────────────────────

/**
 * One page with its blocks. With `viewerId`, the answer carries `canEdit`: the
 * answer of `checkPageAccess(edit)` for that person (spec 079 T029).
 *
 * A read writes nothing: a page with a live document is read as its rows are
 * (fix round 2 of phase 7, I-B). A tab handing its live changes over to REST
 * reads again when its save meets a newer version.
 */
export async function getPage(
  prisma: PrismaClient,
  pageId: string,
  opts?: { viewerId?: string },
): Promise<ServiceResult<PageDTO>> {
  const page = await prisma.page.findFirst({
    where: { id: pageId, deletedAt: null },
    include: PAGE_WITH_BLOCKS_INCLUDE,
  });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  const dto = pageToDTO(page, page.blocks);
  if (opts?.viewerId === undefined) return { data: dto };
  return { data: { ...dto, canEdit: await checkPageAccess(prisma, pageId, opts.viewerId, "edit") } };
}

// ─── List ───────────────────────────────────────────────────

export async function listPages(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  opts?: {
    parentPageId?: string | null;
    projectId?: string;
    spaceId?: string;
    status?: string;
    limit?: number;
    cursor?: string;
    /**
     * When true, each returned page is hydrated with its full nested
     * `childPages` tree (depth-first, one DB roundtrip across the workspace).
     * Used by the sidebar so users see sub-pages without per-node fetches.
     */
    includeChildren?: boolean;
  },
): Promise<ServiceResult<{ items: PageDTO[]; nextCursor: string | null }>> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };

  const limit = Math.min(opts?.limit ?? 50, 200);
  const where: Prisma.PageWhereInput = {
    workspaceId,
    deletedAt: null,
  };
  if (opts?.status) {
    where.status = opts.status;
  } else {
    where.status = { not: "archived" };
  }

  // Filter by parentPageId — if explicitly null, show root pages
  if (opts?.parentPageId !== undefined) {
    where.parentPageId = opts.parentPageId;
  }
  if (opts?.projectId) where.projectId = opts.projectId;
  if (opts?.spaceId) where.spaceId = opts.spaceId;
  if (opts?.cursor) where.id = { gt: opts.cursor };

  const pages = await prisma.page.findMany({
    where,
    include: PAGE_INCLUDE,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    take: limit + 1,
  });

  const hasMore = pages.length > limit;
  const items = hasMore ? pages.slice(0, limit) : pages;
  const nextCursor = hasMore ? items[items.length - 1]!.id : null;

  if (!opts?.includeChildren) {
    return { data: { items: items.map((p) => pageToDTO(p)), nextCursor } };
  }

  // Build a children-of map across the whole workspace in a single query, then
  // walk the tree from each returned root page. Cheap for typical workspaces;
  // bounded by total non-deleted pages.
  const treeWhere: Prisma.PageWhereInput = { workspaceId, deletedAt: null };
  if (opts?.status) treeWhere.status = opts.status;
  else treeWhere.status = { not: "archived" };
  const allPages = await prisma.page.findMany({
    where: treeWhere,
    include: PAGE_INCLUDE,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
  });
  const childrenByParent = new Map<string, PageRow[]>();
  for (const p of allPages) {
    if (!p.parentPageId) continue;
    const arr = childrenByParent.get(p.parentPageId) ?? [];
    arr.push(p);
    childrenByParent.set(p.parentPageId, arr);
  }

  const SAFE_DEPTH = 20; // guard against any cycles
  function withChildren(row: PageRow, depth: number): PageDTO {
    const dto = pageToDTO(row);
    if (depth >= SAFE_DEPTH) return dto;
    const kids = childrenByParent.get(row.id);
    if (kids && kids.length > 0) {
      dto.childPages = kids.map((k) => withChildren(k, depth + 1));
    }
    return dto;
  }

  return { data: { items: items.map((p) => withChildren(p, 0)), nextCursor } };
}

// ─── Update ─────────────────────────────────────────────────

export async function updatePage(
  prisma: PrismaClient,
  pageId: string,
  patch: Partial<{
    title: string;
    icon: string | null;
    coverImageUrl: string | null;
    status: string;
    properties: Record<string, unknown>;
    ownerId: string;
    sortOrder: number;
    assignedToCompanyId: string | null;
  }>,
  /** The debounce handle of page.updated and the person who made the write (spec 080, T116). */
  write: { redis?: Redis; actorId?: string | null } = {},
): Promise<ServiceResult<PageDTO>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  // Validate Company assignment (feature: companies). assertCanAssignTo
  // rejects assignment to a Company without an active grant.
  if ("assignedToCompanyId" in patch && patch.assignedToCompanyId !== undefined) {
    const { assertCanAssignTo, AssignmentNotAuthorizedError } = await import(
      "../asset-assignment.service.js"
    );
    try {
      await assertCanAssignTo(prisma, page.workspaceId, patch.assignedToCompanyId);
    } catch (err) {
      if (err instanceof AssignmentNotAuthorizedError) {
        return { error: "FORBIDDEN", message: err.message };
      }
      throw err;
    }
  }

  const updated = await prisma.page.update({
    where: { id: pageId },
    data: {
      ...(patch.title !== undefined && { title: patch.title }),
      ...(patch.icon !== undefined && { icon: patch.icon }),
      ...(patch.coverImageUrl !== undefined && { coverImageUrl: patch.coverImageUrl }),
      ...(patch.status !== undefined && { status: patch.status }),
      ...(patch.properties !== undefined && { properties: patch.properties as Prisma.InputJsonValue }),
      ...(patch.ownerId !== undefined && { ownerId: patch.ownerId }),
      ...(patch.sortOrder !== undefined && { sortOrder: patch.sortOrder }),
      ...("assignedToCompanyId" in patch && patch.assignedToCompanyId !== undefined && {
        assignedToCompanyId: patch.assignedToCompanyId,
      }),
    },
    include: PAGE_INCLUDE,
  });

  // page.updated, debounced to once per 5 minutes per page (spec 080, T116). The write is committed.
  await publishPageUpdated(prisma, write.redis, { pageId, workspaceId: page.workspaceId }, write.actorId ?? null);

  // Fire-and-forget debounced snapshot.
  fireAndForget(recordSnapshot(prisma, {
    entityType: "PAGE",
    entityId: pageId,
    source: "USER",
    authorId: write.actorId ?? null,
  }), "page:snapshot");

  return { data: pageToDTO(updated) };
}

// ─── Move ───────────────────────────────────────────────────

export async function movePage(
  prisma: PrismaClient,
  pageId: string,
  input: MovePageInput,
  actorUserId?: string,
): Promise<ServiceResult<PageDTO>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  // Destination gate (spec 078): when the acting user is known, a non-null
  // destination must be a live page of the SAME workspace that the user can
  // see. Otherwise the moved page would be planted inside another workspace's
  // tree (or a foreign id would be dereferenced). Answered like a missing
  // page. Internal callers (assistant tools, workers) omit actorUserId —
  // they have already scoped the caller.
  if (actorUserId && input.parentPageId) {
    const dest = await prisma.page.findFirst({
      where: { id: input.parentPageId, deletedAt: null },
      select: { workspaceId: true },
    });
    if (!dest || dest.workspaceId !== page.workspaceId) {
      return { error: "NOT_FOUND", message: "Page not found" };
    }
    const canReach = await checkPageAccess(prisma, input.parentPageId, actorUserId, "view");
    if (!canReach) return { error: "NOT_FOUND", message: "Page not found" };
  }

  // Prevent circular parent references
  if (input.parentPageId) {
    if (input.parentPageId === pageId) return { error: "VALIDATION", message: "Cannot parent a page to itself" };
    // Walk up from the target parent to ensure no cycle
    let current = input.parentPageId;
    while (current) {
      const ancestor = await prisma.page.findUnique({ where: { id: current }, select: { parentPageId: true } });
      if (!ancestor) break;
      if (ancestor.parentPageId === pageId) return { error: "VALIDATION", message: "Circular parent reference detected" };
      current = ancestor.parentPageId ?? "";
      if (!current) break;
    }
  }

  let sortOrder = input.sortOrder ?? page.sortOrder;
  if (input.sortOrder === undefined) {
    const last = await prisma.page.findFirst({
      where: { workspaceId: page.workspaceId, parentPageId: input.parentPageId, deletedAt: null },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    sortOrder = (last?.sortOrder ?? 0) + 1;
  }

  const updated = await prisma.page.update({
    where: { id: pageId },
    data: {
      parentPageId: input.parentPageId,
      projectId: input.projectId !== undefined ? input.projectId : page.projectId,
      spaceId: input.spaceId !== undefined ? input.spaceId : page.spaceId,
      sortOrder,
    },
    include: PAGE_INCLUDE,
  });

  // A new parent can change who inherits access to the page.
  notifyPageAccessChanged(pageId);

  // Fire-and-forget debounced snapshot.
  fireAndForget(recordSnapshot(prisma, {
    entityType: "PAGE",
    entityId: pageId,
    source: "USER",
    authorId: actorUserId ?? null,
  }), "page:snapshot");

  return { data: pageToDTO(updated) };
}

// ─── Duplicate ──────────────────────────────────────────────

export async function duplicatePage(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
): Promise<DetailedResult<PageDTO>> {
  const page = await prisma.page.findFirst({
    where: { id: pageId, deletedAt: null },
    include: { blocks: { orderBy: BLOCK_LOAD_ORDER } },
  });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  const gate = await assertCanCreate(prisma, { workspaceId: page.workspaceId }, "page", {
    actorUserId: userId,
  });
  if (!gate.ok) return gate.error;

  // Deep copy page + blocks in a transaction
  const result = await prisma.$transaction(async (tx) => {
    const newPage = await tx.page.create({
      data: {
        workspaceId: page.workspaceId,
        parentPageId: page.parentPageId,
        projectId: page.projectId,
        spaceId: page.spaceId,
        title: `${page.title} (copy)`,
        icon: page.icon,
        coverImageUrl: page.coverImageUrl,
        ownerId: userId,
        status: "draft",
        properties: page.properties as Prisma.InputJsonValue,
        sortOrder: page.sortOrder + 0.5,
      },
      include: PAGE_INCLUDE,
    });

    // The copies are made as they are stored (a copy is never refused for
    // content the package does not recognise), except that a paragraph row
    // holding a whole document becomes its typed rows, as the conversion makes
    // them (T107). Parent links are set in a second pass, once every copy has
    // its new id.
    const { rows, firstOf, split } = copiedRows(page.blocks);
    const copies = await createBlocksRaw(
      tx,
      newPage.id,
      rows.map((row, i) => ({
        type: row.type,
        content: row.content,
        props: row.props,
        // The rows a split adds go right after their first: the copy's positions are its load order then.
        position: split ? i : row.position,
        direction: row.direction,
      })),
      userId,
      { onUnrecognised: "keep" },
    );

    // Build old-id -> new-id map for parent block references (a split row: its first part)
    const blockIdMap = new Map<string, string>();
    page.blocks.forEach((block, i) => blockIdMap.set(block.id, copies[firstOf[i]!]!.id));

    // Second pass: fix parent block references (same version bump as the copy)
    for (const block of page.blocks) {
      if (block.parentBlockId && blockIdMap.has(block.parentBlockId)) {
        await updateBlockRaw(
          tx,
          blockIdMap.get(block.id)!,
          { parentBlockId: blockIdMap.get(block.parentBlockId)! },
          { bump: false },
        );
      }
    }

    return newPage;
  });

  return { data: pageToDTO(result) };
}

// ─── Delete (soft) ──────────────────────────────────────────

export async function deletePage(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  const now = new Date();

  const deletedIds = await prisma.$transaction(async (tx) => {
    // Collect all descendant page IDs
    const descendantIds = await collectDescendantPageIds(tx, pageId);
    const allIds = [pageId, ...descendantIds];

    await tx.page.updateMany({
      where: { id: { in: allIds } },
      data: { deletedAt: now, deletedById: userId },
    });
    return allIds;
  });

  // The write is committed: tell the live rooms of every page that went (after, not awaited, cannot fail this).
  notifyPagesAccessChanged(deletedIds);

  // M9 (spec 080): runs waiting on a page that went end now with the reason, as a deleted task's do (task-events).
  // The delete is committed, so a failure here is reported and the delete still answers success.
  try {
    await cancelWaitingRuns(prisma, { itemKind: "page", itemId: { in: deletedIds } }, ITEM_DELETED);
  } catch (err) {
    reportError(err, { tags: { area: "workflow-wait", reason: "page-deleted-cancel" }, extra: { pageId } });
  }

  return { data: { deleted: true } };
}

// ─── Restore ────────────────────────────────────────────────

export async function restorePage(
  prisma: PrismaClient,
  pageId: string,
): Promise<ServiceResult<PageDTO>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: { not: null } } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found or not deleted" };

  // Restore this page and its children that were deleted at the same time
  const matchWindow = {
    gte: new Date(page.deletedAt!.getTime() - 1000),
    lte: new Date(page.deletedAt!.getTime() + 1000),
  };

  const restoredIds = await prisma.$transaction(async (tx) => {
    const descendantIds = await collectDescendantPageIds(tx, pageId, true);
    const allIds = [pageId, ...descendantIds];

    await tx.page.updateMany({
      where: { id: { in: allIds }, deletedAt: matchWindow },
      data: { deletedAt: null, deletedById: null },
    });
    return allIds;
  });
  notifyPagesAccessChanged(restoredIds);

  const restored = await prisma.page.findUnique({
    where: { id: pageId },
    include: PAGE_INCLUDE,
  });
  if (!restored) return { error: "NOT_FOUND", message: "Page not found" };

  return { data: pageToDTO(restored) };
}

// ─── Helpers ────────────────────────────────────────────────

async function collectDescendantPageIds(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  prisma: any,
  parentId: string,
  includeDeleted = false,
): Promise<string[]> {
  const where: Prisma.PageWhereInput = { parentPageId: parentId };
  if (!includeDeleted) where.deletedAt = null;

  const children = await prisma.page.findMany({ where, select: { id: true } });
  const ids = children.map((c: { id: string }) => c.id);
  for (const child of children) {
    const grandchildren = await collectDescendantPageIds(prisma, child.id, includeDeleted);
    ids.push(...grandchildren);
  }
  return ids;
}
