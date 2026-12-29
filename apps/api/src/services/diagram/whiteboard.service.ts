/**
 * Feature 057 — whiteboard lifecycle service.
 *
 * CRUD on the Whiteboard entity itself: create-in-page, create-in-library,
 * read, list, update title, soft delete, restore, promote-to-library,
 * move-to-page.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type {
  Scene,
  Whiteboard,
  WhiteboardKind,
  WhiteboardSummary,
  WhiteboardLibraryQuery,
  WhiteboardAccessLevel,
  PageBlockDTO,
} from "@axon/shared-types";
import { EMPTY_SCENE, checkSceneInvariants } from "./shape-validation.js";
import { generateThumbnailSvg } from "./thumbnail.service.js";
import { writeThumbnail } from "./thumbnail-storage.service.js";
import { thumbnailUrlFor } from "./thumbnail-url.service.js";
import { boardPageIsOpen, getWhiteboardAccess } from "../../lib/whiteboard-permissions.js";
import { isAdministrator, refuseWithoutRight } from "../administrators.js";
import { getPageAccess, openProject, pageWhere } from "../project-access/index.js";
import { checkPageAccess } from "../page/page-permission.service.js";
import { PAGE_WRITE_PENDING } from "@axon/shared-types";
import { deleteBlock, insertBlock } from "../page/page-block.service.js";
import { newServerBlockId } from "../page/live/projection.js";
import { currentLiveDeps, whenBlockSettled } from "../page/live/registry.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { GUEST_REFUSED, mayChangeWorkspace } from "../../lib/workspace-guard.js";

export type ServiceErr = { ok: false; error: { code: string; message: string } };
export type ServiceOk<T> = { ok: true; data: T };
export type ServiceResult<T> = ServiceOk<T> | ServiceErr;

export type CallerCtx = { userId: string; workspaceId: string };

type WhiteboardRow = Prisma.WhiteboardGetPayload<Record<string, never>>;

// ─── Helpers ─────────────────────────────────────────────────────

// The client-facing thumbnail address (signed — see thumbnail-url.service)
// is built by the ONE shared helper; `thumbnailUrlFor` is imported above.

function rowToWire(
  row: Prisma.WhiteboardGetPayload<Record<string, never>>,
  callerAccess: Exclude<WhiteboardAccessLevel, "NONE">,
): Whiteboard {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    kind: (row.kind as WhiteboardKind) ?? "whiteboard",
    title: row.title,
    scene: row.scene as unknown as Scene,
    sceneRevision: row.sceneRevision,
    thumbnailUrl: thumbnailUrlFor(row),
    homePageId: row.homePageId,
    homeBlockId: row.homeBlockId,
    ownerId: row.ownerId,
    callerAccess,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ─── Create in page ──────────────────────────────────────────────

export type CreateInPageInput = {
  pageId: string;
  title: string;
  kind?: WhiteboardKind;
  blockPosition?: number;
  parentBlockId?: string | null;
};

export async function createWhiteboardInPage(
  prisma: PrismaClient,
  ctx: CallerCtx,
  input: CreateInPageInput,
): Promise<ServiceResult<{ whiteboard: Whiteboard; block: { id: string; pageId: string; type: string; position: number; props: Record<string, unknown> } }>> {
  const title = input.title.trim();
  if (title.length < 1 || title.length > 200) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "title must be 1–200 chars" } };
  }

  const page = await prisma.page.findFirst({ where: { id: input.pageId, deletedAt: null }, select: { id: true, workspaceId: true } });
  if (!page || !(await checkPageAccess(prisma, input.pageId, ctx.userId, "view"))) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Page not found" } };
  }
  if (page.workspaceId !== ctx.workspaceId) return { ok: false, error: { code: "FORBIDDEN", message: "Page is in a different workspace" } };

  const canEdit = await checkPageAccess(prisma, input.pageId, ctx.userId, "edit");
  if (!canEdit) return { ok: false, error: { code: "FORBIDDEN", message: "No edit access to this page" } };

  const kind: WhiteboardKind = input.kind === "diagram" ? "diagram" : "whiteboard";
  // Diagrams are library-only — users embed them on pages, never anchor them.
  // (See DiagramEmbedBlock for the view-only embed flow.)
  if (kind === "diagram") {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Diagrams cannot be anchored on a page. Create the diagram in the workspace library, then insert a /diagram-embed block.",
      },
    };
  }

  // The block's id first, then the board, at home on the page; then the block, through the page's live
  // document when there is one (C2), so nobody's unsaved typing is reset away. The board names its block once
  // the block's row exists (the row is what `homeBlockId` refers to): here, or by the pass that stores it.
  // A block that is refused or fails takes the board with it; one that is on the page but not stored yet
  // (PAGE_WRITE_PENDING) keeps it. No block is stored with a parent (R-B10).
  const blockId = newServerBlockId();
  const thumbnail = generateThumbnailSvg(EMPTY_SCENE);
  const wb = await prisma.whiteboard.create({
    data: {
      workspaceId: ctx.workspaceId,
      kind,
      title,
      scene: EMPTY_SCENE as unknown as Prisma.InputJsonValue,
      homePageId: input.pageId,
      ownerId: ctx.userId,
    },
  });
  const placed = await placeBoardBlock(prisma, ctx, wb.id, blockId, input.pageId, input.blockPosition, () =>
    prisma.whiteboard.deleteMany({ where: { id: wb.id } }),
  );
  if (!placed.ok) return placed;

  // Thumbnail goes to disk AFTER the board and its block exist — the SVG isn't load-bearing,
  // and a failed FS write must not undo the whiteboard creation. A null
  // file just means /thumbnails/<id>.svg returns 404 until the next edit.
  void writeThumbnail(wb.id, thumbnail).catch(() => {});

  return {
    ok: true,
    data: {
      whiteboard: rowToWire(placed.data.board, "EDIT"),
      block: {
        id: placed.data.block.id,
        pageId: placed.data.block.pageId,
        type: placed.data.block.type,
        position: placed.data.block.position,
        props: placed.data.block.props,
      },
    },
  };
}

/**
 * A board's home block, put on its page through the block service (and so
 * through the page's live document when there is one), then named by the
 * board. `undo` runs when the block was refused or failed; a block on the
 * page but not stored yet answers PAGE_WRITE_PENDING and keeps the board (the
 * pass that stores the block links it).
 */
