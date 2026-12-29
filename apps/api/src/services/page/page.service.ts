import type { PrismaClient, Prisma } from "@prisma/client";
import { z } from "zod";
import { BLOCK_LOAD_ORDER } from "./block-order.js";
import type { DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { assertCanCreate } from "../../edition/entitlements.js";
import type { PageDTO, CreatePageInput, UpdatePageInput, MovePageInput } from "@axon/shared-types";
import { recordSnapshot } from "../entity-snapshot/entity-snapshot.service.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { GUEST_REFUSED, mayChangeWorkspace } from "../../lib/workspace-guard.js";
import { getPageAccess, getProjectAccess, pageWhere, projectWhere, type PageAccess } from "../project-access/index.js";
import { checkPageAccess, editablePageWhere } from "./page-permission.service.js";
import { belowPage, hideClosedPlaces, isOpenProject, mayChangePagesOf, openPlace, spacePlaceRefusal } from "./page-place.js";
import { notifyPagesAccessChanged } from "./live/access-notify.js";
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

async function pageFor(prisma: PrismaClient, userId: string, page: PageDTO): Promise<PageDTO> {
  if (page.projectId === null && page.parentPageId === null) return page;
  const [shown] = await hideClosedPlaces(prisma, await getPageAccess(prisma, userId, page.workspaceId), [page]);
  return shown!;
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
  if (member.role === "GUEST") return GUEST_REFUSED;

  const gate = await assertCanCreate(prisma, { workspaceId: input.workspaceId }, "page", {
    actorUserId: input.ownerId,
  });
  if (!gate.ok) return gate.error;

  const place = await openPlace(prisma, { ...input, userId: input.ownerId });
  if ("error" in place) return place;
  if (input.spaceId != null) {
    const refusal = await spacePlaceRefusal(prisma, { workspaceId: input.workspaceId, userId: input.ownerId, spaceId: input.spaceId });
    if (refusal) return refusal;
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
      projectId: place.projectId,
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
 * One page with its blocks, for somebody who may read it (asked by the caller).
 * `canEdit` is the answer of `checkPageAccess(edit)` for that person (spec 079 T029).
 *
 * A read writes nothing: a page with a live document is read as its rows are
 * (fix round 2 of phase 7, I-B). A tab handing its live changes over to REST
 * reads again when its save meets a newer version.
 */
export async function getPage(
  prisma: PrismaClient,
  pageId: string,
  viewerId: string,
): Promise<ServiceResult<PageDTO>> {
  const page = await prisma.page.findFirst({
    where: { id: pageId, deletedAt: null },
    include: PAGE_WITH_BLOCKS_INCLUDE,
  });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  const dto = await pageFor(prisma, viewerId, pageToDTO(page, page.blocks));
  return { data: { ...dto, canEdit: await checkPageAccess(prisma, pageId, viewerId, "edit") } };
}

// ─── List ───────────────────────────────────────────────────

/**
 * Where a part of the list ended. It carries the place itself and not only the id of the last page: that page may be
 * moved, archived or closed to the person before the next part is asked, and its id must tell nothing.
 */
type ListPlace = Pick<PageRow, "sortOrder" | "createdAt" | "id">;
const listPlaceSchema = z.tuple([z.number(), z.string().datetime(), z.string()]);

function toCursor(last: ListPlace): string {
  return Buffer.from(JSON.stringify([last.sortOrder, last.createdAt.toISOString(), last.id])).toString("base64url");
}

/** The pages after a cursor, in the order of `listPages`; null for a cursor that is none. */
function afterCursor(cursor: string): Prisma.PageWhereInput | null {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const place = listPlaceSchema.safeParse(raw);
  if (!place.success) return null;
  const [sortOrder, created, id] = place.data;
  const createdAt = new Date(created);
  return {
    OR: [
      { sortOrder: { gt: sortOrder } },
      { sortOrder, createdAt: { lt: createdAt } },
      { sortOrder, createdAt, id: { gt: id } },
    ],
  };
}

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
    /** Only the pages the person may edit. */
    mayEdit?: boolean;
  },
): Promise<ServiceResult<{ items: PageDTO[]; nextCursor: string | null }>> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };

  const access = await getPageAccess(prisma, userId, workspaceId);
  if (opts?.projectId && !isOpenProject(access, opts.projectId)) return { data: { items: [], nextCursor: null } };

  const after = opts?.cursor ? afterCursor(opts.cursor) : {};
  if (after === null) return { error: "VALIDATION", message: "This cursor is not valid. Start again without one." };

  const limit = Math.min(opts?.limit ?? 50, 200);
  const live: Prisma.PageWhereInput = { deletedAt: null, status: opts?.status ? opts.status : { not: "archived" } };
  const where: Prisma.PageWhereInput = {};
  if (opts?.projectId) where.projectId = opts.projectId;
  if (opts?.spaceId) where.spaceId = opts.spaceId;

  const pages = await prisma.page.findMany({
    where: pageWhere(access, live, where, after, opts?.mayEdit ? await editablePageWhere(prisma, access, member) : {}, opts?.parentPageId === undefined ? {} : belowPage(access, opts.parentPageId)),
    include: PAGE_INCLUDE,
    // The id settles equal places, so that the next part goes on exactly after the last page of this one.
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }, { id: "asc" }],
    take: limit + 1,
  });

  const hasMore = pages.length > limit;
  const items = hasMore ? pages.slice(0, limit) : pages;
  const nextCursor = hasMore ? toCursor(items[items.length - 1]!) : null;

  const roots = await hideClosedPlaces(prisma, access, items.map((p) => pageToDTO(p)));
  if (!opts?.includeChildren) return { data: { items: roots, nextCursor } };

  // Build a children-of map across the whole workspace in a single query, then
  // walk the tree from each returned root page. Cheap for typical workspaces;
  // bounded by total non-deleted pages.
  const allPages = await prisma.page.findMany({
    where: pageWhere(access, live),
    include: PAGE_INCLUDE,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
  });
  const childrenByParent = new Map<string, PageDTO[]>();
  for (const p of await hideClosedPlaces(prisma, access, allPages.map((row) => pageToDTO(row)))) {
    if (!p.parentPageId) continue;
    const arr = childrenByParent.get(p.parentPageId) ?? [];
    arr.push(p);
    childrenByParent.set(p.parentPageId, arr);
  }

  const SAFE_DEPTH = 20; // guard against any cycles
  function withChildren(page: PageDTO, depth: number): PageDTO {
    const kids = childrenByParent.get(page.id);
    if (depth >= SAFE_DEPTH || !kids) return page;
    return { ...page, childPages: kids.map((k) => withChildren(k, depth + 1)) };
  }

  return { data: { items: roots.map((p) => withChildren(p, 0)), nextCursor } };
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
  write: { redis?: Redis; actorId: string },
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
  await publishPageUpdated(prisma, write.redis, { pageId, workspaceId: page.workspaceId }, write.actorId);

  // Fire-and-forget debounced snapshot.
  fireAndForget(recordSnapshot(prisma, {
    entityType: "PAGE",
    entityId: pageId,
    source: "USER",
    authorId: write.actorId,
  }), "page:snapshot");

  return { data: await pageFor(prisma, write.actorId, pageToDTO(updated)) };
}

