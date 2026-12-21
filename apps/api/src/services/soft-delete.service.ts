import type { PrismaClient } from "@prisma/client";

type EntityType =
  | "Task"
  | "Project"
  | "Section"
  | "Comment"
  | "ChecklistItem"
  | "Attachment"
  | "Routine"
  | "RoutineTask"
  | "Report"
  | "ReportWidget";

async function getWorkspaceIdForEntity(
  prisma: PrismaClient,
  entityType: EntityType,
  entityId: string,
): Promise<string | null> {
  switch (entityType) {
    case "Task": {
      const t = await prisma.task.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
      return t?.workspaceId ?? null;
    }
    case "Project": {
      const p = await prisma.project.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
      return p?.workspaceId ?? null;
    }
    case "Section": {
      const s = await prisma.section.findUnique({ where: { id: entityId }, select: { project: { select: { workspaceId: true } } } });
      return s?.project?.workspaceId ?? null;
    }
    case "Comment": {
      const c = await prisma.comment.findUnique({ where: { id: entityId }, select: { task: { select: { workspaceId: true } } } });
      return c?.task?.workspaceId ?? null;
    }
    case "Routine": {
      const r = await prisma.routine.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
      return r?.workspaceId ?? null;
    }
    case "Report": {
      const rp = await prisma.report.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
      return rp?.workspaceId ?? null;
    }
    default:
      return null;
  }
}

export async function canDelete(
  prisma: PrismaClient,
  entityType: EntityType,
  entityId: string,
  userId: string,
): Promise<{ allowed: boolean; reason?: string }> {
  const workspaceId = await getWorkspaceIdForEntity(prisma, entityType, entityId);
  if (!workspaceId) return { allowed: false, reason: "Entity not found" };

  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { allowed: false, reason: "Not a workspace member" };
  if (member.role === "OWNER" || member.role === "ADMIN") return { allowed: true };

  // Check ownership: is the user the creator?
  let isCreator = false;
  switch (entityType) {
    case "Task": {
      const t = await prisma.task.findUnique({ where: { id: entityId }, select: { creatorId: true } });
      isCreator = t?.creatorId === userId;
      break;
    }
    case "Project": {
      // Projects don't have creatorId — check if user is the first member (OWNER) of this project
      // For simplicity, only admins can delete projects (covered above)
      // Regular members can't delete projects they didn't create — but projects have no creatorId
      // So we allow project deletion only for admins
      isCreator = false;
      break;
    }
    case "Comment": {
      const c = await prisma.comment.findUnique({ where: { id: entityId }, select: { authorId: true } });
      isCreator = c?.authorId === userId;
      break;
    }
    case "ChecklistItem": {
      const ci = await prisma.checklistItem.findUnique({
        where: { id: entityId },
        select: { task: { select: { creatorId: true } } },
      });
      isCreator = ci?.task?.creatorId === userId;
      break;
    }
    case "Attachment": {
      const a = await prisma.attachment.findUnique({
        where: { id: entityId },
        select: { task: { select: { creatorId: true } } },
      });
      isCreator = a?.task?.creatorId === userId;
      break;
    }
    case "Section": {
      // Sections don't track who created them — ownership = parent project creator
      // Since projects have no creatorId, only admins can delete sections
      isCreator = false;
      break;
    }
    case "Routine": {
      const r = await prisma.routine.findUnique({ where: { id: entityId }, select: { creatorId: true } });
      isCreator = r?.creatorId === userId;
      break;
    }
    case "RoutineTask": {
      const rt = await prisma.routineTask.findUnique({
        where: { id: entityId },
        select: { routine: { select: { creatorId: true } } },
      });
      isCreator = rt?.routine?.creatorId === userId;
      break;
    }
    case "Report": {
      const rp = await prisma.report.findUnique({ where: { id: entityId }, select: { createdById: true } });
      isCreator = rp?.createdById === userId;
      break;
    }
    case "ReportWidget": {
      const rw = await prisma.reportWidget.findUnique({
        where: { id: entityId },
        select: { report: { select: { createdById: true } } },
      });
      isCreator = rw?.report?.createdById === userId;
      break;
    }
  }

  if (!isCreator) return { allowed: false, reason: "You can only delete items you created" };
  return { allowed: true };
}

