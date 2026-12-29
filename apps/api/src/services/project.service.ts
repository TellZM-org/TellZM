import type { MemberRole, PrismaClient, Prisma } from "@prisma/client";
import type { CreateProjectInput, UpdateProjectInput } from "@axon/shared-types";
import { generateUniqueProjectSlug } from "../lib/slug.js";
import { assertCanCreate } from "../edition/entitlements.js";
import type { WorkspaceResolver, BelongsFn } from "../lib/workspace-guard.js";
import { hasCapability } from "./permission-resolver.service.js";
import { randomUUID } from "node:crypto";
import { publishWorkflowEvents } from "./workflow/events.js";
import { spaceRoleRefusal } from "./space/space-permissions.service.js";
import { asMissing, getProjectAccess, openProject, projectWhere } from "./project-access/index.js";
import { nameOfRun, RUN_NAME_TEMPLATE } from "./form-process/run-projects.js";
import { createProjectWithOwner, refuseNewProject } from "./project-create.js";
import { refuseForeignTeam } from "./team.service.js";
import { publishProjectsCreated, publishProjectUpdated } from "./project-events.js";
import { getVisiblePeople, seesPerson, withoutAddress } from "./visible-people.service.js";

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

export async function createProject(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: CreateProjectInput & { teamId?: string },
) {
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };
  if (member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };
  const mayNot = await refuseNewProject(prisma, workspaceId, userId);
  if (mayNot) return mayNot;

  const foreignTeam = await refuseForeignTeam(prisma, workspaceId, data.teamId);
  if (foreignTeam) return foreignTeam;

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

  const project = await createProjectWithOwner(prisma, userId, {
    workspaceId,
    name: data.name,
    slug,
    description: data.description,
    color: data.color,
    icon: data.icon,
    defaultView: data.defaultView ?? "BOARD",
    templateId: data.templateId,
    spaceId,
    teamId: data.teamId,
  });

  await publishProjectsCreated(prisma, workspaceId, [project.id]);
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

// Feature #6 — list projects linked to a space (excludes archived/deleted), as far as they are open to the person.
export async function listSpaceProjects(
  prisma: PrismaClient,
  spaceId: string,
  workspaceId: string,
  userId: string,
) {
  const access = await getProjectAccess(prisma, userId, workspaceId);
  const projects = await prisma.project.findMany({
    where: projectWhere(access, { spaceId, archivedAt: null }),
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
  userId: string,
) {
  const missing = { error: "NOT_FOUND" as const, message: "Project not found in this workspace" };
  const opened = await openProject(prisma, projectId, userId, "edit_projects");
  if ("error" in opened) return asMissing(opened, missing.message);
  if (opened.project.workspaceId !== workspaceId) return missing;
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
  publishProjectUpdated(updated, { spaceId });
  return { data: updated };
}

export async function getProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await openProject(prisma, projectId, userId, "read");
  if ("error" in access) return null;

  const project = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null },
    include: {
      _count: {
        select: {
          sections: true,
          tasks: true,
          members: { where: { userId, role: { in: ["OWNER", "ADMIN"] } } },
        },
      },
      // Cross-type chain origin: when this project was spawned by a form-process
      // instance's clone_project_process action, expose the back-link so the UI
      // can show "Spawned from: <FormProcessTemplate name> · <master record name>".
      sourceFormProcessInstance: {
        select: {
          id: true,
          templateId: true,
          masterRecordId: true,
          workspaceId: true,
          nodeStates: true,
          template: { select: RUN_NAME_TEMPLATE },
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

  // The name of the run can contain the name of another project, one that is closed to this person.
  const origin = project.sourceFormProcessInstance;
  const accesses = origin ? [await getProjectAccess(prisma, userId, project.workspaceId)] : [];
  const sourceFormProcessInstance = origin && {
    id: origin.id,
    templateId: origin.templateId,
    masterRecordId: origin.masterRecordId,
    template: { name: origin.template.name },
    masterRecord: origin.masterRecord && { sourceEntityName: nameOfRun(accesses, origin, origin.template.name) },
    workspace: origin.workspace,
  };
  const { members: ownRoles, ...counts } = project._count;
  const { role } = access.member;
  return {
    ...project,
    _count: counts,
    // The owner of the workspace, and owners and admins of this project, manage its members without the right `manage_members`.
    managesMembersAsAdmin: role === "OWNER" || (role !== "GUEST" && ownRoles > 0),
    sourceFormProcessInstance,
    forecastDueDate: forecast._max.dueDate ?? null,
  };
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
  const where: Prisma.ProjectWhereInput = { archivedAt: null };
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

  const access = await getProjectAccess(prisma, userId, workspaceId);
  const projects = await prisma.project.findMany({
    where: projectWhere(access, where),
    orderBy: { sortOrder: "asc" },
    take,
    include: { _count: { select: { sections: true, tasks: true } } },
  });

  const canManageMembers = await whereManagesMembers(prisma, workspaceId, userId, member.role);
  return { data: projects.map((project) => ({ ...project, canManageMembers: canManageMembers(project.id) })) };
}

export async function updateProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  data: UpdateProjectInput & { teamId?: string | null },
) {
  const access = await openProject(prisma, projectId, userId, "edit_projects");
  if ("error" in access) return access;
  const foreignTeam = await refuseForeignTeam(prisma, access.project.workspaceId, data.teamId);
  if (foreignTeam) return foreignTeam;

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

  const changed = Object.keys(updateData) as (keyof typeof project)[];
  publishProjectUpdated(project, Object.fromEntries(changed.map((key) => [key, project[key]])));
  return { data: project };
}

export async function deleteProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await openProject(prisma, projectId, userId, "delete_projects");
  if ("error" in access) return access;

  const { cascadeSoftDelete } = await import("./soft-delete.service.js");
  return cascadeSoftDelete(prisma, "Project", projectId, userId);
}

export async function duplicateProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await openProject(prisma, projectId, userId, "take_part");
  if ("error" in access) return access;
  const mayNot = await refuseNewProject(prisma, access.project.workspaceId, userId);
  if (mayNot) return mayNot;

  const original = await prisma.project.findUnique({
    where: { id: projectId },
    include: { sections: { orderBy: { sortOrder: "asc" } } },
  });
  if (!original) return { error: "NOT_FOUND" as const, message: "Project not found" };

  const gate = await assertCanCreate(prisma, { workspaceId: original.workspaceId }, "project", { actorUserId: userId });
  if (!gate.ok) return gate.error;

  const newName = `${original.name} (copy)`;
  const newSlug = await generateUniqueProjectSlug(prisma, newName);
  const newProject = await createProjectWithOwner(prisma, userId, {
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
  });

  await publishProjectsCreated(prisma, newProject.workspaceId, [newProject.id]);
  return { data: newProject };
}

