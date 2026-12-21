/**
 * Feature 057 — WhiteboardPermission grants for library whiteboards.
 *
 * Page-anchored whiteboards inherit from PagePermission and have no rows here.
 */
import type { PrismaClient } from "@prisma/client";
import type {
  WhiteboardPermission,
  WhiteboardPermSubjectType,
  WhiteboardPermLevel,
} from "@axon/shared-types";
import type { ServiceResult } from "./whiteboard.service.js";
import { canEditWhiteboard } from "../../lib/whiteboard-permissions.js";

type Ctx = { userId: string };

const VALID_SUBJECT_TYPES: ReadonlyArray<WhiteboardPermSubjectType> = ["USER", "TEAM", "WORKSPACE"];
const VALID_LEVELS: ReadonlyArray<WhiteboardPermLevel> = ["VIEW", "EDIT"];

async function loadLibraryWhiteboard(
  prisma: PrismaClient,
  whiteboardId: string,
): Promise<{ ok: true; ownerId: string; workspaceId: string } | { ok: false; code: "NOT_FOUND" | "LIBRARY_PERMISSION_INVALID"; message: string }> {
  const wb = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { id: true, ownerId: true, workspaceId: true, homePageId: true, deletedAt: true },
  });
  if (!wb || wb.deletedAt) return { ok: false, code: "NOT_FOUND", message: "Whiteboard not found" };
  if (wb.homePageId) {
    return { ok: false, code: "LIBRARY_PERMISSION_INVALID", message: "Page-anchored whiteboards inherit permissions from their home page" };
  }
  return { ok: true, ownerId: wb.ownerId, workspaceId: wb.workspaceId };
}

export async function listPermissions(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
): Promise<ServiceResult<WhiteboardPermission[]>> {
  const wb = await loadLibraryWhiteboard(prisma, whiteboardId);
  if (!wb.ok) return { ok: false, error: { code: wb.code, message: wb.message } };
  const canEdit = await canEditWhiteboard(prisma, ctx.userId, whiteboardId);
  if (!canEdit) return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };

  const rows = await prisma.whiteboardPermission.findMany({
    where: { whiteboardId },
    orderBy: { createdAt: "asc" },
  });
  return {
    ok: true,
    data: rows.map((r) => ({
      id: r.id,
      whiteboardId: r.whiteboardId,
      subjectType: r.subjectType as WhiteboardPermSubjectType,
      subjectId: r.subjectId,
      level: r.level as WhiteboardPermLevel,
      grantedById: r.grantedById,
      grantedAt: r.createdAt.toISOString(),
    })),
  };
}

export async function grantPermission(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  input: { subjectType: string; subjectId: string; level: string },
): Promise<ServiceResult<WhiteboardPermission>> {
  if (!VALID_SUBJECT_TYPES.includes(input.subjectType as WhiteboardPermSubjectType)) {
    return { ok: false, error: { code: "LIBRARY_PERMISSION_INVALID", message: "subjectType must be USER, TEAM, or WORKSPACE" } };
  }
  if (!VALID_LEVELS.includes(input.level as WhiteboardPermLevel)) {
    return { ok: false, error: { code: "LIBRARY_PERMISSION_INVALID", message: "level must be VIEW or EDIT" } };
  }
  const wb = await loadLibraryWhiteboard(prisma, whiteboardId);
  if (!wb.ok) return { ok: false, error: { code: wb.code, message: wb.message } };
  if (input.subjectType === "USER" && input.subjectId === wb.ownerId) {
    return { ok: false, error: { code: "LIBRARY_PERMISSION_INVALID", message: "Owner cannot be demoted" } };
  }
  const canEdit = await canEditWhiteboard(prisma, ctx.userId, whiteboardId);
  if (!canEdit) return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };

  const row = await prisma.whiteboardPermission.upsert({
    where: {
      whiteboardId_subjectType_subjectId: {
        whiteboardId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
      },
    },
    create: {
      whiteboardId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      level: input.level,
      grantedById: ctx.userId,
    },
    update: { level: input.level, grantedById: ctx.userId },
  });

  return {
    ok: true,
    data: {
      id: row.id,
      whiteboardId: row.whiteboardId,
      subjectType: row.subjectType as WhiteboardPermSubjectType,
      subjectId: row.subjectId,
      level: row.level as WhiteboardPermLevel,
      grantedById: row.grantedById,
      grantedAt: row.createdAt.toISOString(),
    },
  };
}

export async function revokePermission(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  permissionId: string,
): Promise<ServiceResult<{ id: string }>> {
  const wb = await loadLibraryWhiteboard(prisma, whiteboardId);
  if (!wb.ok) return { ok: false, error: { code: wb.code, message: wb.message } };
  const canEdit = await canEditWhiteboard(prisma, ctx.userId, whiteboardId);
  if (!canEdit) return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };

  const row = await prisma.whiteboardPermission.findFirst({ where: { id: permissionId, whiteboardId } });
  if (!row) return { ok: false, error: { code: "NOT_FOUND", message: "Permission not found" } };
  await prisma.whiteboardPermission.delete({ where: { id: permissionId } });
  return { ok: true, data: { id: permissionId } };
}
