import type { PrismaClient } from "@prisma/client";
import { capabilityName, type ReachCapability } from "@axon/shared-types";
import { refuseWithoutRight } from "./administrators.js";
import { reachesAnyOf } from "./permission-resolver.service.js";
import { asMissing, openProject, openTask, projectAccessChanged, type AccessRefusal, type ProjectPurpose, type TaskPurpose } from "./project-access/index.js";
import { publishProjectDeleted, publishProjectsCreated } from "./project-events.js";
import { emitAboutTask } from "./task-live.js";
import { getRealtimeSocketService } from "../lib/realtime-slot.js";
import { reportError } from "../lib/instrument.js";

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

/** Puts something into the bin with everything below it. The caller has asked the right to delete it (spec 088). */
export async function cascadeSoftDelete(
  prisma: PrismaClient,
  entityType: "Task" | "Project" | "Report",
  entityId: string,
  userId: string,
): Promise<{ data: { deleted: true } }> {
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
      case "Report": {
        await tx.reportWidget.updateMany({ where: { reportId: entityId }, data: setDeleted });
        await tx.report.update({ where: { id: entityId }, data: setDeleted });
        break;
      }
    }
  });

  if (entityType === "Project") {
    const project = await prisma.project.findUnique({ where: { id: entityId }, select: { id: true, workspaceId: true } });
    if (project) await publishProjectDeleted(project);
  }
  return { data: { deleted: true } };
}

const NOT_IN_BIN = { error: "NOT_FOUND", message: "Item not found or not deleted" } as const;

type BinEntry = {
  deletedAt: Date | null;
  deletedById: string | null;
  /** What it belongs to: the nearest of these decides who may restore it, with the right that deleting it needs. */
  taskId?: string | null;
  taskRight?: TaskPurpose;
  projectId?: string;
  projectRight?: ProjectPurpose;
  workspaceId?: string | null;
  /** Asked of whoever did not delete it themselves, for what lies in no project. */
  makerRight?: { capability: ReachCapability; ofPerson: string };
};

const ofRoutine = <T extends BinEntry & { creatorId: string }>(row: T | null): BinEntry | null =>
  row && { ...row, makerRight: { capability: "manage_routines", ofPerson: row.creatorId } };
const ofReport = <T extends BinEntry & { createdById: string }>(row: T | null): BinEntry | null =>
  row && { ...row, makerRight: { capability: "manage_reports", ofPerson: row.createdById } };

async function findBinEntry(prisma: PrismaClient, entityType: EntityType, id: string, userId: string): Promise<BinEntry | null> {
  const mark = { deletedAt: true, deletedById: true } as const;
  /** What somebody said on a task: their own needs no right, that of others the right to delete the task. */
  const saidBy = (author: string | null): TaskPurpose => (author === userId ? "take_part" : "delete_tasks");
  switch (entityType) {
    case "Task": {
      const row = await prisma.task.findUnique({ where: { id }, select: mark });
      return row && { ...row, taskId: id, taskRight: "delete_tasks" };
    }
    case "Project": {
      const row = await prisma.project.findUnique({ where: { id }, select: mark });
      return row && { ...row, projectId: id, projectRight: "delete_projects" };
    }
    case "Section": {
      const row = await prisma.section.findUnique({ where: { id }, select: { ...mark, projectId: true } });
      return row && { ...row, projectRight: "manage_sections" };
    }
    case "Comment": {
      const row = await prisma.comment.findUnique({ where: { id }, select: { ...mark, taskId: true, authorId: true } });
      return row && { ...row, taskRight: saidBy(row.authorId) };
    }
    case "ChecklistItem": {
      const row = await prisma.checklistItem.findUnique({ where: { id }, select: { ...mark, taskId: true } });
      return row && { ...row, taskRight: "edit_tasks" };
    }
    case "Attachment": {
      const row = await prisma.attachment.findUnique({
        where: { id },
        select: { ...mark, taskId: true, commentId: true, workspaceId: true, uploadedBy: true, comment: { select: { taskId: true } } },
      });
      return row && { ...row, taskId: row.taskId ?? row.comment?.taskId, taskRight: row.taskId === null || row.commentId !== null ? saidBy(row.uploadedBy) : "edit_tasks" };
    }
    case "Routine":
      return ofRoutine(await prisma.routine.findUnique({ where: { id }, select: { ...mark, workspaceId: true, creatorId: true } }));
    case "Report":
      return ofReport(await prisma.report.findUnique({ where: { id }, select: { ...mark, workspaceId: true, createdById: true } }));
    case "RoutineTask": {
      const row = await prisma.routineTask.findUnique({ where: { id }, select: { ...mark, routine: { select: { workspaceId: true, creatorId: true } } } });
      return ofRoutine(row && { ...row, ...row.routine });
    }
    case "ReportWidget": {
      const row = await prisma.reportWidget.findUnique({ where: { id }, select: { ...mark, report: { select: { workspaceId: true, createdById: true } } } });
      return ofReport(row && { ...row, ...row.report });
    }
  }
}

