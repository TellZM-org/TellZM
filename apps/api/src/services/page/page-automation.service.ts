import type { Prisma, PrismaClient } from "@prisma/client";
import type { ServiceError, ServiceResult } from "../../lib/service-result.js";
import type { CreatePageAutomationInput, UpdatePageAutomationInput } from "@axon/shared-types";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { assertCapability } from "../../edition/entitlements.js";
import { checkCapabilityRunPause, notifyAutomationPausedOnce } from "../../edition/entitlements.js";
import { insertTaskRow } from "../task.service.js";
import { publishTaskChange } from "../task-events.js";
import { checkPageAccess } from "./page-permission.service.js";
import { openProject } from "../project-access/index.js";
import { actionProjectRefusal } from "./page-place.js";
import { createNotification } from "../notification.service.js";

/** An automation belongs to its page: whoever may edit the page changes it. */
async function refuseReader(prisma: PrismaClient, pageId: string, userId: string): Promise<ServiceError | null> {
  if (await checkPageAccess(prisma, pageId, userId, "edit")) return null;
  return { error: "FORBIDDEN", message: "You can only change automations of a page that you may edit." };
}

export async function createAutomation(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
  input: CreatePageAutomationInput,
): Promise<ServiceResult<{ id: string }>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };
  const refusal = await refuseReader(prisma, pageId, userId);
  if (refusal) return refusal;

  // Spec 078 T165: page automations are the pageAutomations plan capability.
  const capGate = await assertCapability(prisma, { workspaceId: page.workspaceId }, "pageAutomations", {
    actorUserId: userId,
  });
  if (!capGate.ok) return capGate.error;

  const closed = await actionProjectRefusal(prisma, { workspaceId: page.workspaceId, userId }, input.actions);
  if (closed) return closed;

  const automation = await prisma.pageAutomation.create({
    data: {
      pageId,
      name: input.name,
      triggerType: input.triggerType,
      triggerConfig: input.triggerConfig as object,
      actions: input.actions as object[],
      createdById: userId,
    },
  });

  return { data: { id: automation.id } };
}

export async function listAutomations(
  prisma: PrismaClient,
  pageId: string,
): Promise<ServiceResult<unknown[]>> {
  const automations = await prisma.pageAutomation.findMany({
    where: { pageId },
    orderBy: { createdAt: "desc" },
  });
  return { data: automations };
}

export async function updateAutomation(
  prisma: PrismaClient,
  automationId: string,
  userId: string,
  input: UpdatePageAutomationInput,
): Promise<ServiceResult<{ id: string }>> {
  const automation = await prisma.pageAutomation.findUnique({
    where: { id: automationId },
    select: { pageId: true, actions: true, page: { select: { workspaceId: true } } },
  });
  if (!automation) return { error: "NOT_FOUND", message: "Automation not found" };
  const refusal = await refuseReader(prisma, automation.pageId, userId);
  if (refusal) return refusal;
  const closed = await actionProjectRefusal(prisma, { workspaceId: automation.page.workspaceId, userId }, input.actions, automation.actions);
  if (closed) return closed;

  await prisma.pageAutomation.update({
    where: { id: automationId },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.triggerType !== undefined && { triggerType: input.triggerType }),
      ...(input.triggerConfig !== undefined && { triggerConfig: input.triggerConfig as object }),
      ...(input.actions !== undefined && { actions: input.actions as object[] }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    },
  });

  return { data: { id: automationId } };
}

export async function deleteAutomation(
  prisma: PrismaClient,
  automationId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const automation = await prisma.pageAutomation.findUnique({ where: { id: automationId } });
  if (!automation) return { error: "NOT_FOUND", message: "Automation not found" };
  const refusal = await refuseReader(prisma, automation.pageId, userId);
  if (refusal) return refusal;

  await prisma.pageAutomation.delete({ where: { id: automationId } });
  return { data: { deleted: true } };
}

export async function getAutomationLogs(
  prisma: PrismaClient,
  automationId: string,
  limit = 50,
  cursor?: string,
): Promise<ServiceResult<{ items: unknown[]; nextCursor: string | null }>> {
  const logs = await prisma.pageAutomationLog.findMany({
    where: { automationId },
    orderBy: { executedAt: "desc" },
    take: limit + 1,
    ...(cursor && { cursor: { id: cursor }, skip: 1 }),
  });

  const hasMore = logs.length > limit;
  const items = hasMore ? logs.slice(0, limit) : logs;
  return { data: { items, nextCursor: hasMore ? items[items.length - 1]!.id : null } };
}

