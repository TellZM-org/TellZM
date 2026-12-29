// AppPermission overrides CRUD (feature 056-app-builder, US4).
//
// Per-user grants (or explicit denials) on top of the app's editScope/useScope
// defaults. Only the app's creator and workspace OWNER/ADMIN can grant or
// revoke. The override level is one of:
//   - EDIT      grants edit access regardless of editScope
//   - USE       grants use access regardless of useScope
//   - DENY_USE  blocks use even if the default scope would allow

import type { MemberRole, PrismaClient } from "@prisma/client";
import type { AppPermission, AppPermissionLevel } from "@axon/shared-types";
import { getVisiblePeople, seesPerson, withoutAddress } from "../visible-people.service.js";
import { canManageAppPermissions } from "./permissions.js";
import { emitAppEvent } from "./socket-emit.js";
import type { SocketService } from "../../lib/socket-service.js";

export type CallerCtx = { userId: string; role: MemberRole };

export type PermError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "VALIDATION_ERROR"; message: string };

export type PermResult<T> = { ok: true; data: T } | { ok: false; error: PermError };

type PermissionRow = {
  id: string;
  appId: string;
  userId: string;
  level: AppPermissionLevel;
  grantedById: string;
  createdAt: Date;
  user: { id: string; name: string | null; email: string };
};

function rowToPermission(row: PermissionRow): AppPermission & { userName: string; userEmail: string } {
  return {
    id: row.id,
    appId: row.appId,
    userId: row.userId,
    level: row.level,
    grantedById: row.grantedById,
    createdAt: row.createdAt.toISOString(),
    userName: row.user.name ?? row.user.email,
    userEmail: row.user.email,
  };
}

export async function listPermissions(
  prisma: PrismaClient,
  { id: appId, workspaceId }: { id: string; workspaceId: string },
  viewerId: string,
): Promise<Array<AppPermission & { userName: string; userEmail: string }>> {
  const rows = await prisma.appPermission.findMany({
    where: { appId },
    include: { user: { select: { id: true, name: true, email: true } } },
    orderBy: { createdAt: "desc" },
  });
  const visible = await getVisiblePeople(prisma, viewerId, workspaceId);
  return rows
    .filter((row) => seesPerson(visible, row.userId))
    .map((row) => rowToPermission({ ...row, user: withoutAddress(visible, row.user) }));
}

export async function grantPermission(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  targetUserId: string,
  level: AppPermissionLevel,
  caller: CallerCtx,
): Promise<PermResult<AppPermission & { userName: string; userEmail: string }>> {
  const app = await prisma.app.findUnique({
    where: { id: appId },
    select: { id: true, workspaceId: true, createdById: true, deletedAt: true },
  });
  if (!app || app.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }

  if (!canManageAppPermissions({ userId: caller.userId, role: caller.role }, app)) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "Only the creator or workspace OWNER/ADMIN can manage permissions",
      },
    };
  }

  // Target user must be a workspace member (or a GUEST member if granting USE).
  const targetMember = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: app.workspaceId, userId: targetUserId } },
  });
  if (!targetMember || !targetMember.isActive) {
    return {
      ok: false,
      error: { code: "VALIDATION_ERROR", message: "Target user is not an active workspace member" },
    };
  }

  // Upsert
  const row = await prisma.appPermission.upsert({
    where: { appId_userId: { appId, userId: targetUserId } },
    create: {
      appId,
      userId: targetUserId,
      level,
      grantedById: caller.userId,
    },
    update: { level, grantedById: caller.userId },
    include: { user: { select: { id: true, name: true, email: true } } },
  });

  emitAppEvent(socketService, "app:updated", { workspaceId: app.workspaceId, app: { id: appId }, changedFields: ["permissions"] });

  const visible = await getVisiblePeople(prisma, caller.userId, app.workspaceId);
  return { ok: true, data: rowToPermission({ ...row, user: withoutAddress(visible, row.user) }) };
}

export async function revokePermission(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  targetUserId: string,
  caller: CallerCtx,
): Promise<PermResult<{ revoked: boolean }>> {
  const app = await prisma.app.findUnique({
    where: { id: appId },
    select: { id: true, workspaceId: true, createdById: true, deletedAt: true },
  });
  if (!app || app.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }

  if (!canManageAppPermissions({ userId: caller.userId, role: caller.role }, app)) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "Only the creator or workspace OWNER/ADMIN can manage permissions",
      },
    };
  }

  const result = await prisma.appPermission.deleteMany({
    where: { appId, userId: targetUserId },
  });

  if (result.count > 0) {
    emitAppEvent(socketService, "app:updated", { workspaceId: app.workspaceId, app: { id: appId }, changedFields: ["permissions"] });
  }

  return { ok: true, data: { revoked: result.count > 0 } };
}
