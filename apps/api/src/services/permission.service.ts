import type { PrismaClient } from "@prisma/client";
import type {
  GrantPermissionInput,
  PermissionDTO,
  PermissionAuditLogDTO,
  EffectivePermissionsDTO,
  PermissionSubjectType,
  PermissionResourceType,
  PermissionLevel,
  PermissionAction,
} from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import { isActiveWorkspaceMember } from "../lib/workspace-guard.js";
import { refuseWithoutRight } from "./administrators.js";
import { getEffectivePermissions as getEffectivePermsFromCheck } from "./permission-check.js";
import {
  asMissing,
  canOpen,
  changeAccess,
  getProjectAccess,
  openProject,
  type AccessLossRefusal,
  type AccessRefusal,
  type ClosedByChange,
  type ProjectAccess,
} from "./project-access/index.js";
import { getVisiblePeople, withoutAddress, type VisiblePeople } from "./visible-people.service.js";

// ─── Helpers ──────────────────────────────────────────────────

/**
 * Spec 078 T076 (review R3, F1): subject and resource ids arrive in the
 * request BODY, which the URL workspace guard cannot see. Before any grant is
 * read or written, both must belong to the URL workspace — a USER subject must
 * be an ACTIVE member of it, a TEAM subject must be one of its teams, and the
 * resource row (by type) must carry the workspace's id (a WORKSPACE resource
 * must be the workspace itself). Foreign or missing ids answer the same
 * NOT_FOUND a missing id gets.
 */
async function assertSubjectInWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  subjectType: PermissionSubjectType,
  subjectId: string,
): Promise<boolean> {
  if (subjectType === "USER") {
    return isActiveWorkspaceMember(prisma, workspaceId, subjectId);
  }
  const team = await prisma.team.findFirst({
    where: { id: subjectId, workspaceId },
    select: { id: true },
  });
  return team !== null;
}

async function assertResourceInWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  resourceType: Exclude<PermissionResourceType, "PROJECT">,
  resourceId: string | null | undefined,
): Promise<boolean> {
  if (resourceId === null || resourceId === undefined) return true;
  if (resourceType === "WORKSPACE") return resourceId === workspaceId;
  switch (resourceType) {
    case "WORKFLOW":
      return (await prisma.workflow.findFirst({ where: { id: resourceId, workspaceId }, select: { id: true } })) !== null;
    case "TEAM":
      return (await prisma.team.findFirst({ where: { id: resourceId, workspaceId }, select: { id: true } })) !== null;
    case "ROUTINE":
      return (await prisma.routine.findFirst({ where: { id: resourceId, workspaceId }, select: { id: true } })) !== null;
    case "TEMPLATE":
      return (await prisma.template.findFirst({ where: { id: resourceId, workspaceId }, select: { id: true } })) !== null;
    case "INTEGRATION":
      return (await prisma.integration.findFirst({ where: { id: resourceId, workspaceId }, select: { id: true } })) !== null;
    default:
      return false;
  }
}

/** Nobody opens a project to others that is closed to them. "All projects" takes somebody who sees them all. */
async function refuseProject(
  prisma: PrismaClient,
  workspaceId: string,
  projectId: string | null,
  userId: string,
): Promise<AccessRefusal | null> {
  if (projectId === null) {
    const access = await getProjectAccess(prisma, userId, workspaceId);
    return access.all ? null : { error: "FORBIDDEN", message: "You can only give access to projects you can open" };
  }
  const opened = await openProject(prisma, projectId, userId, "take_part");
  if ("error" in opened) return asMissing(opened, "Not found");
  return opened.project.workspaceId === workspaceId ? null : { error: "NOT_FOUND", message: "Not found" };
}

/** A grant can outlive its project, so deleted projects count as well. */
const accessOfReader = (prisma: PrismaClient, workspaceId: string, userId: string) =>
  getProjectAccess(prisma, userId, workspaceId, { withDeleted: true });

const isClosed = (access: ProjectAccess, resourceType: string, resourceId: string | null) =>
  resourceType === "PROJECT" && resourceId !== null && !canOpen(access, { projectId: resourceId });

/**
 * Name resolution for DTOs. The `workspaceId` scopes TEAM subjects and every
 * resource lookup to the workspace, so a row that names a foreign id (e.g.
 * planted before the R3 fix) resolves to "Unknown Team"/null instead of
 * leaking another workspace's names. USER subjects still resolve globally:
 * permission rows legitimately name former members, whose names an admin of
 * the workspace must keep seeing.
 */
