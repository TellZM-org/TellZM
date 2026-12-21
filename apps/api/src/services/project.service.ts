import type { PrismaClient, Prisma } from "@prisma/client";
import type { CreateProjectInput, UpdateProjectInput } from "@axon/shared-types";
import { generateUniqueProjectSlug } from "../lib/slug.js";
import { assertCanCreate } from "../edition/entitlements.js";
import type { WorkspaceResolver, BelongsFn } from "../lib/workspace-guard.js";
import { hasCapability } from "./permission-resolver.service.js";
import { randomUUID } from "node:crypto";
import { publishWorkflowEvents } from "./workflow/events.js";
import { spaceRoleRefusal } from "./space/space-permissions.service.js";

// ─── Project statuses (spec 080, R14) ─────────────────────────

/** The five standard task statuses, in board order. */
export const STANDARD_TASK_STATUSES: readonly { value: string; label: string }[] = [
  { value: "todo", label: "To do" },
  { value: "in_progress", label: "In progress" },
  { value: "in_review", label: "In review" },
  { value: "done", label: "Done" },
  { value: "cancelled", label: "Cancelled" },
];

export type ProjectStatusOption = {
  value: string;
  label: string;
  standard: boolean;
  taskCount: number;
};

/**
 * The statuses a project's tasks can take: the standard five, then every other
 * value used on the project's non-deleted tasks (sorted by value), each with the
 * number of tasks that hold it. Takes a transaction client so a save can check its
 * status values inside the same transaction.
 */
export async function listProjectStatuses(
  db: Prisma.TransactionClient,
  projectId: string,
): Promise<ProjectStatusOption[]> {
  const grouped = await db.task.groupBy({
    by: ["status"],
    where: { projectId, deletedAt: null },
    _count: { _all: true },
  });
  const counts = new Map(grouped.map((row) => [row.status, row._count._all]));
  const standardValues = new Set(STANDARD_TASK_STATUSES.map((s) => s.value));
  const standard: ProjectStatusOption[] = STANDARD_TASK_STATUSES.map((s) => ({
    value: s.value,
    label: s.label,
    standard: true,
    taskCount: counts.get(s.value) ?? 0,
  }));
  const other: ProjectStatusOption[] = grouped
    .filter((row) => !standardValues.has(row.status))
    .map((row) => ({ value: row.status, label: row.status, standard: false, taskCount: row._count._all }))
    .sort((a, b) => a.value.localeCompare(b.value));
  return [...standard, ...other];
}

async function verifyWorkspaceMembership(prisma: PrismaClient, workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
}

async function verifyProjectAccess(prisma: PrismaClient, projectId: string, userId: string) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, workspaceId: true },
  });
  if (!project) return null;

  const member = await verifyWorkspaceMembership(prisma, project.workspaceId, userId);
  if (!member) return null;

  return { project, member };
}

export async function createProject(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: CreateProjectInput,
) {
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };
  if (member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  const gate = await assertCanCreate(prisma, { workspaceId }, "project", { actorUserId: userId });
  if (!gate.ok) return gate.error;

  const slug = await generateUniqueProjectSlug(prisma, data.name);

  // Feature #6 — validate an optional owning space belongs to this workspace.
  let spaceId: string | undefined;
  if (data.spaceId) {
    const space = await prisma.space.findFirst({
      where: { id: data.spaceId, workspaceId, deletedAt: null },
      select: { id: true, tableId: true },
    });
    if (!space) return { error: "NOT_FOUND" as const, message: "Space not found in this workspace" };
    // The same right as linking an existing project to the space.
    const refusal = await spaceRoleRefusal(prisma, space, userId, { kind: "structure" });
    if (refusal) return { error: "FORBIDDEN" as const, message: refusal };
    spaceId = space.id;
  }

  const project = await prisma.project.create({
    data: {
      workspaceId,
      name: data.name,
      slug,
      description: data.description,
      color: data.color,
      icon: data.icon,
      defaultView: data.defaultView ?? "BOARD",
      templateId: data.templateId,
      spaceId,
      members: {
        create: { userId, role: "OWNER" },
      },
    },
    include: { _count: { select: { sections: true, tasks: true } } },
  });

  // project.created (spec 080, T116): the project is committed. The project is its own project scope.
  await publishWorkflowEvents(prisma, [{
    eventId: randomUUID(),
    type: "project.created",
    workspaceId,
    projectId: project.id,
    actorId: userId,
    item: { kind: "project", id: project.id },
    data: {},
  }]);

  return { data: project };
}

