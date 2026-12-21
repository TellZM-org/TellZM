/**
 * Whiteboard snapshot adapter — covers both WHITEBOARD and DIAGRAM kinds.
 *
 * The Whiteboard Prisma model is shared by two EntityKind values:
 *   - kind: "whiteboard" → rendered by Excalidraw (structured shape model)
 *   - kind: "diagram"    → rendered by drawio (mxGraph)
 *
 * Because the `SnapshotAdapter` interface requires a single `entityType`
 * literal per adapter, we export two adapter instances from this module
 * (`whiteboardAdapter` and `diagramAdapter`) that share their `serialize` /
 * `apply` / `resolveWorkspaceId` helpers. The shared `serialize` derives
 * the payload's `entityType` from the row's runtime `kind`, NOT from the
 * calling adapter — so a payload always faithfully reflects the source
 * row. See the cross-kind invariant test for the contract.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import type { Scene, WhiteboardSnapshotPayload } from "@axon/shared-types";
import type { SnapshotAdapter } from "./index.js";
import { readThumbnail, writeThumbnail } from "../../diagram/thumbnail-storage.service.js";

// ─── Shared helpers — module-private ───────────────────────────────────────

async function serializeWhiteboard(
  prisma: PrismaClient,
  whiteboardId: string,
): Promise<WhiteboardSnapshotPayload | null> {
  const wb = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { id: true, title: true, kind: true, scene: true, deletedAt: true },
  });
  if (!wb || wb.deletedAt) return null;

  // Thumbnail lives on disk (no longer a DB column). Read alongside the row
  // so the snapshot payload carries the SVG inline — same on-the-wire shape
  // as before, just sourced differently. A missing file is fine (the
  // snapshot just gets a null thumbnail).
  const thumbnailSvg = await readThumbnail(whiteboardId);

  // The row's runtime `kind` drives the payload discriminator — not the
  // adapter that called us. See the module-level JSDoc.
  return {
    entityType: wb.kind === "diagram" ? "DIAGRAM" : "WHITEBOARD",
    title: wb.title,
    // Prisma's `JsonValue` is intentionally weak (any JSON shape) while
    // `Scene` is a structured type. A single-level `as Scene` is accepted
    // by tsc at this Json → typed-object boundary. The database invariant
    // — `scene` is always written as a `Scene` by the whiteboard services
    // — keeps the cast safe.
    scene: wb.scene as Scene,
    thumbnailSvg,
  };
}

async function applyWhiteboard(
  tx: Prisma.TransactionClient,
  whiteboardId: string,
  payload: WhiteboardSnapshotPayload,
): Promise<void> {
  await tx.whiteboard.update({
    where: { id: whiteboardId },
    data: {
      title: payload.title,
      // Same Json-boundary narrowing as in serialize: `Scene` → the
      // generic `InputJsonValue`. A plain `as` is sufficient at this
      // typed-object → Json boundary in strict mode.
      scene: payload.scene as Prisma.InputJsonValue,
      // Else the next save of an editor that is open elsewhere would be taken as
      // based on this one, and undo the restore.
      sceneRevision: { increment: 1 },
    },
  });
  // Restore the thumbnail by writing the snapshot's SVG back to disk.
  // Outside the tx because FS writes don't participate in DB transactions.
  // Best-effort — a missing payload thumbnail leaves the file as-is.
  if (payload.thumbnailSvg !== null && payload.thumbnailSvg !== undefined) {
    await writeThumbnail(whiteboardId, payload.thumbnailSvg).catch(() => {});
  }
}

async function resolveWorkspaceId(
  prisma: PrismaClient,
  whiteboardId: string,
): Promise<string | null> {
  // Honor soft-delete (parity with serialize). A soft-deleted whiteboard is
  // not snapshottable and should not resolve to a workspace.
  const row = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { workspaceId: true, deletedAt: true },
  });
  if (!row || row.deletedAt) return null;
  return row.workspaceId;
}

// ─── Adapter exports ───────────────────────────────────────────────────────

export const whiteboardAdapter: SnapshotAdapter<WhiteboardSnapshotPayload> = {
  entityType: "WHITEBOARD",
  serialize: serializeWhiteboard,
  apply: applyWhiteboard,
  resolveWorkspaceId,
};

export const diagramAdapter: SnapshotAdapter<WhiteboardSnapshotPayload> = {
  entityType: "DIAGRAM",
  serialize: serializeWhiteboard,
  apply: applyWhiteboard,
  resolveWorkspaceId,
};
