import type { PrismaClient, Prisma } from "@prisma/client";
import { createTask } from "../task.service.js";
import { patchRecord } from "../base/base-record.service.js";
import type { FieldValue } from "@axon/shared-types";
import { spaceRecordWriteRefusal } from "../space/space-permissions.service.js";
import { openProject } from "../project-access/index.js";
import { tableOpens } from "../base/table-access.js";
import { checkPageAccess } from "./page-permission.service.js";
import { createNotification } from "../notification.service.js";

type ActionResult = {
  actionIndex: number;
  type: string;
  status: "ok" | "error";
  data?: unknown;
  error?: string;
};

type ButtonAction = {
  type: string;
  config: Record<string, unknown>;
};

/**
 * Thrown when an action's target must not be reached by this user (spec 078):
 * the route maps it to the standard 404 so a probe learns nothing.
 */
export class RecordAccessDeniedError extends Error {}

/**
 * True when every userId holds a membership row in the workspace (ANY
 * isActive value — a colleague who was later deactivated is not another
 * tenant) and the workspace is not soft-deleted. The boundary this check
 * protects is the workspace, not the person's current standing; downstream
 * behaviour for a deactivated assignee or recipient is unchanged.
 */
async function allHoldMembership(
  prisma: PrismaClient,
  workspaceId: string,
  userIds: string[],
): Promise<boolean> {
  if (userIds.length === 0) return true;
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId, userId: { in: userIds }, workspace: { deletedAt: null } },
    select: { userId: true },
  });
  const found = new Set(members.map((m) => m.userId));
  return userIds.every((id) => found.has(id));
}