/** The workspace of the entry for somebody who may change where it lies, or the refusal. */
async function openBinEntry(prisma: PrismaClient, entry: BinEntry, userId: string): Promise<{ workspaceId: string } | AccessRefusal> {
  if (entry.taskId != null) {
    const opened = await openTask(prisma, entry.taskId, userId, entry.taskRight ?? "delete_tasks", { withDeleted: true });
    if ("error" in opened) return asMissing(opened, NOT_IN_BIN.message);
    // The bin shows open projects only, so an assigned task of a closed one is not in it.
    return opened.via === "project" ? { workspaceId: opened.task.workspaceId } : NOT_IN_BIN;
  }
  if (entry.projectId !== undefined) {
    const opened = await openProject(prisma, entry.projectId, userId, entry.projectRight ?? "delete_projects", { withDeleted: true });
    return "error" in opened ? asMissing(opened, NOT_IN_BIN.message) : { workspaceId: opened.project.workspaceId };
  }
  if (entry.workspaceId == null) return NOT_IN_BIN;
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: entry.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
    select: { workspaceId: true },
  });
  return member ?? NOT_IN_BIN;
}

/**
 * What came back opens to the people who had it, a project and tasks to their assignees; then the people who can open
 * it hear of it. The restore is done, so nothing here fails it.
 */
async function announceRestored(prisma: PrismaClient, entityType: EntityType, id: string, entry: BinEntry): Promise<void> {
  try {
    const { taskId, projectId } = entry;
    const payload = { entityType, entityId: id };
    if (taskId != null) {
      const task = await prisma.task.findUnique({
        where: { id: taskId },
        select: { id: true, workspaceId: true, projectId: true, parentTaskId: true },
      });
      if (!task) return;
      if (entityType === "Task") await projectAccessChanged({ workspaceId: task.workspaceId });
      await emitAboutTask(prisma, task, "item:restored", payload);
    } else if (projectId !== undefined) {
      const project = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
      if (!project) return;
      if (entityType === "Project") await publishProjectsCreated(prisma, project.workspaceId, [projectId]);
      else await projectAccessChanged({ workspaceId: project.workspaceId });
      getRealtimeSocketService()?.emitToProject(project.workspaceId, { projectId }, "item:restored", payload);
    } else if (entry.workspaceId != null) {
      getRealtimeSocketService()?.emitToWorkspace(entry.workspaceId, "item:restored", payload);
    }
  } catch (err) {
    reportError(err, { tags: { area: "restore", entityType } });
  }
}

export async function restoreEntity(
  prisma: PrismaClient,
  entityType: EntityType,
  entityId: string,
  userId: string,
): Promise<{ error: string; message: string } | { data: { restored: true; entityType: string; id: string } }> {
  const entry = await findBinEntry(prisma, entityType, entityId, userId);
  if (entry === null || entry.deletedAt === null) return NOT_IN_BIN;
  const { deletedAt } = entry;

  // Whoever deleted it brings it back; for others it takes the right to look after the bin and the right to the thing.
  const opened = await openBinEntry(prisma, entry, userId);
  if ("error" in opened) return opened;
  if (entry.deletedById !== userId) {
    const { workspaceId } = opened;
    const refused = await refuseWithoutRight(prisma, { workspaceId, userId }, "manage_deleted_items");
    if (refused) return refused;
    if (entry.makerRight && !(await reachesAnyOf(prisma, userId, workspaceId, entry.makerRight.capability, [entry.makerRight.ofPerson]))) {
      return { error: "FORBIDDEN", message: `Your role does not include "${capabilityName(entry.makerRight.capability)}" for this item.` };
    }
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

  await announceRestored(prisma, entityType, entityId, entry);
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