/** The members of a project with their names. `canManageProjectMembers` says who may change them. */
export async function listProjectMembers(prisma: PrismaClient, projectId: string, userId: string) {
  const access = await openProject(prisma, projectId, userId, "read");
  if ("error" in access) return access;
  const members = await prisma.projectMember.findMany({ where: { projectId } });
  const users = await prisma.user.findMany({
    where: { id: { in: members.map((member) => member.userId) } },
    select: { id: true, name: true, email: true, avatarUrl: true },
  });
  const visible = await getVisiblePeople(prisma, userId, access.project.workspaceId);
  const byId = new Map(users.map((user) => [user.id, withoutAddress(visible, user)]));
  return {
    data: members.filter((member) => seesPerson(visible, member.userId)).map((member) => ({
      id: member.id,
      userId: member.userId,
      role: member.role,
      user: byId.get(member.userId) ?? { id: member.userId, name: null, email: "", avatarUrl: null },
    })),
  };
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
 * decision 2026-12-11): the owner of the workspace, a holder of the
 * `manage_members` capability, or a person whose own role on this project is
 * OWNER or ADMIN. Plain workspace membership is not enough. The caller's
 * membership of the project's workspace is the floor and is checked here too,
 * so the function is safe to call without a guard in front of it. Nobody manages
 * a project that is closed to them (spec 086).
 */
export async function canManageProjectMembers(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const access = await openProject(prisma, projectId, userId, "take_part");
  if ("error" in access) return false;
  const { project, member } = access;
  return (await whereManagesMembers(prisma, project.workspaceId, userId, member.role))(projectId);
}

/** The same rule for many projects at once: the answer counts for projects that are open to the person. */
async function whereManagesMembers(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  type: MemberRole,
): Promise<(projectId: string) => boolean> {
  if (type === "GUEST") return () => false;
  if (type === "OWNER") return () => true;
  if (await hasCapability(prisma, userId, workspaceId, "manage_members")) return () => true;
  const own = await prisma.projectMember.findMany({
    where: { userId, role: { in: ["OWNER", "ADMIN"] }, project: { workspaceId } },
    select: { projectId: true },
  });
  const ids = new Set(own.map(({ projectId }) => projectId));
  return (projectId) => ids.has(projectId);
}

/** May the person add members to every one of these projects of the workspace? */
export async function managesMembersOfAll(
  prisma: PrismaClient,
  workspaceId: string,
  projectIds: string[],
  userId: string,
): Promise<boolean> {
  if (projectIds.length === 0) return true;
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return false;
  const access = await getProjectAccess(prisma, userId, workspaceId);
  const open = await prisma.project.count({ where: projectWhere(access, { id: { in: projectIds } }) });
  return open === projectIds.length && projectIds.every(await whereManagesMembers(prisma, workspaceId, userId, member.role));
}