async function resolveSubjectName(
  prisma: PrismaClient,
  workspaceId: string,
  subjectType: PermissionSubjectType,
  subjectId: string,
  visible: VisiblePeople,
): Promise<{ id: string; name: string; type: "team" | "user" }> {
  if (subjectType === "TEAM") {
    const team = await prisma.team.findFirst({
      where: { id: subjectId, workspaceId },
      select: { id: true, name: true },
    });
    return { id: subjectId, name: team?.name ?? "Unknown Team", type: "team" };
  }
  const user = await prisma.user.findUnique({
    where: { id: subjectId },
    select: { id: true, name: true, email: true },
  });
  const shown = user && withoutAddress(visible, user);
  return { id: subjectId, name: shown?.name ?? shown?.email ?? "Unknown User", type: "user" };
}

async function resolveResourceName(
  prisma: PrismaClient,
  workspaceId: string,
  resourceType: PermissionResourceType,
  resourceId: string | null,
): Promise<{ id: string | null; name: string | null }> {
  if (!resourceId) return { id: null, name: null };

  let name: string | null = null;

  switch (resourceType) {
    case "PROJECT": {
      const project = await prisma.project.findFirst({
        where: { id: resourceId, workspaceId },
        select: { name: true },
      });
      name = project?.name ?? null;
      break;
    }
    case "WORKFLOW": {
      const workflow = await prisma.workflow.findFirst({
        where: { id: resourceId, workspaceId },
        select: { name: true },
      });
      name = workflow?.name ?? null;
      break;
    }
    case "TEAM": {
      const team = await prisma.team.findFirst({
        where: { id: resourceId, workspaceId },
        select: { name: true },
      });
      name = team?.name ?? null;
      break;
    }
    case "ROUTINE": {
      const routine = await prisma.routine.findFirst({
        where: { id: resourceId, workspaceId },
        select: { name: true },
      });
      name = routine?.name ?? null;
      break;
    }
    case "TEMPLATE": {
      const template = await prisma.template.findFirst({
        where: { id: resourceId, workspaceId },
        select: { name: true },
      });
      name = template?.name ?? null;
      break;
    }
    case "INTEGRATION": {
      const integration = await prisma.integration.findFirst({
        where: { id: resourceId, workspaceId },
        select: { name: true },
      });
      name = integration?.name ?? null;
      break;
    }
    case "WORKSPACE": {
      // Only the URL workspace's own name is resolvable — a foreign workspace
      // id on a row resolves to null, never to that workspace's name.
      if (resourceId !== workspaceId) break;
      const workspace = await prisma.workspace.findUnique({
        where: { id: resourceId },
        select: { name: true },
      });
      name = workspace?.name ?? null;
      break;
    }
  }

  return { id: resourceId, name };
}

async function writeAuditLog(
  prisma: PrismaClient,
  data: {
    workspaceId: string;
    actorId: string;
    action: PermissionAction;
    subjectType: PermissionSubjectType;
    subjectId: string;
    resourceType: PermissionResourceType;
    resourceId: string | null;
    oldLevel: PermissionLevel | null;
    newLevel: PermissionLevel | null;
    closed: ClosedByChange;
  },
) {
  return prisma.permissionAuditLog.create({
    data: {
      workspaceId: data.workspaceId,
      actorId: data.actorId,
      action: data.action,
      subjectType: data.subjectType,
      subjectId: data.subjectId,
      resourceType: data.resourceType,
      resourceId: data.resourceId ?? undefined,
      oldLevel: data.oldLevel ?? undefined,
      newLevel: data.newLevel ?? undefined,
      after: data.closed.people > 0 ? { closed: data.closed } : undefined,
    },
  });
}

// ─── Service Functions ────────────────────────────────────────

export async function listPermissions(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  filters?: { subjectType?: PermissionSubjectType; resourceType?: PermissionResourceType },
): Promise<ServiceResult<PermissionDTO[]>> {
  const refused = await refuseWithoutRight(prisma, { workspaceId, userId }, "manage_members");
  if (refused) return refused;

  const where: Record<string, unknown> = { workspaceId };
  if (filters?.subjectType) where["subjectType"] = filters.subjectType;
  if (filters?.resourceType) where["resourceType"] = filters.resourceType;

  const permissions = await prisma.permission.findMany({
    where,
    orderBy: { createdAt: "desc" },
  });

  const access = await accessOfReader(prisma, workspaceId, userId);
  const visible = await getVisiblePeople(prisma, userId, workspaceId);
  const result: PermissionDTO[] = [];
  for (const perm of permissions) {
    const closed = isClosed(access, perm.resourceType, perm.resourceId);
    const resourceId = closed ? null : perm.resourceId;
    const subject = await resolveSubjectName(prisma, workspaceId, perm.subjectType as PermissionSubjectType, perm.subjectId, visible);
    const resource = await resolveResourceName(prisma, workspaceId, perm.resourceType as PermissionResourceType, resourceId);
    result.push({
      id: perm.id,
      subjectType: perm.subjectType as PermissionSubjectType,
      subjectId: perm.subjectId,
      resourceType: perm.resourceType as PermissionResourceType,
      resourceId,
      level: perm.level as PermissionLevel,
      subject,
      resource,
      ...(closed ? { closed: true as const } : {}),
    });
  }

  return { data: result };
}