// ─── Move ───────────────────────────────────────────────────

export async function movePage(
  prisma: PrismaClient,
  pageId: string,
  input: MovePageInput,
  actorUserId: string,
): Promise<ServiceResult<PageDTO>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  // The destination must be a page of the same workspace that the person can read, or a project that is open to them.
  // Without either the page stays in its project.
  const stays = !input.parentPageId && input.projectId === undefined;
  const place = stays
    ? { projectId: page.projectId }
    : await openPlace(prisma, { ...input, workspaceId: page.workspaceId, userId: actorUserId });
  if ("error" in place) return place;
  // Taking a page out of its project opens it to other people: a share of the page is not enough for that.
  if (place.projectId !== page.projectId && !(await mayChangePagesOf(prisma, page.projectId, actorUserId))) {
    return { error: "FORBIDDEN", message: "Insufficient permissions" };
  }
  if (input.parentPageId === undefined && page.parentPageId !== null && place.projectId !== page.projectId) {
    return { error: "VALIDATION", message: "A sub-page is always in the project of the page above it. Change the project there, or move this page." };
  }
  if (input.spaceId != null && input.spaceId !== page.spaceId) {
    const refusal = await spacePlaceRefusal(prisma, { workspaceId: page.workspaceId, userId: actorUserId, spaceId: input.spaceId });
    if (refusal) return refusal;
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
  if (input.sortOrder === undefined && input.parentPageId !== undefined) {
    const last = await prisma.page.findFirst({
      where: { workspaceId: page.workspaceId, parentPageId: input.parentPageId, deletedAt: null },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    sortOrder = (last?.sortOrder ?? 0) + 1;
  }

  const otherProject = place.projectId === page.projectId ? null : await getProjectAccess(prisma, actorUserId, page.workspaceId);
  const { updated, movedIds } = await prisma.$transaction(async (tx) => {
    const updated = await tx.page.update({
      where: { id: pageId },
      data: {
        parentPageId: input.parentPageId,
        projectId: place.projectId,
        spaceId: input.spaceId !== undefined ? input.spaceId : page.spaceId,
        sortOrder,
      },
      include: PAGE_INCLUDE,
    });
    if (otherProject === null) return { updated, movedIds: [pageId] };
    // Everything below goes along, deleted pages too. A page of a project closed to this person stays in that project.
    const { ids: below } = await pagesBelow(tx, pageId, { deleted: true });
    await tx.page.updateMany({
      where: { id: { in: below }, OR: [{ projectId: null }, { projectId: page.projectId }, { project: projectWhere(otherProject) }] },
      data: { projectId: place.projectId },
    });
    return { updated, movedIds: [pageId, ...below] };
  });

  // Another project means other readers.
  notifyPagesAccessChanged(movedIds);

  // Fire-and-forget debounced snapshot.
  fireAndForget(recordSnapshot(prisma, {
    entityType: "PAGE",
    entityId: pageId,
    source: "USER",
    authorId: actorUserId,
  }), "page:snapshot");

  return { data: await pageFor(prisma, actorUserId, pageToDTO(updated)) };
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
  // The copy stands beside the original. Outside a closed project it would open the content to everybody.
  if (!(await mayChangePagesOf(prisma, page.projectId, userId))) return { error: "FORBIDDEN", message: "Insufficient permissions" };
  if (!(await mayChangeWorkspace(prisma, page.workspaceId, userId))) return GUEST_REFUSED;
  // Somebody who may not add pages to the space gets the copy outside of it.
  const inSpace = page.spaceId !== null && (await spacePlaceRefusal(prisma, { workspaceId: page.workspaceId, userId, spaceId: page.spaceId })) === null;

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
        spaceId: inSpace ? page.spaceId : null,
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

  return { data: await pageFor(prisma, userId, pageToDTO(result)) };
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
  const access = await getPageAccess(prisma, userId, page.workspaceId);

  const deletedIds = await prisma.$transaction(async (tx) => {
    const { ids, left } = await pagesBelow(tx, pageId, { openTo: access });
    const allIds = [pageId, ...ids];

    await tx.page.updateMany({
      where: { id: { in: allIds } },
      data: { deletedAt: now, deletedById: userId },
    });
    if (left.length > 0) await tx.page.updateMany({ where: { id: { in: left } }, data: { parentPageId: null } });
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
  userId: string,
): Promise<ServiceResult<PageDTO>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: { not: null } } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found or not deleted" };

  // Restore this page and its children that were deleted at the same time
  const matchWindow = {
    gte: new Date(page.deletedAt!.getTime() - 1000),
    lte: new Date(page.deletedAt!.getTime() + 1000),
  };

  const access = await getPageAccess(prisma, userId, page.workspaceId);
  const restoredIds = await prisma.$transaction(async (tx) => {
    // A page of a project closed to this person stays in the bin, below its parent, for somebody who can open it.
    const { ids } = await pagesBelow(tx, pageId, { deleted: true, openTo: access });
    const allIds = [pageId, ...ids];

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

  return { data: await pageFor(prisma, userId, pageToDTO(restored)) };
}

// ─── Helpers ────────────────────────────────────────────────

/**
 * Every page below a page. With `openTo`, pages of a project closed to that person stay behind with everything below
 * them: `left` has the uppermost of them.
 */
async function pagesBelow(
  db: Prisma.TransactionClient,
  parentId: string,
  options: { deleted?: true; openTo?: PageAccess },
): Promise<{ ids: string[]; left: string[] }> {
  const { deleted, openTo } = options;
  const children = await db.page.findMany({
    where: { parentPageId: parentId, ...(deleted ? {} : { deletedAt: null }) },
    select: { id: true, projectId: true },
  });
  const ids: string[] = [];
  const left: string[] = [];
  for (const { id, projectId } of children) {
    if (openTo && projectId !== null && !isOpenProject(openTo, projectId)) {
      left.push(id);
      continue;
    }
    const below = await pagesBelow(db, id, options);
    ids.push(id, ...below.ids);
    left.push(...below.left);
  }
  return { ids, left };
}