// Feature #6 — list projects linked to a space (excludes archived/deleted).
export async function listSpaceProjects(
  prisma: PrismaClient,
  spaceId: string,
  workspaceId: string,
) {
  const projects = await prisma.project.findMany({
    where: { spaceId, workspaceId, archivedAt: null, deletedAt: null },
    orderBy: { sortOrder: "asc" },
    include: { _count: { select: { sections: true, tasks: true } } },
  });
  return { data: projects };
}

// Feature #6 — link / unlink an existing project to a space.
export async function setProjectSpace(
  prisma: PrismaClient,
  projectId: string,
  workspaceId: string,
  spaceId: string | null,
) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!project) return { error: "NOT_FOUND" as const, message: "Project not found in this workspace" };
  // The project is proven to be this workspace's; the SPACE must be too. Without
  // this a caller could attach its own project to another tenant's space, which
  // then owns it (and lists it) there.
  if (spaceId !== null) {
    const space = await prisma.space.findFirst({
      where: { id: spaceId, workspaceId, deletedAt: null },
      select: { id: true },
    });
    if (!space) return { error: "NOT_FOUND" as const, message: "Space not found in this workspace" };
  }
  const updated = await prisma.project.update({ where: { id: projectId }, data: { spaceId } });
  return { data: updated };
}

export async function getProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await verifyProjectAccess(prisma, projectId, userId);
  if (!access) return null;

  const project = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null },
    include: {
      _count: { select: { sections: true, tasks: true } },
      // Cross-type chain origin: when this project was spawned by a form-process
      // instance's clone_project_process action, expose the back-link so the UI
      // can show "Spawned from: <FormProcessTemplate name> · <master record name>".
      sourceFormProcessInstance: {
        select: {
          id: true,
          templateId: true,
          masterRecordId: true,
          template: { select: { name: true } },
          masterRecord: { select: { sourceEntityName: true } },
          workspace: { select: { slug: true } },
        },
      },
    },
  });
  if (!project) return null;

  // Forecast due date — the latest dueDate across all non-deleted tasks in
  // this project. NULL when there are no dated tasks. Returned as a
  // computed field so the UI can compare it against the user-set deadline
  // without an extra round-trip.
  const forecast = await prisma.task.aggregate({
    where: { projectId, deletedAt: null, dueDate: { not: null } },
    _max: { dueDate: true },
  });

  return { ...project, forecastDueDate: forecast._max.dueDate ?? null };
}

export async function listProjects(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  options: { includeProcess?: boolean; memberId?: string; search?: string; limit?: number } = {},
) {
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  // Process projects (spawned by a process template or instance) are managed
  // from the Process page — exclude them from the generic Projects view by
  // default so the list isn't crowded with run-time process artefacts.
  // Pass `includeProcess: true` to opt in (e.g. from a "Show process projects" toggle).
  const where: Prisma.ProjectWhereInput = {
    workspaceId,
    archivedAt: null,
    deletedAt: null,
  };
  if (!options.includeProcess) {
    where.processTemplateId = null;
    where.sourceFormProcessInstanceId = null;
  }
  // Filter to projects the given user is a member of.
  if (options.memberId) {
    where.members = { some: { userId: options.memberId } };
  }
  const search = options.search?.trim();
  if (search) {
    where.name = { contains: search, mode: "insensitive" };
  }

  const take = options.limit ? Math.min(Math.max(options.limit, 1), 50) : undefined;

  const projects = await prisma.project.findMany({
    where,
    orderBy: { sortOrder: "asc" },
    take,
    include: { _count: { select: { sections: true, tasks: true } } },
  });

  return { data: projects };
}