async function placeBoardBlock(
  prisma: PrismaClient,
  ctx: CallerCtx,
  boardId: string,
  blockId: string,
  pageId: string,
  position: number | undefined,
  undo: () => Promise<unknown>,
): Promise<ServiceResult<{ board: WhiteboardRow; block: PageBlockDTO }>> {
  let inserted: Awaited<ReturnType<typeof insertBlock>>;
  try {
    inserted = await insertBlock(prisma, {
      pageId,
      type: "whiteboard",
      content: {},
      props: { whiteboardId: boardId },
      position,
      createdById: ctx.userId,
      id: blockId,
    });
  } catch (error) {
    await undo();
    throw error;
  }
  if ("error" in inserted) {
    if (inserted.error !== PAGE_WRITE_PENDING) await undo();
    else boardOnceSettled(prisma, boardId, blockId, pageId);
    return { ok: false, error: { code: inserted.error, message: inserted.message } };
  }
  await prisma.whiteboard.updateMany({ where: { id: boardId, homePageId: pageId, homeBlockId: null }, data: { homeBlockId: blockId } });
  const board = await prisma.whiteboard.findUniqueOrThrow({ where: { id: boardId } });
  return { ok: true, data: { board, block: inserted.data } };
}

/**
 * A board whose block is on its page's live document but not stored yet (T104): linked once the block is
 * stored (the pass that stores it links it too). When the block was not stored, nothing is deleted or moved
 * (fix round 1 of batch B): a block moved into a column or a toggle, or copied and then removed, is not a top-level
 * row any more but the board is still in use; the case is logged, ids only, and the board stays where it is.
 */
function boardOnceSettled(prisma: PrismaClient, boardId: string, blockId: string, pageId: string): void {
  const deps = currentLiveDeps();
  if (!deps) return;
  fireAndForget(
    (async () => {
      const fate = await whenBlockSettled(deps, pageId, blockId);
      if (fate === "stored") {
        await prisma.whiteboard.updateMany({ where: { id: boardId, homePageId: pageId, homeBlockId: null }, data: { homeBlockId: blockId } });
        return;
      }
      deps.log?.warn({ pageId, boardId, blockId, fate }, "a board's block was not stored as a row of its page; the board is kept");
    })(),
    "whiteboard after a pending block write",
  );
}

