/**
 * Converts a Space entry (a base record) into a task (spec 080, T036). The route only parses the
 * request and sends the reply. The checks live here, not only in the route's preHandler, so a
 * direct caller gets the same answer: the actor must be an active, non-guest member of the
 * space's workspace, and the entry must be a row of that space's table.
 */
import type { PrismaClient } from "@prisma/client";
import { insertTaskRow, type TaskRow } from "../task.service.js";
import { publishTaskChange } from "../task-events.js";
import { openProject } from "../project-access/index.js";

export type ConvertEntryToTaskInput = {
  spaceId: string;
  entryId: string;
  projectId: string;
  sectionId?: string;
  userId: string;
};

export type ConvertEntryToTaskResult =
  | { error: "NOT_FOUND"; message: string }
  | { data: TaskRow };

export async function convertEntryToTask(
  prisma: PrismaClient,
  input: ConvertEntryToTaskInput,
): Promise<ConvertEntryToTaskResult> {
  // The space, and the workspace it belongs to.
  const space = await prisma.space.findFirst({
    where: { id: input.spaceId, deletedAt: null },
    select: { workspaceId: true, tableId: true },
  });
  if (!space) return { error: "NOT_FOUND", message: "Space not found" };

  // The actor: an active member of that workspace who is not a guest. A stranger, a deactivated
  // member and a guest all get the answer a missing space gets.
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId: space.workspaceId, userId: input.userId, isActive: true, workspace: { deletedAt: null } },
    select: { role: true },
  });
  if (!member || member.role === "GUEST") return { error: "NOT_FOUND", message: "Space not found" };

  // Get entry values. The entry must be a row of THIS space's table: an entry of another space
  // (or of a table of another workspace) is not found.
  const entry = await prisma.baseRecord.findFirst({
    where: { id: input.entryId, deletedAt: null, tableId: space.tableId, table: { workspaceId: space.workspaceId } },
    include: { table: { include: { fields: { where: { deletedAt: null } } } } },
  });
  if (!entry) return { error: "NOT_FOUND", message: "Entry not found" };

  // Find the primary field to use as task title
  const primaryField = entry.table.fields.find((f) => f.isPrimary);
  const values = (entry.values ?? {}) as Record<string, unknown>;
  const title = primaryField ? (values[primaryField.id] as string) ?? "Untitled" : "Untitled";

  // Find the description field
  const descField = entry.table.fields.find((f) => f.type === "long_text" && !f.isPrimary);
  const descriptionText = descField ? (values[descField.id] as string) ?? null : null;

  // `projectId` comes from the body: the project must be open to the person and belong to this space's workspace, or a
  // caller could drop tasks into a project they do not see.
  const opened = await openProject(prisma, input.projectId, input.userId, "change");
  if ("error" in opened) return { error: "NOT_FOUND", message: "Project not found" };
  if (opened.project.workspaceId !== space.workspaceId) return { error: "NOT_FOUND", message: "Project not found" };
  if (input.sectionId) {
    const section = await prisma.section.findFirst({
      where: { id: input.sectionId, projectId: input.projectId, deletedAt: null },
      select: { id: true },
    });
    if (!section) return { error: "NOT_FOUND", message: "Section not found" };
  }

  // Create the task. It is published as soon as it exists: the link below is a
  // separate record, and a task that exists must not go unpublished.
  const change = await insertTaskRow(
    prisma,
    {
      title,
      description: descriptionText ? descriptionText : undefined,
      projectId: input.projectId,
      sectionId: input.sectionId ?? null,
      workspaceId: space.workspaceId,
      creatorId: input.userId,
      priority: "NONE",
      status: "todo",
      sortOrder: 0,
      globalSortOrder: 0,
    },
    input.userId,
  );
  await publishTaskChange(prisma, change);

  // Link the entry to the new task
  await prisma.spaceEntryLink.create({
    data: {
      entryId: input.entryId,
      targetType: "task",
      targetId: change.task.id,
    },
  });

  return { data: change.task };
}
