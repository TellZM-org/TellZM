import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import type {
  CreateProcessTemplateInput,
  UpdateProcessTemplateInput,
} from "@axon/shared-types";
import { assertCanCreate } from "../../edition/entitlements.js";
import { hasCapability } from "../permission-resolver.service.js";
import { canEditProcessTemplate, isWorkspaceAdmin } from "./permissions.js";
import { insertTaskRow } from "../task.service.js";
import { publishTaskChanges, type TaskChange } from "../task-events.js";

async function verifyWorkspaceMember(prisma: PrismaClient, workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
}

/**
 * Whether this person may change, archive or unmark every process of the workspace: the right to
 * manage processes or a workspace admin. Otherwise only the processes of their owner teams
 * (the rule of updateTemplate and deleteTemplate). A guest never may.
 */
async function mayChangeAllProcesses(
  prisma: PrismaClient,
  member: { role: string },
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  if (member.role === "GUEST") return false;
  return (
    (await hasCapability(prisma, userId, workspaceId, "manage_processes")) ||
    (await isWorkspaceAdmin(prisma, workspaceId, userId))
  );
}

async function verifyResponsibleInTeam(prisma: PrismaClient, teamId: string, userId: string) {
  const tm = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId } },
  });
  return tm !== null;
}

const TEMPLATE_INCLUDE = {
  project: { select: { id: true, name: true, slug: true } },
  ownerTeam: { select: { id: true, name: true, color: true } },
  responsibleUser: { select: { id: true, name: true, email: true, avatarUrl: true } },
} satisfies Prisma.ProcessTemplateInclude;

export async function createTemplate(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: CreateProcessTemplateInput,
) {
  const member = await verifyWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };
  if (member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };
  // Marking a project as a process needs the "manage processes" right, for every way in.
  if (!(await hasCapability(prisma, userId, workspaceId, "manage_processes"))) {
    return { error: "FORBIDDEN" as const, message: "Your role does not let you change processes" };
  }

  // Verify project belongs to this workspace
  const project = await prisma.project.findUnique({
    where: { id: data.projectId },
    select: { id: true, workspaceId: true, processTemplateId: true },
  });
  if (!project || project.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Project not found in workspace" };
  }
  if (project.processTemplateId) {
    return { error: "CONFLICT" as const, message: "Project is already a process template" };
  }

  // Verify owner team belongs to workspace
  const team = await prisma.team.findUnique({
    where: { id: data.ownerTeamId },
    select: { id: true, workspaceId: true },
  });
  if (!team || team.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Team not found in workspace" };
  }

  // Verify responsible user is in the owner team
  const inTeam = await verifyResponsibleInTeam(prisma, data.ownerTeamId, data.responsibleUserId);
  if (!inTeam) {
    return {
      error: "VALIDATION_ERROR" as const,
      message: "Responsible user must be a member of the owner team",
    };
  }

  const template = await prisma.$transaction(async (tx) => {
    const created = await tx.processTemplate.create({
      data: {
        workspaceId,
        projectId: data.projectId,
        cadence: data.cadence,
        cadenceFreeText: data.cadenceFreeText,
        ownerTeamId: data.ownerTeamId,
        responsibleUserId: data.responsibleUserId,
        slaHours: data.slaHours,
      },
      include: TEMPLATE_INCLUDE,
    });

    // Link the project back to its template (so the template's own project counts as instance #1)
    await tx.project.update({
      where: { id: data.projectId },
      data: { processTemplateId: created.id },
    });

    // Seed owner history with the initial assignment
    await tx.processOwnerHistory.createMany({
      data: [
        {
          processTemplateId: created.id,
          field: "TEAM",
          oldTeamId: null,
          newTeamId: data.ownerTeamId,
          changedById: userId,
        },
        {
          processTemplateId: created.id,
          field: "RESPONSIBLE",
          oldUserId: null,
          newUserId: data.responsibleUserId,
          changedById: userId,
        },
      ],
    });

    return created;
  });

  return { data: template };
}