// ─── Create in library ───────────────────────────────────────────


/**
 * 064 — validate a target folder for a board of `kind`.
 *
 * Two rules that look similar and are deliberately different:
 *
 *   - A folder in ANOTHER WORKSPACE, or one that does not exist, is reported as
 *     NOT_FOUND and the two are indistinguishable. Anything more specific turns
 *     this into a way to probe which ids are real.
 *   - A folder of the OTHER KIND is named as such. The caller already has that
 *     folder in their workspace, so there is nothing to disclose — and an agent
 *     told "not found" about an id it can see will retry or invent another
 *     rather than switch hierarchy.
 */
async function validateTargetFolder(
  prisma: PrismaClient,
  kind: WhiteboardKind,
  workspaceId: string,
  folderId: string,
): Promise<{ ok: true } | { ok: false; error: { code: string; message: string } }> {
  const wantDiagram = kind === "diagram";
  const own = wantDiagram
    ? await prisma.diagramFolder.findUnique({ where: { id: folderId }, select: { workspaceId: true, deletedAt: true } })
    : await prisma.whiteboardFolder.findUnique({ where: { id: folderId }, select: { workspaceId: true, deletedAt: true } });

  if (own && !own.deletedAt) {
    if (own.workspaceId !== workspaceId) {
      return { ok: false, error: { code: "NOT_FOUND", message: "Folder not found" } };
    }
    return { ok: true };
  }

  // Not in the matching tree — is it in the other one, in this workspace? If so
  // the caller has picked the wrong hierarchy, and saying so is help, not
  // disclosure.
  const other = wantDiagram
    ? await prisma.whiteboardFolder.findUnique({ where: { id: folderId }, select: { workspaceId: true, deletedAt: true } })
    : await prisma.diagramFolder.findUnique({ where: { id: folderId }, select: { workspaceId: true, deletedAt: true } });
  if (other && !other.deletedAt && other.workspaceId === workspaceId) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: wantDiagram
          ? "That folder belongs to the whiteboard library; a diagram needs a diagram folder"
          : "That folder belongs to the diagram library; a whiteboard needs a whiteboard folder",
      },
    };
  }

  return { ok: false, error: { code: "NOT_FOUND", message: "Folder not found" } };
}

export async function createWhiteboardInLibrary(
  prisma: PrismaClient,
  ctx: CallerCtx,
  title: string,
  kind: WhiteboardKind = "whiteboard",
  /**
   * 064 — file the new board straight into this folder.
   *
   * Set in the SAME insert, not created-at-root-then-moved. The product's web
   * library does the two-step, but a two-step can half-fail and leave a board
   * at the root while the call reports success. One write cannot.
   */
  folderId?: string | null,
): Promise<ServiceResult<{ whiteboard: Whiteboard }>> {
  const t = title.trim();
  if (t.length < 1 || t.length > 200) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "title must be 1–200 chars" } };
  }
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: ctx.workspaceId, userId: ctx.userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member || !member.isActive) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Not an active member of this workspace" } };
  }
  if (member.role === "GUEST") return { ok: false, error: { code: "FORBIDDEN", message: GUEST_REFUSED.message } };

  const resolvedKind: WhiteboardKind = kind === "diagram" ? "diagram" : "whiteboard";
  if (folderId) {
    const check = await validateTargetFolder(prisma, resolvedKind, ctx.workspaceId, folderId);
    if (!check.ok) return { ok: false, error: check.error };
  }

  const wb = await prisma.whiteboard.create({
    data: {
      workspaceId: ctx.workspaceId,
      kind: resolvedKind,
      title: t,
      scene: EMPTY_SCENE as unknown as Prisma.InputJsonValue,
      ownerId: ctx.userId,
      // Exactly one parent column may be set — the two hierarchies are separate
      // tables, and setting the wrong one produces a row unreachable from
      // either library.
      ...(folderId
        ? resolvedKind === "diagram"
          ? { parentDiagramFolderId: folderId }
          : { parentWhiteboardFolderId: folderId }
        : {}),
    },
  });
  // See createWhiteboardInPage: thumbnail to disk post-create, best-effort.
  await writeThumbnail(wb.id, generateThumbnailSvg(EMPTY_SCENE)).catch(() => {});

  return { ok: true, data: { whiteboard: rowToWire(wb, "EDIT") } };
}

