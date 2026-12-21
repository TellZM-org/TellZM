import type { PrismaClient, Prisma } from "@prisma/client";
import type { ProcessGuidance } from "@axon/shared-types";
import { verifyTaskAccess } from "../task-access.js";
import { validateGuidanceTiptapFields } from "./tiptap-validator.js";

function diffFields(prev: ProcessGuidance | null, next: ProcessGuidance | null): string[] {
  const keys: Array<keyof ProcessGuidance> = ["recipe", "quickNotes", "templateLinks", "decisionTree"];
  const changed: string[] = [];
  for (const k of keys) {
    const a = JSON.stringify(prev?.[k] ?? null);
    const b = JSON.stringify(next?.[k] ?? null);
    if (a !== b) changed.push(k as string);
  }
  return changed;
}

function summarizeDiff(fields: string[]): string {
  if (fields.length === 0) return "No changes";
  const labels: Record<string, string> = {
    recipe: "recipe",
    quickNotes: "quick notes",
    templateLinks: "template links",
    decisionTree: "decision tree",
  };
  return `Updated ${fields.map((f) => labels[f] ?? f).join(", ")}`;
}

export async function getTaskGuidance(prisma: PrismaClient, taskId: string, userId: string) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return { error: "FORBIDDEN" as const, message: "Not authorized" };

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true, processGuidance: true },
  });
  if (!task) return { error: "NOT_FOUND" as const, message: "Task not found" };

  return { data: { taskId, guidance: (task.processGuidance ?? null) as ProcessGuidance | null } };
}

export async function updateTaskGuidance(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  guidance: ProcessGuidance | null,
) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return { error: "FORBIDDEN" as const, message: "Not authorized" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  // Reject malformed Tiptap docs (e.g. raw HTML strings) before they hit the DB
  const tiptapCheck = validateGuidanceTiptapFields(guidance);
  if (!tiptapCheck.ok) {
    return {
      error: "VALIDATION_ERROR" as const,
      message: `Invalid Tiptap document for field "${tiptapCheck.field}"`,
    };
  }

  // Capture the previous state so we can diff for changelog + notification
  const prevTask = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      processGuidance: true,
      workspaceId: true,
      title: true,
      project: {
        select: {
          id: true,
          name: true,
          processTemplateId: true,
          // Find the ProcessTemplate that uses this project as its own template (not a clone).
          // We only fire changelog/notifications for edits to the *template's own project* —
          // edits to clones don't propagate or notify.
          processTemplateOf: { select: { id: true } },
          workspace: { select: { slug: true } },
        },
      },
    },
  });
  if (!prevTask) return { error: "NOT_FOUND" as const, message: "Task not found" };

  const updated = await prisma.task.update({
    where: { id: taskId },
    data: {
      processGuidance:
        guidance === null
          ? (null as unknown as Prisma.InputJsonValue)
          : (guidance as unknown as Prisma.InputJsonValue),
    },
    select: { id: true, processGuidance: true, workspaceId: true },
  });

  // Process Management (feature 031, FR-024 / FR-025): if this task belongs to a
  // ProcessTemplate's *own* project (i.e. it's the template definition, not a
  // running clone), record a changelog entry and notify everyone assigned to
  // any task in the template or its instances.
  let changelogId: string | null = null;
  const templateId = prevTask.project.processTemplateOf?.id ?? null;
  if (templateId) {
    const prev = (prevTask.processGuidance ?? null) as ProcessGuidance | null;
    const next = guidance;
    const changedFields = diffFields(prev, next);

    if (changedFields.length > 0) {
      const changelog = await prisma.processChangelog.create({
        data: {
          processTemplateId: templateId,
          versionFrom: 0,
          versionTo: 0,
          fieldsChanged: changedFields,
          diffSummary: `${prevTask.title}: ${summarizeDiff(changedFields)}`,
          changedById: userId,
        },
        select: { id: true },
      });
      changelogId = changelog.id;

      // Find every user assigned to a task in this template's project + every clone
      const assignedUsers = await prisma.task.findMany({
        where: {
          OR: [
            { projectId: prevTask.project.id },
            { project: { processTemplateId: templateId } },
          ],
          assigneeId: { not: null },
        },
        select: { assigneeId: true },
        distinct: ["assigneeId"],
      });
      const userIdsToNotify = new Set<string>();
      for (const t of assignedUsers) {
        if (t.assigneeId && t.assigneeId !== userId) userIdsToNotify.add(t.assigneeId);
      }

      if (userIdsToNotify.size > 0) {
        await prisma.notification.createMany({
          data: Array.from(userIdsToNotify).map((uid) => ({
            userId: uid,
            type: "process_template_updated",
            title: `Process improved: ${prevTask.project.name}`,
            body: `${summarizeDiff(changedFields)} on "${prevTask.title}"`,
            data: {
              processTemplateId: templateId,
              taskId,
              changelogId,
              fieldsChanged: changedFields,
              // NotificationCenter follows `data.url` on click — point straight at the process detail
              url: `/${prevTask.project.workspace.slug}/processes/${templateId}`,
            },
          })),
        });
      }
    }
  }

  return {
    data: {
      taskId,
      guidance: (updated.processGuidance ?? null) as ProcessGuidance | null,
      workspaceId: updated.workspaceId,
      processTemplateId: templateId,
      changelogId,
    },
  };
}