export async function getTemplate(prisma: PrismaClient, id: string, userId: string) {
  const template = await prisma.processTemplate.findUnique({
    where: { id },
    include: TEMPLATE_INCLUDE,
  });
  if (!template) return { error: "NOT_FOUND" as const, message: "Process template not found" };

  const member = await verifyWorkspaceMember(prisma, template.workspaceId, userId);
  if (!member) return { error: "NOT_FOUND" as const, message: "Process template not found" };

  const mayChange =
    (await mayChangeAllProcesses(prisma, member, template.workspaceId, userId)) ||
    (member.role !== "GUEST" &&
      !!(await prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId: template.ownerTeamId, userId } },
        select: { teamId: true },
      })));
  return { data: { ...template, mayChange } };
}

export async function listTemplates(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  filters: {
    archived?: boolean;
    teamId?: string;
    cadence?: string;
    sort?: "name" | "updatedAt" | "createdAt";
    order?: "asc" | "desc";
  } = {},
) {
  const member = await verifyWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  const where: Prisma.ProcessTemplateWhereInput = {
    workspaceId,
    archivedAt: filters.archived ? { not: null } : null,
  };
  if (filters.teamId) where.ownerTeamId = filters.teamId;
  if (filters.cadence) where.cadence = filters.cadence as Prisma.ProcessTemplateWhereInput["cadence"];

  const orderBy: Prisma.ProcessTemplateOrderByWithRelationInput =
    filters.sort === "name"
      ? { project: { name: filters.order ?? "asc" } }
      : filters.sort === "createdAt"
        ? { createdAt: filters.order ?? "desc" }
        : { updatedAt: filters.order ?? "desc" };

  const rows = await prisma.processTemplate.findMany({
    where,
    include: TEMPLATE_INCLUDE,
    orderBy,
  });

  // Whether this person may change or unmark each process: the rule of updateTemplate and
  // deleteTemplate (the right to manage processes, a workspace admin, or the owner team), so the
  // screen offers only what the server allows. A guest never may.
  const mayChangeAll = await mayChangeAllProcesses(prisma, member, workspaceId, userId);
  const myTeamIds = mayChangeAll || member.role === "GUEST"
    ? new Set<string>()
    : new Set(
        (await prisma.teamMember.findMany({
          where: { userId, team: { workspaceId } },
          select: { teamId: true },
        })).map((t) => t.teamId),
      );

  // Compute health % per template (% of tasks with at least one form of guidance)
  // Done in a single query per template to keep this simple. For large workspaces,
  // a follow-up commit could fold this into a single grouped raw SQL query.
  const enriched = await Promise.all(
    rows.map(async (row) => {
      const taskCounts = await prisma.task.groupBy({
        by: ["projectId"],
        where: {
          OR: [
            { projectId: row.projectId },
            { project: { processTemplateId: row.id } },
          ],
          deletedAt: null,
        },
        _count: { id: true },
      });
      const totalTasks = taskCounts.reduce((s, t) => s + t._count.id, 0);

      const tasksWithGuidance = await prisma.task.count({
        where: {
          OR: [
            { projectId: row.projectId },
            { project: { processTemplateId: row.id } },
          ],
          deletedAt: null,
          AND: {
            OR: [
              { processGuidance: { not: Prisma.DbNull } },
              { checklistItems: { some: {} } },
            ],
          },
        },
      });

      // Active instances = projects (template's own + clones) where processCompletedAt is null
      const activeInstanceCount = await prisma.project.count({
        where: {
          OR: [{ id: row.projectId }, { processTemplateId: row.id }],
          processCompletedAt: null,
          archivedAt: null,
        },
      });

      // Overdue = active instances where (now - createdAt) hours > slaHours
      const slaCutoff = new Date(Date.now() - row.slaHours * 60 * 60 * 1000);
      const overdueInstanceCount = await prisma.project.count({
        where: {
          OR: [{ id: row.projectId }, { processTemplateId: row.id }],
          processCompletedAt: null,
          archivedAt: null,
          createdAt: { lt: slaCutoff },
        },
      });

      // Errors logged in the last 30 days
      const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const errorsLast30 = await prisma.processErrorLog.count({
        where: { processTemplateId: row.id, createdAt: { gte: since30 } },
      });
      const errorRate30d = totalTasks > 0 ? errorsLast30 / totalTasks : 0;

      const healthPct = totalTasks > 0 ? Math.round((tasksWithGuidance / totalTasks) * 100) : 0;

      return {
        ...row,
        mayChange: mayChangeAll || myTeamIds.has(row.ownerTeamId),
        healthPct,
        errorRate30d,
        activeInstanceCount,
        overdueInstanceCount,
        totalTasks,
      };
    }),
  );

  return { data: enriched };
}

