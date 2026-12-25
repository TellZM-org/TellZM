import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import { PAGE_WRITE_PENDING } from "@axon/shared-types";
import { deleteBlock, insertBlock, updateBlock } from "./page-block.service.js";
import { newServerBlockId } from "./live/projection.js";
import { currentLiveDeps, whenBlockSettled } from "./live/registry.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { getPageAccess, pageWhere } from "../project-access/index.js";
import { checkPageAccess } from "./page-permission.service.js";

/** A warning of the synced-block writers: what failed, never the content. */
function warn(obj: Record<string, unknown>, msg: string): void {
  const log = currentLiveDeps()?.log;
  if (log) log.warn(obj, msg);
  // eslint-disable-next-line no-console
  else console.warn(`[page-sync] ${msg}`, obj);
}

// ─── Create Synced Block ───────────────────────────────────────
// Marks a block as canonical (the source of truth for synced copies)

export async function createSyncedBlock(
  prisma: PrismaClient,
  blockId: string,
  pageId?: string,
): Promise<ServiceResult<{ blockId: string }>> {
  // When the route's page id is known, the block must live on THAT page
  // (spec 078): a block id from another page or workspace is refused like a
  // missing block.
  const block = await prisma.pageBlock.findFirst({
    where: { id: blockId, ...(pageId ? { pageId } : {}) },
  });
  if (!block) return { error: "NOT_FOUND", message: "Block not found" };
  // No-op on the block itself — canonical status is implied by having SyncedBlockRef rows
  return { data: { blockId } };
}

// ─── Insert Sync Reference ────────────────────────────────────
// Creates a mirrored block on a host page that tracks a canonical block

export async function insertSyncRef(
  prisma: PrismaClient,
  input: { hostPageId: string; canonicalBlockId: string; userId: string },
): Promise<ServiceResult<{ hostBlockId: string; syncRefId: string }>> {
  const canonical = await prisma.pageBlock.findUnique({
    where: { id: input.canonicalBlockId },
    select: { id: true, type: true, content: true, props: true, pageId: true, page: { select: { workspaceId: true } } },
  });
  if (!canonical) return { error: "NOT_FOUND", message: "Canonical block not found" };

  const hostPage = await prisma.page.findFirst({ where: { id: input.hostPageId, deletedAt: null } });
  if (!hostPage) return { error: "NOT_FOUND", message: "Host page not found" };

  // A sync ref copies the canonical block's content onto the host page and
  // keeps live-tracking it (spec 078): a canonical block from another
  // workspace must be refused, same answer as a missing one. So must a block of
  // a page the person cannot read (spec 086 R15).
  if (canonical.page.workspaceId !== hostPage.workspaceId || !(await checkPageAccess(prisma, canonical.pageId, input.userId, "view"))) {
    return { error: "NOT_FOUND", message: "Canonical block not found" };
  }

  // The host block goes through the host page's live document when there is one (C2), after the page's last
  // block; it is a copy of a stored row, kept as it is when the package does not recognise its content. The
  // reference names the block once its row exists; a reference that cannot be made takes the block back.
  // A block on the page but not stored yet answers PAGE_WRITE_PENDING; its reference is made once the block is
  // stored (T104), so its id is made first.
  const hostBlockId = newServerBlockId();
  const inserted = await insertBlock(prisma, {
    id: hostBlockId,
    pageId: input.hostPageId,
    type: canonical.type,
    content: canonical.content,
    props: {
      ...(canonical.props as Record<string, unknown>),
      _syncedFrom: input.canonicalBlockId,
    },
    createdById: input.userId,
    onUnrecognised: "keep",
  });
  if ("error" in inserted) {
    if (inserted.error === PAGE_WRITE_PENDING) referenceOnceStored(prisma, input.canonicalBlockId, input.hostPageId, hostBlockId);
    return inserted;
  }

  let syncRefId: string;
  try {
    const syncRef = await prisma.syncedBlockRef.create({
      data: {
        canonicalBlockId: input.canonicalBlockId,
        hostPageId: input.hostPageId,
        hostBlockId,
      },
    });
    syncRefId = syncRef.id;
  } catch (error) {
    await deleteBlock(prisma, hostBlockId, input.userId);
    throw error;
  }

  return { data: { hostBlockId, syncRefId } };
}

/**
 * The reference of a host block that was put on its page's live document but not stored yet (T104): made when
 * the block is stored; when the block went without being stored nothing is made, and either way it is logged.
 */
function referenceOnceStored(prisma: PrismaClient, canonicalBlockId: string, hostPageId: string, hostBlockId: string): void {
  const deps = currentLiveDeps();
  if (!deps) return;
  fireAndForget(
    (async () => {
      const fate = await whenBlockSettled(deps, hostPageId, hostBlockId);
      if (fate !== "stored") {
        warn({ canonicalBlockId, hostPageId, hostBlockId, fate }, "a synced block's host block was not stored: no reference made");
        return;
      }
      const existing = await prisma.syncedBlockRef.count({ where: { hostBlockId } });
      if (existing === 0) await prisma.syncedBlockRef.create({ data: { canonicalBlockId, hostPageId, hostBlockId } });
    })(),
    "synced block reference after a pending write",
  );
}