export async function updateProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  data: UpdateProjectInput,
) {
  const access = await verifyProjectAccess(prisma, projectId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Project not found" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  // Validate assignedToCompanyId before writing it. assertCanAssignTo rejects
  // assignment to a Company that isn't the workspace owner or doesn't hold an
  // active CompanyAccessGrant (the grant branch only kicks in after Phase C).
  if ("assignedToCompanyId" in data && data.assignedToCompanyId !== undefined) {
    const { assertCanAssignTo, AssignmentNotAuthorizedError } = await import(
      "./asset-assignment.service.js"
    );
    try {
      await assertCanAssignTo(
        prisma,
        access.project.workspaceId,
        data.assignedToCompanyId,
      );
    } catch (err) {
      if (err instanceof AssignmentNotAuthorizedError) {
        return { error: "FORBIDDEN" as const, message: err.message };
      }
      throw err;
    }
  }

  // Coerce string dates from the API into Date | null for Prisma. `undefined`
  // means "don't touch", explicit `null` clears the column.
  const { startDate, endDate, ...rest } = data as Record<string, unknown>;
  const updateData: Prisma.ProjectUpdateInput = { ...(rest as Prisma.ProjectUpdateInput) };
  if (startDate !== undefined) {
    updateData.startDate = startDate === null ? null : new Date(startDate as string);
  }
  if (endDate !== undefined) {
    updateData.endDate = endDate === null ? null : new Date(endDate as string);
  }

  const project = await prisma.project.update({
    where: { id: projectId },
    data: updateData,
    include: { _count: { select: { sections: true, tasks: true } } },
  });

  return { data: project };
}

export async function deleteProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await verifyProjectAccess(prisma, projectId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Project not found" };
  if (access.member.role !== "OWNER" && access.member.role !== "ADMIN") {
    return { error: "FORBIDDEN" as const, message: "Only owners and admins can delete projects" };
  }

  const { cascadeSoftDelete } = await import("./soft-delete.service.js");
  return cascadeSoftDelete(prisma, "Project", projectId, userId);
}

export async function duplicateProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await verifyProjectAccess(prisma, projectId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Project not found" };
  if (access.member.role !== "OWNER" && access.member.role !== "ADMIN") {
    return { error: "FORBIDDEN" as const, message: "Only owners and admins can duplicate projects" };
  }

  const original = await prisma.project.findUnique({
    where: { id: projectId },
    include: { sections: { orderBy: { sortOrder: "asc" } } },
  });
  if (!original) return { error: "NOT_FOUND" as const, message: "Project not found" };

  const gate = await assertCanCreate(prisma, { workspaceId: original.workspaceId }, "project", { actorUserId: userId });
  if (!gate.ok) return gate.error;

  const newName = `${original.name} (copy)`;
  const newSlug = await generateUniqueProjectSlug(prisma, newName);
  const newProject = await prisma.project.create({
    data: {
      workspaceId: original.workspaceId,
      name: newName,
      slug: newSlug,
      description: original.description,
      color: original.color,
      icon: original.icon,
      defaultView: original.defaultView,
      metadata: original.metadata ?? undefined,
      // Carry the PMO document (charter, scope, deliverables, …) so a
      // duplicate isn't left with the seeded defaults — same intent as
      // sections/tasks: keep the duplicate ready to use.
      documentSections: (original.documentSections ?? undefined) as Prisma.InputJsonValue | undefined,
      sections: {
        create: original.sections.map((s) => ({
          name: s.name,
          color: s.color,
          sortOrder: s.sortOrder,
        })),
      },
      members: {
        create: { userId, role: "OWNER" },
      },
    },
    include: { _count: { select: { sections: true, tasks: true } } },
  });

  return { data: newProject };
}

// ─── workspace-guard helpers (spec 078 §2) ──────────────────────────────────

/**
 * :projectId → Project (direct workspaceId; deletedAt). Used by the
 * project-members routes' workspaceGuard.
 */
export const resolveProject: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.project.findUnique({
    where: { id },
    select: { workspaceId: true, deletedAt: true },
  });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId } : null;
};

/**
 * Belongs-check for the members routes: a :memberId in the URL must name a
 * ProjectMember of the :projectId in the same URL (contract §2 item 4).
 */
export const memberBelongsToProject: BelongsFn = async (prisma, _scope, params) => {
  if (!params.memberId || !params.projectId) return true;
  const member = await prisma.projectMember.findUnique({
    where: { id: params.memberId },
    select: { projectId: true },
  });
  return member?.projectId === params.projectId;
};

/**
 * Who may add, change or remove a project's members (contract §2a, owner
 * decision 2026-12-11): a workspace OWNER or ADMIN, a holder of the
 * `manage_members` capability, or a person whose own role on this project is
 * OWNER or ADMIN. Plain workspace membership is not enough. The caller's
 * membership of the project's workspace is the floor and is checked here too,
 * so the function is safe to call without a guard in front of it.
 */
export async function canManageProjectMembers(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: { workspaceId: true },
  });
  if (!project) return false;

  const membership = await prisma.workspaceMember.findFirst({
    where: {
      workspaceId: project.workspaceId,
      userId,
      isActive: true,
      workspace: { deletedAt: null },
    },
    select: { role: true },
  });
  if (!membership || membership.role === "GUEST") return false;
  if (membership.role === "OWNER" || membership.role === "ADMIN") return true;

  if (await hasCapability(prisma, userId, project.workspaceId, "manage_members")) return true;

  const own = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { role: true },
  });
  return own?.role === "OWNER" || own?.role === "ADMIN";
}