// ─── Get ─────────────────────────────────────────────────────────

export async function getWhiteboard(
  prisma: PrismaClient,
  ctx: CallerCtx,
  whiteboardId: string,
): Promise<ServiceResult<Whiteboard>> {
  const access = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (access === "NONE") return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };

  const wb = await prisma.whiteboard.findUnique({ where: { id: whiteboardId } });
  if (!wb || wb.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  return { ok: true, data: rowToWire(wb, access) };
}

// ─── Update thumbnail ────────────────────────────────────────────

// 1MB cap — drawio SVGs can be larger than Excalidraw's because of richer
// shape libraries, even after stripping the embedded mxGraph XML.
const THUMBNAIL_MAX_BYTES = 1024 * 1024;

export async function updateWhiteboardThumbnail(
  prisma: PrismaClient,
  ctx: CallerCtx,
  whiteboardId: string,
  svg: string,
): Promise<ServiceResult<{ id: string }>> {
  const access = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (access === "NONE") return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  if (access !== "EDIT") return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };
  if (typeof svg !== "string" || svg.length === 0) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "svg is required" } };
  }
  if (Buffer.byteLength(svg, "utf8") > THUMBNAIL_MAX_BYTES) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: `Thumbnail exceeds ${Math.floor(THUMBNAIL_MAX_BYTES / 1024)}KB cap` } };
  }
  if (!/^<svg\b/i.test(svg.trim().replace(/^<\?xml[^?]*\?>\s*/i, ""))) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "Thumbnail must be SVG" } };
  }
  // Await the stored write first so a failed write surfaces as 500 before we
  // touch the row. Then bump updatedAt so any stale `?v=<oldTs>` URL
  // cached in a client gets invalidated.
  await writeThumbnail(whiteboardId, svg);
  const updated = await prisma.whiteboard.update({
    where: { id: whiteboardId },
    data: { updatedAt: new Date() },
    select: { id: true },
  });
  return { ok: true, data: updated };
}

// ─── Update title ────────────────────────────────────────────────

export async function updateWhiteboardTitle(
  prisma: PrismaClient,
  ctx: CallerCtx,
  whiteboardId: string,
  title: string,
): Promise<ServiceResult<Whiteboard>> {
  const access = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (access === "NONE") return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  if (access !== "EDIT") return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };

  const t = title.trim();
  if (t.length < 1 || t.length > 200) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "title must be 1–200 chars" } };
  }

  const wb = await prisma.whiteboard.update({ where: { id: whiteboardId }, data: { title: t } });
  return { ok: true, data: rowToWire(wb, access) };
}

/**
 * Move a library whiteboard into (or out of) a library folder. The kind of
 * folder must match the whiteboard's kind. `folderId === null` moves the
 * board back to the library root.
 */
export async function moveWhiteboardToFolder(
  prisma: PrismaClient,
  ctx: CallerCtx,
  whiteboardId: string,
  folderId: string | null,
): Promise<ServiceResult<Whiteboard>> {
  const access = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (access === "NONE") return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  if (access !== "EDIT") return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };

  const wb = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { id: true, kind: true, workspaceId: true, homePageId: true },
  });
  if (!wb) return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  if (wb.homePageId) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "Page-anchored whiteboards live under their page, not a folder" } };
  }

  if (folderId) {
    // One definition of "is this a valid target folder", shared with create.
    // Previously this searched only the matching table, so a wrong-hierarchy id
    // came back as "Folder not found" — true but unhelpful, since the id exists.
    const check = await validateTargetFolder(
      prisma,
      wb.kind === "diagram" ? "diagram" : "whiteboard",
      wb.workspaceId,
      folderId,
    );
    if (!check.ok) return { ok: false, error: check.error };
  }

  const data =
    wb.kind === "diagram"
      ? { parentDiagramFolderId: folderId, parentWhiteboardFolderId: null }
      : { parentWhiteboardFolderId: folderId, parentDiagramFolderId: null };
  const updated = await prisma.whiteboard.update({ where: { id: whiteboardId }, data });
  return { ok: true, data: rowToWire(updated, access) };
}