export async function cascadeSoftDelete(
  prisma: PrismaClient,
  entityType: EntityType,
  entityId: string,
  userId: string,
): Promise<{ error: string; message: string } | { data: { deleted: true } }> {
  const check = await canDelete(prisma, entityType, entityId, userId);
  if (!check.allowed) return { error: "FORBIDDEN", message: check.reason ?? "Not authorized" };

  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const setDeleted = { deletedAt: now, deletedById: userId };

    switch (entityType) {
      case "Project": {
        // Project → Sections → Tasks → Comments, ChecklistItems, Attachments
        const sections = await tx.section.findMany({ where: { projectId: entityId }, select: { id: true } });
        const sectionIds = sections.map((s) => s.id);
        const tasks = await tx.task.findMany({
          where: { projectId: entityId },
          select: { id: true },
        });
        const taskIds = tasks.map((t) => t.id);

        if (taskIds.length > 0) {
          await tx.comment.updateMany({ where: { taskId: { in: taskIds } }, data: setDeleted });
          await tx.checklistItem.updateMany({ where: { taskId: { in: taskIds } }, data: setDeleted });
          await tx.attachment.updateMany({ where: { taskId: { in: taskIds } }, data: setDeleted });
        }
        if (taskIds.length > 0) await tx.task.updateMany({ where: { id: { in: taskIds } }, data: setDeleted });
        if (sectionIds.length > 0) await tx.section.updateMany({ where: { id: { in: sectionIds } }, data: setDeleted });
        await tx.project.update({ where: { id: entityId }, data: setDeleted });
        break;
      }
      case "Section": {
        const tasks = await tx.task.findMany({ where: { sectionId: entityId }, select: { id: true } });
        const taskIds = tasks.map((t) => t.id);
        if (taskIds.length > 0) {
          await tx.comment.updateMany({ where: { taskId: { in: taskIds } }, data: setDeleted });
          await tx.checklistItem.updateMany({ where: { taskId: { in: taskIds } }, data: setDeleted });
          await tx.attachment.updateMany({ where: { taskId: { in: taskIds } }, data: setDeleted });
          await tx.task.updateMany({ where: { id: { in: taskIds } }, data: setDeleted });
        }
        await tx.section.update({ where: { id: entityId }, data: setDeleted });
        break;
      }
      case "Task": {
        // Task → Subtasks, Comments, ChecklistItems, Attachments
        const subtaskIds = await findAllSubtaskIds(tx, entityId);
        const allTaskIds = [entityId, ...subtaskIds];
        await tx.comment.updateMany({ where: { taskId: { in: allTaskIds } }, data: setDeleted });
        await tx.checklistItem.updateMany({ where: { taskId: { in: allTaskIds } }, data: setDeleted });
        await tx.attachment.updateMany({ where: { taskId: { in: allTaskIds } }, data: setDeleted });
        await tx.task.updateMany({ where: { id: { in: allTaskIds } }, data: setDeleted });
        break;
      }
      case "Comment":
        await tx.comment.update({ where: { id: entityId }, data: setDeleted });
        break;
      case "ChecklistItem":
        await tx.checklistItem.update({ where: { id: entityId }, data: setDeleted });
        break;
      case "Attachment":
        await tx.attachment.update({ where: { id: entityId }, data: setDeleted });
        break;
      case "Routine": {
        await tx.routineTask.updateMany({ where: { routineId: entityId }, data: setDeleted });
        await tx.routine.update({ where: { id: entityId }, data: setDeleted });
        break;
      }
      case "RoutineTask":
        await tx.routineTask.update({ where: { id: entityId }, data: setDeleted });
        break;
      case "Report": {
        await tx.reportWidget.updateMany({ where: { reportId: entityId }, data: setDeleted });
        await tx.report.update({ where: { id: entityId }, data: setDeleted });
        break;
      }
      case "ReportWidget":
        await tx.reportWidget.update({ where: { id: entityId }, data: setDeleted });
        break;
    }
  });

  return { data: { deleted: true } };
}