export async function executePageAutomations(
  prisma: PrismaClient,
  pageId: string,
  triggerType: string,
  triggerEvent: Record<string, unknown>,
  userId: string,
): Promise<void> {
  // The page's workspace is the only workspace an automation may act in
  // (spec 078 review round): ids in an action's config are checked against it.
  const page = await prisma.page.findFirst({
    where: { id: pageId, deletedAt: null },
    select: { workspaceId: true },
  });
  if (!page) return;

  // Spec 078 T167 — the run-time pause: on a plan without the
  // pageAutomations capability no automation of this page runs (enforce
  // mode); no log is written, no action fires, and the definitions stay as
  // they are. Report mode never pauses.
  const pause = await checkCapabilityRunPause(prisma, page.workspaceId, "pageAutomations");
  if (pause.paused) {
    // eslint-disable-next-line no-console
    console.info(`[page-automation] runs skipped for page ${pageId}: ${pause.reason}`);
    const ws = await prisma.workspace.findUnique({
      where: { id: page.workspaceId },
      select: { companyId: true },
    });
    if (ws) await notifyAutomationPausedOnce(prisma, ws.companyId);
    return;
  }

  const automations = await prisma.pageAutomation.findMany({
    where: { pageId, triggerType, isActive: true },
  });

  for (const automation of automations) {
    const start = Date.now();
    const actions = automation.actions as { type: string; config: Record<string, unknown>; order: number }[];
    const results: { type: string; status: string; output?: unknown; error?: string }[] = [];

    for (const action of actions.sort((a, b) => a.order - b.order)) {
      try {
        results.push(await executeAutomationAction(prisma, action, triggerEvent, userId, { id: pageId, workspaceId: page.workspaceId }));
      } catch (err) {
        results.push({ type: action.type, status: "error", error: (err as Error).message });
      }
    }

    const hasError = results.some(r => r.status === "error");
    const allError = results.every(r => r.status === "error");

    await prisma.pageAutomationLog.create({
      data: {
        automationId: automation.id,
        triggerEvent: triggerEvent as object,
        results: results as object[],
        status: allError ? "failure" : hasError ? "partial_failure" : "success",
        durationMs: Date.now() - start,
      },
    });
  }
}

async function executeAutomationAction(
  prisma: PrismaClient,
  action: { type: string; config: Record<string, unknown> },
  context: Record<string, unknown>,
  userId: string,
  page: { id: string; workspaceId: string },
): Promise<{ type: string; status: string; output?: unknown; error?: string }> {
  const { workspaceId } = page;
  const config = action.config;

  switch (action.type) {
    case "create_task": {
      // The task is created in the page's workspace whatever the config says,
      // and its project must be one of that workspace's projects in which the
      // person may create tasks (spec 088).
      const projectId = config.projectId as string | undefined;
      const opened = projectId ? await openProject(prisma, projectId, userId, "create_tasks") : null;
      if (opened !== null && "error" in opened && opened.error === "FORBIDDEN") {
        return { type: action.type, status: "error", error: opened.message };
      }
      if (opened === null || "error" in opened || opened.project.workspaceId !== workspaceId) {
        return { type: action.type, status: "error", error: "The project is not in this workspace" };
      }
      const change = await insertTaskRow(
        prisma,
        {
          title: resolveStr(config.title as string, context),
          description: config.description ? { text: resolveStr(config.description as string, context) } : undefined,
          projectId: opened.project.id,
          workspaceId,
          status: (config.status as string) ?? "todo",
          priority: ((config.priority as string) ?? "NONE") as any,
          creatorId: userId,
        },
        userId,
      );
      await publishTaskChange(prisma, change);
      return { type: action.type, status: "success", output: { taskId: change.task.id } };
    }
    case "send_notification": {
      // Only people who can read the page are notified.
      const requested = Array.isArray(config.userIds)
        ? (config.userIds as unknown[]).filter((id): id is string => typeof id === "string")
        : [];
      const told = await createNotification(prisma, {
        userIds: requested,
        type: "page_automation",
        title: resolveStr((config.title as string) ?? "Automation triggered", context),
        body: config.message ? resolveStr(config.message as string, context) : null,
        data: context as Prisma.InputJsonObject,
        about: { pageId: page.id },
      });
      return { type: action.type, status: "success", output: { notified: told.size } };
    }
    case "change_status": {
      if (context.pageId) {
        const pageId = context.pageId as string;
        if (!(await checkPageAccess(prisma, pageId, userId, "edit"))) {
          return { type: action.type, status: "error", error: "No edit access" };
        }
        await prisma.page.update({ where: { id: pageId }, data: { status: config.status as string } });
      }
      return { type: action.type, status: "success" };
    }
    default:
      return { type: action.type, status: "skipped", error: `Action type '${action.type}' not implemented` };
  }
}

function resolveStr(template: string, context: Record<string, unknown>): string {
  return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (_, key) => {
    const parts = key.split(".");
    let val: unknown = context;
    for (const p of parts) {
      if (val && typeof val === "object") val = (val as Record<string, unknown>)[p];
      else return `{{${key}}}`;
    }
    return val != null ? String(val) : `{{${key}}}`;
  });
}