export async function updateTemplate(
  prisma: PrismaClient,
  id: string,
  userId: string,
  data: UpdateProcessTemplateInput,
) {
  const existing = await prisma.processTemplate.findUnique({
    where: { id },
    select: { id: true, workspaceId: true, ownerTeamId: true, responsibleUserId: true },
  });
  if (!existing) return { error: "NOT_FOUND" as const, message: "Process template not found" };

  const member = await verifyWorkspaceMember(prisma, existing.workspaceId, userId);
  if (!member) return { error: "NOT_FOUND" as const, message: "Process template not found" };
  if (member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };
  // Changing or unmarking a process: the "manage processes" right, or a workspace admin or a member of
  // the process's owner team (canEditProcessTemplate), for every way in.
  if (
    !(await hasCapability(prisma, userId, existing.workspaceId, "manage_processes")) &&
    !(await canEditProcessTemplate(prisma, id, userId))
  ) {
    return { error: "FORBIDDEN" as const, message: "Your role does not let you change processes" };
  }

  // If responsible user is changing, verify they belong to the (possibly also new) owner team
  const targetTeamId = data.ownerTeamId ?? existing.ownerTeamId;
  if (data.responsibleUserId && data.responsibleUserId !== existing.responsibleUserId) {
    const inTeam = await verifyResponsibleInTeam(prisma, targetTeamId, data.responsibleUserId);
    if (!inTeam) {
      return {
        error: "VALIDATION_ERROR" as const,
        message: "Responsible user must be a member of the owner team",
      };
    }
  }
  if (data.ownerTeamId && data.ownerTeamId !== existing.ownerTeamId) {
    const newResponsibleId = data.responsibleUserId ?? existing.responsibleUserId;
    const inTeam = await verifyResponsibleInTeam(prisma, data.ownerTeamId, newResponsibleId);
    if (!inTeam) {
      return {
        error: "VALIDATION_ERROR" as const,
        message: "Current responsible user is not a member of the new owner team — set responsible user too",
      };
    }
  }

  // Validate Company assignment (feature: companies). assertCanAssignTo
  // rejects assignment to a Company without an active grant.
  if ("assignedToCompanyId" in data && data.assignedToCompanyId !== undefined) {
    const { assertCanAssignTo, AssignmentNotAuthorizedError } = await import(
      "../asset-assignment.service.js"
    );
    try {
      await assertCanAssignTo(prisma, existing.workspaceId, data.assignedToCompanyId);
    } catch (err) {
      if (err instanceof AssignmentNotAuthorizedError) {
        return { error: "FORBIDDEN" as const, message: err.message };
      }
      throw err;
    }
  }

  const updateData: Prisma.ProcessTemplateUpdateInput = {};
  if (data.cadence !== undefined) updateData.cadence = data.cadence;
  if (data.cadenceFreeText !== undefined) updateData.cadenceFreeText = data.cadenceFreeText;
  if (data.slaHours !== undefined) updateData.slaHours = data.slaHours;
  if (data.archivedAt !== undefined) {
    updateData.archivedAt = data.archivedAt === null ? null : new Date(data.archivedAt);
  }
  if (data.ownerTeamId !== undefined) updateData.ownerTeam = { connect: { id: data.ownerTeamId } };
  if (data.responsibleUserId !== undefined)
    updateData.responsibleUser = { connect: { id: data.responsibleUserId } };
  if ("assignedToCompanyId" in data && data.assignedToCompanyId !== undefined) {
    updateData.assignedToCompany = data.assignedToCompanyId
      ? { connect: { id: data.assignedToCompanyId } }
      : { disconnect: true };
  }

  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.processTemplate.update({
      where: { id },
      data: updateData,
      include: TEMPLATE_INCLUDE,
    });

    if (data.ownerTeamId && data.ownerTeamId !== existing.ownerTeamId) {
      await tx.processOwnerHistory.create({
        data: {
          processTemplateId: id,
          field: "TEAM",
          oldTeamId: existing.ownerTeamId,
          newTeamId: data.ownerTeamId,
          changedById: userId,
        },
      });
    }
    if (data.responsibleUserId && data.responsibleUserId !== existing.responsibleUserId) {
      await tx.processOwnerHistory.create({
        data: {
          processTemplateId: id,
          field: "RESPONSIBLE",
          oldUserId: existing.responsibleUserId,
          newUserId: data.responsibleUserId,
          changedById: userId,
        },
      });
    }

    return next;
  });

  return { data: updated };
}