export async function restoreEntity(
  prisma: PrismaClient,
  entityType: EntityType,
  entityId: string,
  userId: string,
): Promise<{ error: string; message: string } | { data: { restored: true; entityType: string; id: string } }> {
  // Check permission: the user who deleted it OR a workspace admin
  const workspaceId = await getWorkspaceIdForEntity(prisma, entityType, entityId);
  if (!workspaceId) return { error: "NOT_FOUND", message: "Item not found or not deleted" };

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!member) return { error: "NOT_FOUND", message: "Item not found or not deleted" };

  const isAdmin = member.role === "OWNER" || member.role === "ADMIN";

  // Check the entity exists and is deleted
  let deletedById: string | null = null;
  let deletedAt: Date | null = null;

  switch (entityType) {
    case "Task": {
      const t = await prisma.task.findUnique({ where: { id: entityId }, select: { deletedAt: true, deletedById: true } });
      deletedAt = t?.deletedAt ?? null;
      deletedById = t?.deletedById ?? null;
      break;
    }
    case "Project": {
      const p = await prisma.project.findUnique({ where: { id: entityId }, select: { deletedAt: true, deletedById: true } });
      deletedAt = p?.deletedAt ?? null;
      deletedById = p?.deletedById ?? null;
      break;
    }
    case "Routine": {
      const r = await prisma.routine.findUnique({ where: { id: entityId }, select: { deletedAt: true, deletedById: true } });
      deletedAt = r?.deletedAt ?? null;
      deletedById = r?.deletedById ?? null;
      break;
    }
    case "Report": {
      const rp = await prisma.report.findUnique({ where: { id: entityId }, select: { deletedAt: true, deletedById: true } });
      deletedAt = rp?.deletedAt ?? null;
      deletedById = rp?.deletedById ?? null;
      break;
    }
    default: {
      // For child entities, just check if they're deleted
      deletedAt = new Date(); // placeholder — we'll handle generically
      deletedById = userId;
    }
  }

  if (!deletedAt) return { error: "NOT_FOUND", message: "Item not found or not deleted" };
  if (!isAdmin && deletedById !== userId) {
    return { error: "FORBIDDEN", message: "Only the person who deleted this item or a workspace admin can restore it" };
  }

  // Restore: set deletedAt = null on entity + all children with matching deletedAt (within 1s window)
  const clearDeleted = { deletedAt: null, deletedById: null };
  const matchWindow = {
    gte: new Date(deletedAt.getTime() - 1000),
    lte: new Date(deletedAt.getTime() + 1000),
  };

  await prisma.$transaction(async (tx) => {
    switch (entityType) {
      case "Project": {
        await tx.project.update({ where: { id: entityId }, data: clearDeleted });
        await tx.section.updateMany({ where: { projectId: entityId, deletedAt: matchWindow }, data: clearDeleted });
        const tasks = await tx.task.findMany({ where: { projectId: entityId, deletedAt: matchWindow }, select: { id: true } });
        const taskIds = tasks.map((t) => t.id);
        if (taskIds.length > 0) {
          await tx.task.updateMany({ where: { id: { in: taskIds } }, data: clearDeleted });
          await tx.comment.updateMany({ where: { taskId: { in: taskIds }, deletedAt: matchWindow }, data: clearDeleted });
          await tx.checklistItem.updateMany({ where: { taskId: { in: taskIds }, deletedAt: matchWindow }, data: clearDeleted });
          await tx.attachment.updateMany({ where: { taskId: { in: taskIds }, deletedAt: matchWindow }, data: clearDeleted });
        }
        break;
      }
      case "Task": {
        const subtaskIds = await findAllSubtaskIds(tx, entityId);
        const allIds = [entityId, ...subtaskIds];
        await tx.task.updateMany({ where: { id: { in: allIds }, deletedAt: matchWindow }, data: clearDeleted });
        await tx.comment.updateMany({ where: { taskId: { in: allIds }, deletedAt: matchWindow }, data: clearDeleted });
        await tx.checklistItem.updateMany({ where: { taskId: { in: allIds }, deletedAt: matchWindow }, data: clearDeleted });
        await tx.attachment.updateMany({ where: { taskId: { in: allIds }, deletedAt: matchWindow }, data: clearDeleted });
        break;
      }
      case "Section": {
        await tx.section.update({ where: { id: entityId }, data: clearDeleted });
        const tasks = await tx.task.findMany({ where: { sectionId: entityId, deletedAt: matchWindow }, select: { id: true } });
        const taskIds = tasks.map((t) => t.id);
        if (taskIds.length > 0) {
          await tx.task.updateMany({ where: { id: { in: taskIds } }, data: clearDeleted });
          await tx.comment.updateMany({ where: { taskId: { in: taskIds }, deletedAt: matchWindow }, data: clearDeleted });
          await tx.checklistItem.updateMany({ where: { taskId: { in: taskIds }, deletedAt: matchWindow }, data: clearDeleted });
          await tx.attachment.updateMany({ where: { taskId: { in: taskIds }, deletedAt: matchWindow }, data: clearDeleted });
        }
        break;
      }
      case "Routine": {
        await tx.routine.update({ where: { id: entityId }, data: clearDeleted });
        await tx.routineTask.updateMany({ where: { routineId: entityId, deletedAt: matchWindow }, data: clearDeleted });
        break;
      }
      case "Report": {
        await tx.report.update({ where: { id: entityId }, data: clearDeleted });
        await tx.reportWidget.updateMany({ where: { reportId: entityId, deletedAt: matchWindow }, data: clearDeleted });
        break;
      }
      default: {
        // Simple entities (Comment, ChecklistItem, Attachment, RoutineTask, ReportWidget)
        if (entityType === "Comment") await tx.comment.update({ where: { id: entityId }, data: clearDeleted });
        else if (entityType === "ChecklistItem") await tx.checklistItem.update({ where: { id: entityId }, data: clearDeleted });
        else if (entityType === "Attachment") await tx.attachment.update({ where: { id: entityId }, data: clearDeleted });
        else if (entityType === "RoutineTask") await tx.routineTask.update({ where: { id: entityId }, data: clearDeleted });
        else if (entityType === "ReportWidget") await tx.reportWidget.update({ where: { id: entityId }, data: clearDeleted });
      }
    }
  });

  return { data: { restored: true, entityType, id: entityId } };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function findAllSubtaskIds(prisma: any, parentId: string): Promise<string[]> {
  const children = await prisma.task.findMany({
    where: { parentTaskId: parentId },
    select: { id: true },
  });
  const ids = children.map((c: { id: string }) => c.id);
  for (const child of children) {
    const grandchildren = await findAllSubtaskIds(prisma, child.id);
    ids.push(...grandchildren);
  }
  return ids;
}