export async function grantPermission(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: GrantPermissionInput,
  confirmed?: string,
): Promise<ServiceResult<PermissionDTO> | AccessLossRefusal> {
  // The right to manage members, or the lead of a team that manages the resource
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a member of this workspace" };
  if (member.role === "GUEST") return { error: "FORBIDDEN", message: "Guests cannot give access." };

  let authorized = (await refuseWithoutRight(prisma, { workspaceId, userId }, "manage_members")) === null;

  if (!authorized) {
    // Check if user is a team lead with MANAGE on the resource
    const ledTeams = await prisma.team.findMany({ where: { workspaceId, leadId: userId }, select: { id: true } });
    if (ledTeams.length > 0) {
      const teamIds = ledTeams.map((team) => team.id);
      const managePerms = await prisma.permission.findMany({
        where: {
          workspaceId,
          subjectType: "TEAM",
          subjectId: { in: teamIds },
          resourceType: data.resourceType,
          level: "MANAGE",
          ...(data.resourceId ? { OR: [{ resourceId: null }, { resourceId: data.resourceId }] } : { resourceId: null }),
        },
      });
      if (managePerms.length > 0) authorized = true;
    }
  }

  if (!authorized) return { error: "FORBIDDEN", message: "Insufficient permissions to grant access" };

  // Spec 078 T076 (review R3, F1): the subject and resource named in the BODY
  // must belong to the URL workspace BEFORE anything is read or written.
  // Foreign/missing ids answer NOT_FOUND — the same shape a missing id gets.
  if (!(await assertSubjectInWorkspace(prisma, workspaceId, data.subjectType, data.subjectId))) {
    return { error: "NOT_FOUND", message: "Not found" };
  }
  if (data.resourceType === "PROJECT") {
    const refusal = await refuseProject(prisma, workspaceId, data.resourceId ?? null, userId);
    if (refusal !== null) return refusal;
  } else if (!(await assertResourceInWorkspace(prisma, workspaceId, data.resourceType, data.resourceId ?? null))) {
    return { error: "NOT_FOUND", message: "Not found" };
  }

  // Upsert: check if permission already exists — scoped to THIS workspace, so
  // a same-subject/same-resource row of another workspace is never matched or
  // overwritten.
  const existing = await prisma.permission.findFirst({
    where: {
      workspaceId,
      subjectType: data.subjectType,
      subjectId: data.subjectId,
      resourceType: data.resourceType,
      resourceId: data.resourceId ?? null,
    },
  });

  const saved = await changeAccess(prisma, { workspaceId, actorId: userId, confirmed }, (tx) =>
    existing
      ? tx.permission.update({ where: { id: existing.id }, data: { level: data.level, grantedBy: userId } })
      : tx.permission.create({
          data: {
            workspaceId,
            subjectType: data.subjectType,
            subjectId: data.subjectId,
            resourceType: data.resourceType,
            resourceId: data.resourceId ?? undefined,
            level: data.level,
            grantedBy: userId,
          },
        }),
  );
  if ("error" in saved) return saved;
  const permission = saved.value;
  await writeAuditLog(prisma, {
    workspaceId,
    actorId: userId,
    action: existing ? "UPDATE" : "GRANT",
    subjectType: data.subjectType,
    subjectId: data.subjectId,
    resourceType: data.resourceType,
    resourceId: data.resourceId ?? null,
    oldLevel: (existing?.level as PermissionLevel | undefined) ?? null,
    newLevel: data.level,
    closed: saved.closed,
  });

  const subject = await resolveSubjectName(prisma, workspaceId, data.subjectType, data.subjectId, await getVisiblePeople(prisma, userId, workspaceId));
  const resource = await resolveResourceName(prisma, workspaceId, data.resourceType, permission.resourceId);

  return {
    data: {
      id: permission.id,
      subjectType: permission.subjectType as PermissionSubjectType,
      subjectId: permission.subjectId,
      resourceType: permission.resourceType as PermissionResourceType,
      resourceId: permission.resourceId,
      level: permission.level as PermissionLevel,
      subject,
      resource,
    },
  };
}