export async function deleteTemplate(prisma: PrismaClient, id: string, userId: string) {
  const existing = await prisma.processTemplate.findUnique({
    where: { id },
    select: { id: true, workspaceId: true, projectId: true },
  });
  if (!existing) return { error: "NOT_FOUND" as const, message: "Process template not found" };

  const member = await verifyWorkspaceMember(prisma, existing.workspaceId, userId);
  if (!member) return { error: "NOT_FOUND" as const, message: "Process template not found" };
  if (member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };
  // Changing or unmarking a process: the "manage processes" right, or a workspace admin or a member of
  // the process's owner team (canEditProcessTemplate), for every way in.
  if (
    !(await hasCapability(prisma, userId, existing.workspaceId, "manage_processes")) &&
    !(await canEditProcessTemplate(prisma, id, userId))
  ) {
    return { error: "FORBIDDEN" as const, message: "Your role does not let you change processes" };
  }

  // Unlink the template's own project before deletion (so the project survives)
  await prisma.$transaction([
    prisma.project.update({
      where: { id: existing.projectId },
      data: { processTemplateId: null },
    }),
    // Set processTemplateId to null on cloned instances too — they keep their guidance,
    // they just lose the link back to the template. Allowed by SetNull on the FK.
    prisma.project.updateMany({
      where: { processTemplateId: id },
      data: { processTemplateId: null },
    }),
    prisma.processTemplate.delete({ where: { id } }),
  ]);

  return { data: { deleted: true } };
}

export async function listOwnerHistory(prisma: PrismaClient, id: string, userId: string) {
  const template = await prisma.processTemplate.findUnique({
    where: { id },
    select: { id: true, workspaceId: true },
  });
  if (!template) return { error: "NOT_FOUND" as const, message: "Process template not found" };

  const member = await verifyWorkspaceMember(prisma, template.workspaceId, userId);
  if (!member) return { error: "NOT_FOUND" as const, message: "Process template not found" };

  // Pull rows ordered chronologically. We hand-resolve the team/user names
  // for the prev/next sides because the FK is non-relational (oldTeamId/newTeamId
  // are nullable strings, not Prisma relations).
  const rows = await prisma.processOwnerHistory.findMany({
    where: { processTemplateId: id },
    orderBy: { changedAt: "desc" },
    include: {
      changedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
    },
  });

  const teamIds = new Set<string>();
  const userIds = new Set<string>();
  for (const row of rows) {
    if (row.oldTeamId) teamIds.add(row.oldTeamId);
    if (row.newTeamId) teamIds.add(row.newTeamId);
    if (row.oldUserId) userIds.add(row.oldUserId);
    if (row.newUserId) userIds.add(row.newUserId);
  }

  const [teams, users] = await Promise.all([
    teamIds.size > 0
      ? prisma.team.findMany({
          where: { id: { in: Array.from(teamIds) } },
          select: { id: true, name: true, color: true },
        })
      : Promise.resolve([]),
    userIds.size > 0
      ? prisma.user.findMany({
          where: { id: { in: Array.from(userIds) } },
          select: { id: true, name: true, email: true, avatarUrl: true },
        })
      : Promise.resolve([]),
  ]);
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const userById = new Map(users.map((u) => [u.id, u]));

  return {
    data: rows.map((r) => ({
      id: r.id,
      field: r.field,
      oldTeam: r.oldTeamId ? teamById.get(r.oldTeamId) ?? null : null,
      newTeam: r.newTeamId ? teamById.get(r.newTeamId) ?? null : null,
      oldUser: r.oldUserId ? userById.get(r.oldUserId) ?? null : null,
      newUser: r.newUserId ? userById.get(r.newUserId) ?? null : null,
      changedBy: r.changedBy,
      changedAt: r.changedAt,
    })),
  };
}

