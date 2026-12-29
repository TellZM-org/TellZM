import type { PrismaClient } from "@prisma/client";
import { unlessApproved, type ApprovedAuthority } from "./workflow/approved-authority.js";
import type { CreateTagInput } from "@axon/shared-types";
import { randomUUID } from "node:crypto";
import { getCapabilityScope } from "./permission-resolver.service.js";
import { openTask } from "./project-access/index.js";
import { evaluateRulesForItem } from "./bucket.service.js";
import { publishWorkflowEvents } from "./workflow/events.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { GUEST_REFUSED, type WorkspaceResolver, type BelongsFn } from "../lib/workspace-guard.js";
import type { ActionSource } from "../lib/workflow/actions/registry.js";

/**
 * Who changed a task's tags, when a workflow action did (spec 080, R6). No source means a person
 * or an assistant did, and the activity rows are unchanged.
 */
export type TagWriteOptions = {
  source?: ActionSource;
  /** An admin approved the workflow step (spec 080). */
  authority?: ApprovedAuthority;
};

export async function listTags(prisma: PrismaClient, workspaceId: string, userId: string) {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  const tags = await prisma.tag.findMany({ where: { workspaceId }, orderBy: { name: "asc" } });
  return { data: tags };
}

export async function createTag(prisma: PrismaClient, workspaceId: string, userId: string, data: CreateTagInput) {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };
  if (member.role === "GUEST") return GUEST_REFUSED;

  try {
    const tag = await prisma.tag.create({ data: { workspaceId, name: data.name, color: data.color } });
    return { data: tag };
  } catch (err) {
    if (err instanceof Error && err.message.includes("Unique constraint")) {
      return { error: "CONFLICT" as const, message: "Tag name already exists in this workspace" };
    }
    throw err;
  }
}

export async function deleteTag(prisma: PrismaClient, tagId: string, userId: string) {
  const tag = await prisma.tag.findUnique({ where: { id: tagId } });
  if (!tag) return { error: "NOT_FOUND" as const, message: "Tag not found" };

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: tag.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };
  if (member.role === "GUEST") return GUEST_REFUSED;
  // It leaves every task that has it, of everybody.
  if ((await getCapabilityScope(prisma, userId, tag.workspaceId, "edit_tasks")) !== "workspace") {
    return { error: "FORBIDDEN" as const, message: "Your role does not include editing everybody's tasks, and this tag is on them." };
  }

  await prisma.$transaction([
    prisma.taskTag.deleteMany({ where: { tagId } }),
    prisma.tag.delete({ where: { id: tagId } }),
  ]);
  return { data: { deleted: true } };
}

export async function addTagToTask(
  prisma: PrismaClient,
  taskId: string,
  tagId: string,
  userId: string,
  opts: TagWriteOptions = {},
) {
  const access = await openTask(prisma, taskId, userId, unlessApproved("edit_tasks", opts.authority));
  if ("error" in access) return access;

  // The tag must live in the task's workspace — attaching a tag across
  // workspaces would let one workspace's taxonomy leak into another's tasks
  // (spec 078 §2 item 4, enforced here because the service is also called
  // outside the route guard).
  const tag = await prisma.tag.findUnique({
    where: { id: tagId },
    select: { workspaceId: true },
  });
  if (!tag || tag.workspaceId !== access.task.workspaceId) {
    return { error: "FORBIDDEN" as const, message: "Tag is not in this workspace" };
  }

  let created = false;
  await prisma.taskTag.create({ data: { taskId, tagId } })
    .then(() => { created = true; })
    .catch(() => {
      // Already tagged — ignore
    });

  // Fire-and-forget: evaluate bucket mapping rules after tag change
  const taskTags = await prisma.taskTag.findMany({
    where: { taskId },
    include: { tag: { select: { name: true } } },
  });
  const tagNames = taskTags.map((tt) => tt.tag.name);
  fireAndForget(evaluateRulesForItem(prisma, userId, "TASK", taskId, tagNames), "tag:evaluate-rules");

  if (created) {
    const tag = await prisma.tag.findUnique({ where: { id: tagId }, select: { name: true } });
    await prisma.activityLog.create({
      data: {
        taskId,
        actorId: userId,
        type: "tag_added",
        after: { tagId, name: tag?.name ?? null },
        ...(opts.source ? { workflowId: opts.source.workflowId } : {}),
      },
    }).catch(() => {});

    // tag.added (spec 080, T115): the tag is on the task now, and it was not before (an existing tag publishes nothing).
    await publishWorkflowEvents(prisma, [{
      eventId: randomUUID(),
      type: "tag.added",
      workspaceId: access.task.workspaceId,
      projectId: access.task.projectId,
      actorId: userId,
      item: { kind: "task", id: taskId },
      data: { tagId, name: tag?.name ?? null },
    }], opts.source?.origin);
  }

  return { data: { added: true } };
}

export async function removeTagFromTask(
  prisma: PrismaClient,
  taskId: string,
  tagId: string,
  userId: string,
  opts: TagWriteOptions = {},
) {
  const access = await openTask(prisma, taskId, userId, unlessApproved("edit_tasks", opts.authority));
  if ("error" in access) return access;

  const existed = await prisma.taskTag.findUnique({ where: { taskId_tagId: { taskId, tagId } } });
  await prisma.taskTag.delete({ where: { taskId_tagId: { taskId, tagId } } }).catch(() => {
    // Not tagged — ignore
  });
  if (existed) {
    const tag = await prisma.tag.findUnique({ where: { id: tagId }, select: { name: true } });
    await prisma.activityLog.create({
      data: {
        taskId,
        actorId: userId,
        type: "tag_removed",
        before: { tagId, name: tag?.name ?? null },
        ...(opts.source ? { workflowId: opts.source.workflowId } : {}),
      },
    }).catch(() => {});
  }
  return { data: { removed: true } };
}

// ─── workspace-guard helpers (spec 078 §2) ──────────────────────────────────

/** :taskId → Task (direct workspaceId; deletedAt). */
export const resolveTask: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.task.findUnique({
    where: { id },
    select: { workspaceId: true, deletedAt: true },
  });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId } : null;
};

/**
 * Belongs-check for the tag-attach guard: a :tagId in the URL must name a tag
 * of the workspace the :taskId resolves to (contract §2 item 4).
 */
export const tagBelongsToTaskWorkspace: BelongsFn = async (prisma, scope, params) => {
  if (!params.tagId) return true;
  const tag = await prisma.tag.findUnique({
    where: { id: params.tagId },
    select: { workspaceId: true },
  });
  return tag?.workspaceId === scope.workspaceId;
};