// ─── Soft delete ─────────────────────────────────────────────────

export async function softDeleteWhiteboard(
  prisma: PrismaClient,
  ctx: CallerCtx,
  whiteboardId: string,
): Promise<ServiceResult<{ id: string; deletedAt: string; affectedEmbeds: number }>> {
  const wb = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { id: true, ownerId: true, workspaceId: true, deletedAt: true, homePageId: true },
  });
  // Admins delete any board, but not one on a page that is closed to them.
  if (!wb || wb.deletedAt || !(await boardPageIsOpen(prisma, ctx.userId, wb.homePageId))) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  }

  const isAdmin = await isAdministrator(prisma, { workspaceId: wb.workspaceId, userId: ctx.userId });
  const access = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (!isAdmin && access !== "EDIT") {
    return { ok: false, error: { code: "FORBIDDEN", message: "Only the owner or workspace admin can delete" } };
  }

  const affectedEmbeds = await prisma.pageBlock.count({ where: await embedsShownTo(prisma, ctx.userId, wb.workspaceId, whiteboardId) });

  const updated = await prisma.whiteboard.update({
    where: { id: whiteboardId },
    data: { deletedAt: new Date() },
  });

  return { ok: true, data: { id: updated.id, deletedAt: updated.deletedAt!.toISOString(), affectedEmbeds } };
}

// ─── Restore ─────────────────────────────────────────────────────

/** Its owner brings a board back, and whoever looks after the bin, when the board was open to them. Administrators delete any board, so they restore any. */
async function refuseRestoringBoard(prisma: PrismaClient, userId: string, board: { id: string; workspaceId: string; ownerId: string }) {
  const person = { workspaceId: board.workspaceId, userId };
  if (board.ownerId === userId && (await mayChangeWorkspace(prisma, board.workspaceId, userId))) return null;
  const refused = await refuseWithoutRight(prisma, person, "manage_deleted_items");
  if (refused) return refused;
  if ((await isAdministrator(prisma, person)) || (await getWhiteboardAccess(prisma, userId, board.id, { withDeleted: true })) !== "NONE") return null;
  return { error: "NOT_FOUND", message: "Whiteboard not found" };
}

export async function restoreWhiteboard(
  prisma: PrismaClient,
  ctx: CallerCtx,
  whiteboardId: string,
): Promise<ServiceResult<Whiteboard>> {
  const wb = await prisma.whiteboard.findUnique({ where: { id: whiteboardId } });
  if (!wb || !(await boardPageIsOpen(prisma, ctx.userId, wb.homePageId))) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  }
  if (!wb.deletedAt) return { ok: false, error: { code: "VALIDATION_ERROR", message: "Whiteboard is not deleted" } };

  const refused = await refuseRestoringBoard(prisma, ctx.userId, wb);
  if (refused) return { ok: false, error: { code: refused.error, message: refused.message } };

  const updated = await prisma.whiteboard.update({ where: { id: whiteboardId }, data: { deletedAt: null } });
  return { ok: true, data: rowToWire(updated, "EDIT") };
}

// ─── List page-scoped whiteboards ────────────────────────────────