export async function cloneTemplate(
  prisma: PrismaClient,
  id: string,
  userId: string,
  name?: string,
) {
  const template = await prisma.processTemplate.findUnique({
    where: { id },
    include: {
      project: {
        include: {
          sections: { orderBy: { sortOrder: "asc" } },
          tasks: {
            include: { checklistItems: { orderBy: { sortOrder: "asc" } } },
            orderBy: { sortOrder: "asc" },
          },
        },
      },
    },
  });
  if (!template) return { error: "NOT_FOUND" as const, message: "Process template not found" };

  const member = await verifyWorkspaceMember(prisma, template.workspaceId, userId);
  if (!member) return { error: "NOT_FOUND" as const, message: "Process template not found" };
  if (member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  const gate = await assertCanCreate(prisma, { workspaceId: template.workspaceId }, "project", { actorUserId: userId });
  if (!gate.ok) return gate.error;

  const sourceProject = template.project;
  const cloneName = name ?? `${sourceProject.name} — ${new Date().toISOString().slice(0, 10)}`;

  // Generate a unique slug — append timestamp to avoid the slug-collision case
  const baseSlug = `${sourceProject.slug}-${Date.now().toString(36)}`;

  // Tasks created in the transaction are published after it commits (a rollback publishes nothing).
  const taskChanges: TaskChange[] = [];
  const cloned = await prisma.$transaction(async (tx) => {
    const newProject = await tx.project.create({
      data: {
        workspaceId: template.workspaceId,
        name: cloneName,
        slug: baseSlug,
        description: sourceProject.description,
        color: sourceProject.color,
        icon: sourceProject.icon,
        defaultView: sourceProject.defaultView,
        processTemplateId: template.id,
        // Inherit the source project's PMO document so the cloned template
        // starts with the same charter / scope / deliverables structure.
        documentSections: (sourceProject.documentSections ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        members: {
          create: { userId, role: "OWNER" },
        },
      },
    });

    // Map oldSectionId → newSectionId so cloned tasks retain their section pointers
    const sectionMap = new Map<string, string>();
    for (const section of sourceProject.sections) {
      const newSection = await tx.section.create({
        data: {
          projectId: newProject.id,
          name: section.name,
          color: section.color,
          sortOrder: section.sortOrder,
          isCollapsed: section.isCollapsed,
          parentSectionId: null,
        },
      });
      sectionMap.set(section.id, newSection.id);
    }

    // Clone tasks (top-level only — subtask cloning is deferred)
    for (const task of sourceProject.tasks) {
      if (task.parentTaskId) continue; // skip subtasks for v1
      const newSectionId = task.sectionId ? sectionMap.get(task.sectionId) : null;
      taskChanges.push(
        await insertTaskRow(
          tx,
          {
            projectId: newProject.id,
            workspaceId: template.workspaceId,
            sectionId: newSectionId ?? undefined,
            title: task.title,
            description: task.description ?? undefined,
            status: "todo",
            priority: task.priority,
            creatorId: userId,
            dueDate: null,
            startDate: null,
            sortOrder: task.sortOrder,
            globalSortOrder: task.globalSortOrder,
            estimateMinutes: task.estimateMinutes,
            processGuidance: (task.processGuidance ?? Prisma.JsonNull) as Prisma.InputJsonValue,
            checklistItems: {
              create: task.checklistItems.map((ci) => ({
                title: ci.title,
                sortOrder: ci.sortOrder,
                isRecurring: ci.isRecurring,
                dueDate: ci.dueDate,
                assigneeId: ci.assigneeId,
                mandatory: ci.mandatory,
                conditionalRule: (ci.conditionalRule ?? Prisma.JsonNull) as Prisma.InputJsonValue,
              })),
            },
          },
          userId,
        ),
      );
    }

    return newProject;
  });

  await publishTaskChanges(prisma, taskChanges);

  return { data: { projectId: cloned.id, name: cloned.name, slug: cloned.slug } };
}