export async function revokePermission(
  prisma: PrismaClient,
  workspaceId: string,
  permissionId: string,
  userId: string,
  confirmed?: string,
): Promise<ServiceResult<{ deleted: true }> | AccessLossRefusal> {
  const refused = await refuseWithoutRight(prisma, { workspaceId, userId }, "manage_members");
  if (refused) return refused;

  const permission = await prisma.permission.findFirst({
    where: { id: permissionId, workspaceId },
  });
  if (!permission) return { error: "NOT_FOUND", message: "Permission not found" };

  const saved = await changeAccess(prisma, { workspaceId, actorId: userId, confirmed }, (tx) =>
    tx.permission.deleteMany({ where: { id: permissionId } }),
  );
  if ("error" in saved) return saved;

  await writeAuditLog(prisma, {
    workspaceId,
    actorId: userId,
    action: "REVOKE",
    subjectType: permission.subjectType as PermissionSubjectType,
    subjectId: permission.subjectId,
    resourceType: permission.resourceType as PermissionResourceType,
    resourceId: permission.resourceId,
    oldLevel: permission.level as PermissionLevel,
    newLevel: null,
    closed: saved.closed,
  });

  return { data: { deleted: true } };
}

export async function getEffectivePermissions(
  prisma: PrismaClient,
  workspaceId: string,
  targetUserId: string,
  userId: string,
): Promise<ServiceResult<EffectivePermissionsDTO>> {
  const refused = await refuseWithoutRight(prisma, { workspaceId, userId }, "manage_members");
  if (refused) return refused;

  const [result, access] = await Promise.all([
    getEffectivePermsFromCheck(prisma, targetUserId, workspaceId),
    accessOfReader(prisma, workspaceId, userId),
  ]);
  const { PROJECT: ofProjects, ...others } = result.permissions;
  const openProjects = Object.entries(ofProjects ?? {}).filter(([id]) => id === "_default" || !isClosed(access, "PROJECT", id));

  return {
    data: {
      userId: targetUserId,
      role: result.role,
      permissions: ofProjects === undefined ? others : { ...others, PROJECT: Object.fromEntries(openProjects) },
    },
  };
}

export async function listAuditLog(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  filters?: { subjectId?: string; resourceType?: PermissionResourceType; page?: number; limit?: number },
): Promise<ServiceResult<{ items: PermissionAuditLogDTO[]; meta: { page: number; pageSize: number; total: number } }>> {
  const refused = await refuseWithoutRight(prisma, { workspaceId, userId }, "view_audit_log");
  if (refused) return refused;

  const page = filters?.page ?? 1;
  const limit = filters?.limit ?? 50;
  const skip = (page - 1) * limit;

  const where: Record<string, unknown> = { workspaceId };
  if (filters?.subjectId) where["subjectId"] = filters.subjectId;
  if (filters?.resourceType) where["resourceType"] = filters.resourceType;

  const [logs, total] = await Promise.all([
    prisma.permissionAuditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.permissionAuditLog.count({ where }),
  ]);

  const access = await accessOfReader(prisma, workspaceId, userId);
  const visible = await getVisiblePeople(prisma, userId, workspaceId);
  const items: PermissionAuditLogDTO[] = [];
  for (const log of logs) {
    const closed = isClosed(access, log.resourceType, log.resourceId);
    const actor = await prisma.user.findUnique({
      where: { id: log.actorId },
      select: { id: true, name: true, email: true },
    });
    const shownActor = actor && withoutAddress(visible, actor);
    const subject = await resolveSubjectName(prisma, workspaceId, log.subjectType as PermissionSubjectType, log.subjectId, visible);
    items.push({
      id: log.id,
      actorId: log.actorId,
      action: log.action as PermissionAction,
      subjectType: log.subjectType as PermissionSubjectType,
      subjectId: log.subjectId,
      resourceType: log.resourceType as PermissionResourceType,
      resourceId: closed ? null : log.resourceId,
      oldLevel: (log.oldLevel as PermissionLevel) ?? null,
      newLevel: (log.newLevel as PermissionLevel) ?? null,
      createdAt: log.createdAt.toISOString(),
      actor: { name: shownActor?.name ?? null, email: shownActor?.email ?? "unknown" },
      subject,
      ...(closed ? { closed: true as const } : {}),
    });
  }

  return { data: { items, meta: { page, pageSize: limit, total } } };
}