export async function listPageWhiteboards(
  prisma: PrismaClient,
  ctx: CallerCtx,
  pageId: string,
): Promise<ServiceResult<Array<{ blockId: string; kind: "anchored" | "embed"; whiteboard: WhiteboardSummary }>>> {
  const canView = await checkPageAccess(prisma, pageId, ctx.userId, "view");
  if (!canView) return { ok: false, error: { code: "NOT_FOUND", message: "Page not found" } };

  const blocks = await prisma.pageBlock.findMany({
    where: { pageId, type: { in: ["whiteboard", "whiteboard_embed"] } },
    select: { id: true, type: true, props: true },
  });
  const whiteboardIds = Array.from(
    new Set(
      blocks
        .map((b) => (b.props as { whiteboardId?: string }).whiteboardId)
        .filter((s): s is string => typeof s === "string" && s.length > 0),
    ),
  );

  const whiteboards = await prisma.whiteboard.findMany({
    where: { id: { in: whiteboardIds }, deletedAt: null },
    include: {
      owner: { select: { name: true } },
      homePage: { select: { id: true, title: true } },
    },
  });

  const visible = await filterByAccess(prisma, ctx.userId, whiteboards);
  const wbById = new Map(visible.map((w) => [w.wb.id, w]));

  const items = blocks
    .map((b) => {
      const wbId = (b.props as { whiteboardId?: string }).whiteboardId;
      if (!wbId) return null;
      const entry = wbById.get(wbId);
      if (!entry) return null;
      return {
        blockId: b.id,
        kind: b.type === "whiteboard" ? ("anchored" as const) : ("embed" as const),
        whiteboard: toSummary(entry.wb, entry.access),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  return { ok: true, data: items };
}

// ─── Library list ────────────────────────────────────────────────

export async function listLibraryWhiteboards(
  prisma: PrismaClient,
  ctx: CallerCtx,
  query: WhiteboardLibraryQuery,
): Promise<ServiceResult<{ items: WhiteboardSummary[]; nextCursor: string | null }>> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const access = await getPageAccess(prisma, ctx.userId, ctx.workspaceId);
  const where: Prisma.WhiteboardWhereInput = {
    workspaceId: ctx.workspaceId,
    deletedAt: null,
    // A board on a page follows the page. In the query, so that closed boards do not use up the places of the list.
    AND: [{ OR: [{ homePageId: null }, { homePage: pageWhere(access) }] }],
  };
  if (query.kind === "diagram" || query.kind === "whiteboard") {
    where.kind = query.kind;
  }
  if (query.location === "page") where.homePageId = { not: null };
  else if (query.location === "library") where.homePageId = null;
  if (query.q && query.q.trim().length > 0) {
    where.title = { contains: query.q.trim(), mode: "insensitive" };
  }
  if (query.ownerId) where.ownerId = query.ownerId;
  // 064 — filter in SQL, not in the caller. The web fetches everything and
  // filters on parentFolderId in JavaScript; that is survivable in a browser
  // and wrong for an MCP agent, which pays for every row it reads and discards.
  if (query.folderId === null) {
    where.parentWhiteboardFolderId = null;
    where.parentDiagramFolderId = null;
  } else if (typeof query.folderId === "string") {
    // Which column to test comes from where the folder actually lives, not from
    // query.kind — the caller may not have set one.
    where.OR = [
      { parentWhiteboardFolderId: query.folderId },
      { parentDiagramFolderId: query.folderId },
    ];
  }

  const orderBy: Prisma.WhiteboardOrderByWithRelationInput =
    query.sort === "created_desc" ? { createdAt: "desc" } : query.sort === "title_asc" ? { title: "asc" } : { updatedAt: "desc" };

  // Over-fetch a bit then filter by access; paginate the visible subset.
  // Explicit select (no `scene`, no `thumbnailSvg`) keeps the list response
  // bounded even for workspaces with many heavy diagrams.
  const candidates = await prisma.whiteboard.findMany({
    where,
    orderBy,
    take: limit * 3,
    cursor: query.cursor ? { id: query.cursor } : undefined,
    skip: query.cursor ? 1 : 0,
    select: {
      id: true,
      workspaceId: true,
      kind: true,
      title: true,
      homePageId: true,
      homeBlockId: true,
      ownerId: true,
      createdAt: true,
      updatedAt: true,
      parentDiagramFolderId: true,
      parentWhiteboardFolderId: true,
      owner: { select: { name: true } },
      homePage: { select: { id: true, title: true } },
    },
  });

  const visible = await filterByAccess(prisma, ctx.userId, candidates);
  const sliced = visible.slice(0, limit);
  const nextCursor = sliced.length === limit ? sliced[sliced.length - 1]!.wb.id : null;

  return {
    ok: true,
    data: {
      items: sliced.map((v) => toSummary(v.wb, v.access)),
      nextCursor,
    },
  };
}

// ─── Promote / Move (lifecycle transitions) ──────────────────────

export async function promoteWhiteboardToLibrary(
  prisma: PrismaClient,
  ctx: CallerCtx,
  whiteboardId: string,
): Promise<ServiceResult<{ whiteboard: Whiteboard; seededPermissions: number; removedHomeBlockId: string }>> {
  const access = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (access === "NONE") return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  if (access !== "EDIT") return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };

  const wb = await prisma.whiteboard.findUnique({ where: { id: whiteboardId } });
  if (!wb || wb.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  if (!wb.homePageId || !wb.homeBlockId) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "Whiteboard is already in the library" } };
  }
  // In the library the project does not count any more: taking the board out of it is a change of the project (spec 088).
  const page = await prisma.page.findUnique({ where: { id: wb.homePageId }, select: { projectId: true } });
  if (page?.projectId) {
    const opened = await openProject(prisma, page.projectId, ctx.userId, "edit_projects", { withDeleted: true });
    if ("error" in opened) return { ok: false, error: { code: opened.error, message: opened.message } };
  }

  // Seed permissions from the home page's effective access.
  const pagePerms = await prisma.pagePermission.findMany({
    where: { pageId: wb.homePageId },
    select: { subjectType: true, subjectId: true, level: true },
  });
  const seedRows = pagePerms
    .filter((p) => p.subjectId !== wb.ownerId)
    .map((p) => ({
      whiteboardId: wb.id,
      subjectType: p.subjectType.toUpperCase() === "USER" ? "USER" : p.subjectType.toUpperCase() === "TEAM" ? "TEAM" : "WORKSPACE",
      subjectId: p.subjectId,
      level: p.level === "view" || p.level === "comment" ? "VIEW" : "EDIT",
      grantedById: ctx.userId,
    }));

  const removedHomeBlockId = wb.homeBlockId;

  // The home block goes through the page's live document when there is one (C2); a block the document no
  // longer has is already gone. On the page but not stored yet: the board is promoted all the same and the
  // answer is PAGE_WRITE_PENDING, as for the block routes.
  const removed = await deleteBlock(prisma, removedHomeBlockId, ctx.userId);
  if ("error" in removed && removed.error !== "NOT_FOUND" && removed.error !== PAGE_WRITE_PENDING) {
    return { ok: false, error: { code: removed.error, message: removed.message } };
  }
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.whiteboard.update({
      where: { id: whiteboardId },
      data: { homePageId: null, homeBlockId: null },
    });
    if (seedRows.length > 0) {
      await tx.whiteboardPermission.createMany({
        data: seedRows,
        skipDuplicates: true,
      });
    }
    return updated;
  });
  if ("error" in removed && removed.error === PAGE_WRITE_PENDING) {
    return { ok: false, error: { code: removed.error, message: removed.message } };
  }

  return {
    ok: true,
    data: { whiteboard: rowToWire(result, "EDIT"), seededPermissions: seedRows.length, removedHomeBlockId },
  };
}