export async function executeActions(
  prisma: PrismaClient,
  blockId: string,
  userId: string,
): Promise<ActionResult[]> {
  const block = await prisma.pageBlock.findUnique({
    where: { id: blockId },
    include: { page: { select: { workspaceId: true, projectId: true } } },
  });
  if (!block) throw new Error("Block not found");

  const props = block.props as Record<string, unknown>;
  const actions = (props.actions ?? []) as ButtonAction[];
  const results: ActionResult[] = [];

  // Access gate, BEFORE anything runs (spec 078): every action's target must
  // live inside the button's OWN workspace, and the acting user must be an
  // active member where a foreign workspace would otherwise be touched.
  //   - update_record: the record's table must be of this workspace + the
  //     open to the ACTING user (guests see no data tables);
  //   - create_task: the project (explicit config.projectId or the page's own)
  //     must be of this workspace and open to the person who presses (spec 086),
  //     and config.sectionId one of its sections;
  //   - create_task assigneeId / send_notification recipientIds: every user
  //     must hold a membership row in this workspace (any isActive — a
  //     deactivated colleague is not another tenant);
  //   - open_page: the target page must exist, not be soft-deleted, belong to
  //     this workspace and be open to the person who presses.
  // Anything else — including a demo-sandbox button aimed at another
  // workspace's rows — is refused whole, before any action executes.
  const workspaceId = block.page.workspaceId;
  for (const action of actions) {
    const config = action.config;
    if (action.type === "update_record") {
      const recordId = config.recordId as string;
      if (!recordId) continue; // malformed config → reported per-action below
      const target = await prisma.baseRecord.findUnique({
        where: { id: recordId },
        select: { tableId: true, table: { select: { workspaceId: true } } },
      });
      if (!target || target.table.workspaceId !== workspaceId) {
        throw new RecordAccessDeniedError("Record not found");
      }
      if (!(await tableOpens(prisma, userId, target.tableId))) {
        throw new RecordAccessDeniedError("Record not found");
      }
    } else if (action.type === "create_task") {
      const projectId = (config.projectId as string) ?? block.page.projectId;
      if (!projectId) continue; // reported per-action below ("No projectId specified")
      // Only whether they may see it; a missing right to change it is reported per action by createTask.
      const opened = await openProject(prisma, projectId, userId, "read");
      if ("error" in opened || opened.project.workspaceId !== workspaceId) {
        throw new RecordAccessDeniedError("Project not found");
      }
      const sectionId = config.sectionId as string | undefined;
      if (sectionId && (await prisma.section.count({ where: { id: sectionId, projectId } })) === 0) {
        throw new RecordAccessDeniedError("Section not found");
      }
      const assigneeId = config.assigneeId as string | undefined;
      if (assigneeId && !(await allHoldMembership(prisma, workspaceId, [assigneeId]))) {
        throw new RecordAccessDeniedError("Assignee not found");
      }
    } else if (action.type === "send_notification") {
      const recipientIds = (config.recipientIds ?? []) as string[];
      if (recipientIds.length === 0) continue; // reported per-action below ("No recipients")
      if (!(await allHoldMembership(prisma, workspaceId, recipientIds))) {
        throw new RecordAccessDeniedError("Recipient not found");
      }
    } else if (action.type === "open_page") {
      const targetPageId = config.pageId as string;
      if (!targetPageId) continue; // reported per-action below ("No pageId specified")
      const targetPage = await prisma.page.findFirst({
        where: { id: targetPageId, deletedAt: null },
        select: { workspaceId: true },
      });
      if (!targetPage || targetPage.workspaceId !== workspaceId || !(await checkPageAccess(prisma, targetPageId, userId, "view"))) {
        throw new RecordAccessDeniedError("Page not found");
      }
    }
  }

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i]!;
    try {
      switch (action.type) {
        case "create_task": {
          const config = action.config;
          const projectId = (config.projectId as string) ?? block.page.projectId;
          if (!projectId) {
            results.push({ actionIndex: i, type: action.type, status: "error", error: "No projectId specified" });
            break;
          }
          const taskResult = await createTask(prisma, userId, {
            projectId,
            title: (config.title as string) ?? "Untitled Task",
            description: config.description as Prisma.InputJsonValue | undefined,
            status: (config.status as string) ?? "todo",
            priority: config.priority as "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE" | undefined,
            assigneeId: config.assigneeId as string | undefined,
            dueDate: config.dueDate as string | undefined,
            sectionId: config.sectionId as string | undefined,
          });
          if ("error" in taskResult) {
            results.push({ actionIndex: i, type: action.type, status: "error", error: taskResult.message });
          } else {
            results.push({ actionIndex: i, type: action.type, status: "ok", data: taskResult.data ?? taskResult });
          }
          break;
        }
        case "update_record": {
          const config = action.config;
          const recordId = config.recordId as string;
          const tableId = config.tableId as string;
          const values = config.values as Record<string, FieldValue>;
          if (!recordId || !tableId || !values) {
            results.push({ actionIndex: i, type: action.type, status: "error", error: "Missing recordId, tableId, or values" });
            break;
          }
          const refusal = await spaceRecordWriteRefusal(prisma, recordId, userId, "edit");
          if (refusal) {
            results.push({ actionIndex: i, type: action.type, status: "error", error: refusal });
            break;
          }
          const updateResult = await patchRecord(prisma, recordId, values, { actorId: userId });
          if ("error" in updateResult) {
            results.push({ actionIndex: i, type: action.type, status: "error", error: updateResult.message });
          } else {
            results.push({ actionIndex: i, type: action.type, status: "ok", data: updateResult.data });
          }
          break;
        }
        case "send_notification": {
          const config = action.config;
          const recipientIds = (config.recipientIds ?? []) as string[];
          const title = (config.title as string) ?? "Notification";
          const body = (config.body as string) ?? "";
          if (recipientIds.length === 0) {
            results.push({ actionIndex: i, type: action.type, status: "error", error: "No recipients" });
            break;
          }
          const told = await createNotification(prisma, {
            userIds: recipientIds,
            type: "page_button",
            title,
            body,
            data: { blockId, triggeredBy: userId },
            about: { pageId: block.pageId },
          });
          results.push({ actionIndex: i, type: action.type, status: "ok", data: { notified: told.size } });
          break;
        }
        case "open_page": {
          const config = action.config;
          const targetPageId = config.pageId as string;
          if (!targetPageId) {
            results.push({ actionIndex: i, type: action.type, status: "error", error: "No pageId specified" });
            break;
          }
          const targetPage = await prisma.page.findUnique({
            where: { id: targetPageId },
            select: { id: true, workspaceId: true },
          });
          if (!targetPage) {
            results.push({ actionIndex: i, type: action.type, status: "error", error: "Target page not found" });
            break;
          }
          results.push({
            actionIndex: i,
            type: action.type,
            status: "ok",
            data: { pageId: targetPage.id, url: `/pages/${targetPage.id}` },
          });
          break;
        }
        default:
          results.push({ actionIndex: i, type: action.type, status: "error", error: `Unknown action type: ${action.type}` });
      }
    } catch (err) {
      results.push({
        actionIndex: i,
        type: action.type,
        status: "error",
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }
  }

  return results;
}