// ─── Update Canonical ──────────────────────────────────────────
// Updates the canonical block content/props, returns host page IDs for broadcast.
// Every host follows, also one on a page closed to the person: its author put the
// copy there to follow this block. `readableHostPageIds` is what the person is told.

export async function updateCanonical(
  prisma: PrismaClient,
  canonicalBlockId: string,
  content: unknown,
  props: Record<string, unknown> | undefined,
  actorId: string,
): Promise<ServiceResult<{ hostPageIds: string[]; readableHostPageIds: string[] }>> {
  const block = await prisma.pageBlock.findUnique({ where: { id: canonicalBlockId } });
  if (!block) return { error: "NOT_FOUND", message: "Canonical block not found" };

  // Get all synced references
  const refs = await prisma.syncedBlockRef.findMany({
    where: { canonicalBlockId },
    select: { hostBlockId: true, hostPageId: true },
  });

  // Each page is written through its own live document when it has one (C2), the canonical block first. The
  // content the caller sent is built with "reject": content the block cannot hold answers 400
  // INVALID_BLOCK_CONTENT and nothing is written. What goes to the hosts is the content as now stored on the
  // canonical block. A host block that is gone is skipped; a host whose write is on its page but not stored
  // yet makes the answer PAGE_WRITE_PENDING once every page has been written.
  const canonical = await updateBlock(prisma, canonicalBlockId, {
    ...(content !== undefined ? { content } : {}),
    ...(props ? { props } : {}),
    updatedById: actorId,
  });
  if ("error" in canonical) return canonical;
  const storedContent = content !== undefined ? canonical.data.content : undefined;

  let pending: { error: string; message: string } | null = null;
  for (const ref of refs) {
    const host = await updateBlock(prisma, ref.hostBlockId, {
      ...(storedContent !== undefined ? { content: storedContent } : {}),
      ...(props ? { props: { ...props, _syncedFrom: canonicalBlockId } } : {}),
      updatedById: actorId,
    });
    if (!("error" in host)) continue;
    if (host.error === PAGE_WRITE_PENDING) pending = host;
    // A host block that is gone is skipped; any other failure is told, not hidden (T104).
    else if (host.error !== "NOT_FOUND") {
      warn({ canonicalBlockId, hostPageId: ref.hostPageId, hostBlockId: ref.hostBlockId, error: host.error }, "a synced block's host page was not written");
    }
  }
  if (pending) return pending;

  const hostPageIds: string[] = [...new Set(refs.map((r: { hostBlockId: string; hostPageId: string }) => r.hostPageId))];
  if (hostPageIds.length === 0) return { data: { hostPageIds, readableHostPageIds: [] } };
  const { workspaceId } = await prisma.page.findUniqueOrThrow({ where: { id: block.pageId }, select: { workspaceId: true } });
  const readable = await prisma.page.findMany({
    where: pageWhere(await getPageAccess(prisma, actorId, workspaceId), { id: { in: hostPageIds } }),
    select: { id: true },
  });
  return { data: { hostPageIds, readableHostPageIds: readable.map((page) => page.id) } };
}

// ─── List Hosts ────────────────────────────────────────────────
// Returns the host pages that reference a canonical block and that the person can read

export async function listHosts(
  prisma: PrismaClient,
  canonicalBlockId: string,
  viewerId: string,
): Promise<ServiceResult<Array<{ hostPageId: string; hostPageTitle: string; hostBlockId: string }>>> {
  const block = await prisma.pageBlock.findUnique({ where: { id: canonicalBlockId }, select: { page: { select: { workspaceId: true } } } });
  if (!block) return { error: "NOT_FOUND", message: "Block not found" };

  const access = await getPageAccess(prisma, viewerId, block.page.workspaceId);
  const refs = await prisma.syncedBlockRef.findMany({
    where: { canonicalBlockId, hostPage: pageWhere(access) },
    include: { hostPage: { select: { id: true, title: true } } },
  });

  return {
    data: refs.map(r => ({
      hostPageId: r.hostPage.id,
      hostPageTitle: r.hostPage.title,
      hostBlockId: r.hostBlockId,
    })),
  };
}

// ─── Guard resolver (spec 078) ─────────────────────────────────
// Workspace resolver for the /synced-blocks/:canonicalBlockId routes, shaped
// like the lib/workspace-guard.ts resolvers (which cannot host it without
// being edited). The canonical block's PAGE may be soft-deleted — those
// callers are answered by the route's own checkPageAccess, as before — so only
// a missing block/page returns null here, and `canonicalBlockInUrlOpens` below
// only tells whether the page is closed to the caller.
export async function resolveCanonicalBlock(
  prisma: PrismaClient,
  id: string,
): Promise<{ workspaceId: string } | null> {
  const block = await prisma.pageBlock.findUnique({
    where: { id },
    select: { page: { select: { workspaceId: true } } },
  });
  return block ? { workspaceId: block.page.workspaceId } : null;
}

/** `opens` of the guard for the same routes: a block of a page this person cannot read answers like a missing one. */
export async function canonicalBlockInUrlOpens(prisma: PrismaClient, params: Record<string, string | undefined>, userId: string): Promise<boolean> {
  const id = params["canonicalBlockId"];
  if (id === undefined) return true;
  const block = await prisma.pageBlock.findUnique({ where: { id }, select: { pageId: true } });
  return block !== null && checkPageAccess(prisma, block.pageId, userId, "view", { allowDeleted: true });
}