export async function moveWhiteboardToPage(
  prisma: PrismaClient,
  ctx: CallerCtx,
  whiteboardId: string,
  input: { pageId: string; blockPosition?: number; parentBlockId?: string | null },
): Promise<ServiceResult<{ whiteboard: Whiteboard; block: { id: string; pageId: string; position: number } }>> {
  const access = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (access === "NONE") return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  if (access !== "EDIT") return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };

  const wb = await prisma.whiteboard.findUnique({ where: { id: whiteboardId } });
  if (!wb || wb.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  if (wb.homePageId) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "Whiteboard is already anchored to a page" } };
  }
  if (wb.kind === "diagram") {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Diagrams stay in the workspace library. Insert a /diagram-embed block on the page instead.",
      },
    };
  }

  const page = await prisma.page.findFirst({ where: { id: input.pageId, deletedAt: null }, select: { workspaceId: true } });
  if (!page || page.workspaceId !== wb.workspaceId || !(await checkPageAccess(prisma, input.pageId, ctx.userId, "view"))) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Target page not found in this workspace" } };
  }
  const canEdit = await checkPageAccess(prisma, input.pageId, ctx.userId, "edit");
  if (!canEdit) return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on the target page" } };

  // The board's home first, then its block through the page's live document (C2); a block refused or failed
  // sends the board back to its folder of the library. Its library grants go once the block is on the page.
  await prisma.whiteboard.update({
    where: { id: whiteboardId },
    data: { homePageId: input.pageId, homeBlockId: null, parentWhiteboardFolderId: null },
  });
  const placed = await placeBoardBlock(prisma, ctx, wb.id, newServerBlockId(), input.pageId, input.blockPosition, () =>
    prisma.whiteboard.updateMany({
      where: { id: whiteboardId, homePageId: input.pageId },
      data: { homePageId: null, homeBlockId: null, parentWhiteboardFolderId: wb.parentWhiteboardFolderId },
    }),
  );
  if (!placed.ok && placed.error.code !== PAGE_WRITE_PENDING) return placed;
  await prisma.whiteboardPermission.deleteMany({ where: { whiteboardId } });
  if (!placed.ok) return placed;

  return {
    ok: true,
    data: {
      whiteboard: rowToWire(placed.data.board, "EDIT"),
      block: { id: placed.data.block.id, pageId: placed.data.block.pageId, position: placed.data.block.position },
    },
  };
}

// ─── Embeds-of helper (used by delete-confirmation UI) ──────────

/** The embed blocks of a board on pages that this person can read. */
async function embedsShownTo(prisma: PrismaClient, userId: string, workspaceId: string, whiteboardId: string): Promise<Prisma.PageBlockWhereInput> {
  return {
    type: "whiteboard_embed",
    props: { path: ["whiteboardId"], equals: whiteboardId },
    page: pageWhere(await getPageAccess(prisma, userId, workspaceId)),
  };
}

export async function listEmbedsForWhiteboard(
  prisma: PrismaClient,
  ctx: CallerCtx,
  whiteboardId: string,
): Promise<ServiceResult<Array<{ blockId: string; pageId: string; pageTitle: string; addedAt: string }>>> {
  const canView = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (canView === "NONE") return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };

  const blocks = await prisma.pageBlock.findMany({
    where: await embedsShownTo(prisma, ctx.userId, ctx.workspaceId, whiteboardId),
    select: { id: true, pageId: true, createdAt: true, page: { select: { title: true } } },
    orderBy: { createdAt: "desc" },
  });
  return {
    ok: true,
    data: blocks.map((b) => ({
      blockId: b.id,
      pageId: b.pageId,
      pageTitle: b.page.title,
      addedAt: b.createdAt.toISOString(),
    })),
  };
}

// ─── Internals ───────────────────────────────────────────────────

// Library-list shape: explicit select so we don't pay for `scene` (large
// JSONB) or `thumbnailSvg` (legacy column) on every list page. Thumbnails
// are served separately via /thumbnails/<id>.svg.
type WbWithIncludes = Prisma.WhiteboardGetPayload<{
  select: {
    id: true;
    workspaceId: true;
    kind: true;
    title: true;
    homePageId: true;
    homeBlockId: true;
    ownerId: true;
    createdAt: true;
    updatedAt: true;
    parentDiagramFolderId: true;
    parentWhiteboardFolderId: true;
    owner: { select: { name: true } };
    homePage: { select: { id: true; title: true } };
  };
}>;

async function filterByAccess(
  prisma: PrismaClient,
  userId: string,
  whiteboards: WbWithIncludes[],
): Promise<Array<{ wb: WbWithIncludes; access: Exclude<WhiteboardAccessLevel, "NONE"> }>> {
  const out: Array<{ wb: WbWithIncludes; access: Exclude<WhiteboardAccessLevel, "NONE"> }> = [];
  for (const wb of whiteboards) {
    const access = await getWhiteboardAccess(prisma, userId, wb.id);
    if (access !== "NONE") out.push({ wb, access });
  }
  return out;
}

function toSummary(wb: WbWithIncludes, access: Exclude<WhiteboardAccessLevel, "NONE">): WhiteboardSummary {
  const kind = ((wb as { kind?: string }).kind as WhiteboardKind) ?? "whiteboard";
  const wbAny = wb as { parentDiagramFolderId?: string | null; parentWhiteboardFolderId?: string | null };
  const parentFolderId =
    kind === "diagram" ? wbAny.parentDiagramFolderId ?? null : wbAny.parentWhiteboardFolderId ?? null;
  return {
    id: wb.id,
    kind,
    title: wb.title,
    thumbnailUrl: thumbnailUrlFor(wb),
    location: wb.homePageId ? "page" : "library",
    homePageId: wb.homePageId,
    homePageTitle: wb.homePage?.title ?? null,
    ownerId: wb.ownerId,
    ownerName: wb.owner.name,
    callerAccess: access,
    parentFolderId,
    createdAt: wb.createdAt.toISOString(),
    updatedAt: wb.updatedAt.toISOString(),
  };
}
