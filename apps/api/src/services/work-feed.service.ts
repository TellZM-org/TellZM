/**
 * Unified work feed — one stream of "things to do" across every process type.
 *
 * Combines:
 *   - Project tasks the user is assigned to
 *   - Checklist run-items the user is assigned to (ready / in_progress only)
 *   - FormProcess instance stages with the user as the active stage assignee
 *
 * Items share a common shape so a doer can finish a row in one click without
 * needing to know whether it's a "task", an "item", or a "stage".
 */
import type { PrismaClient } from "@prisma/client";
import { canOpen, getProjectAccess, taskWhere } from "./project-access/index.js";

export type WorkItemType = "task" | "checklist_item" | "form_stage";

export type WorkItem = {
  id: string;
  type: WorkItemType;
  title: string;
  /** Human-readable parent label, e.g. "Promotion Planning" or "Campaign launch — end-to-end". */
  parentName: string;
  /** App URL the row's title links to for full detail. Empty when it is a project that is closed to the person. */
  parentHref: string;
  /** Unified status: waiting | ready | in_progress | done. */
  status: "waiting" | "ready" | "in_progress" | "done";
  /** Soft due timestamp if any (used for sort + chip). */
  dueAt: string | null;
  priority: string | null;
  /**
   * Front-end calls /api{completeAction} as an idempotent "finish this row".
   * Empty string when not directly completable (e.g. a form_stage that needs
   * a multi-field submission — the row clicks through to the stage editor).
   */
  completeAction: string;
};

const TASK_TERMINAL = new Set(["done", "completed", "cancelled"]);

export async function getWorkFeed(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<{ items: WorkItem[] }> {
  // ── 1. Project tasks
  const access = await getProjectAccess(prisma, userId, workspaceId);
  const tasks = await prisma.task.findMany({
    where: taskWhere(access, { assigned: true }, {
      assigneeId: userId,
      deletedAt: null,
      status: { notIn: [...TASK_TERMINAL] },
    }),
    select: {
      id: true,
      title: true,
      status: true,
      priority: true,
      dueDate: true,
      project: { select: { id: true, name: true, slug: true } },
    },
    orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
    take: 200,
  });

  const taskItems: WorkItem[] = tasks.map((t) => ({
    id: t.id,
    type: "task",
    title: t.title,
    parentName: t.project.name,
    parentHref: canOpen(access, { projectId: t.project.id }) ? `/__ws__/projects/${t.project.slug}` : "",
    status: t.status === "in_progress" ? "in_progress" : "ready",
    dueAt: t.dueDate?.toISOString() ?? null,
    priority: t.priority,
    completeAction: `/tasks/${t.id}`,
  }));

  // ── 2. Checklist run-items
  const checklistItems = await prisma.processChecklistRunItem.findMany({
    where: {
      assigneeId: userId,
      status: { in: ["ready", "in_progress"] },
      run: { workspaceId, status: "ACTIVE" },
    },
    select: {
      id: true,
      status: true,
      dueAt: true,
      item: { select: { title: true } },
      run: { select: { id: true, template: { select: { name: true } } } },
    },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
    take: 200,
  });

  const checklistItemsOut: WorkItem[] = checklistItems.map((ri) => ({
    id: ri.id,
    type: "checklist_item",
    title: ri.item.title,
    parentName: ri.run.template.name,
    parentHref: `/__ws__/process-checklist-runs/${ri.run.id}`,
    status: (ri.status === "in_progress" ? "in_progress" : "ready") as WorkItem["status"],
    dueAt: ri.dueAt?.toISOString() ?? null,
    priority: null,
    completeAction: `/process-checklist-run-items/${ri.id}/status`,
  }));

  // ── 3. Form-process instance active stages
  const instances = await prisma.formProcessInstance.findMany({
    where: {
      workspaceId,
      status: "ACTIVE",
      activeAssigneeIds: { has: userId },
    },
    select: {
      id: true,
      slaDeadline: true,
      template: { select: { name: true, nodes: true } },
      nodeStates: true,
      activeNodeRefs: true,
    },
    take: 100,
  });

  const stageItems: WorkItem[] = [];
  for (const inst of instances) {
    const nodes = (inst.template.nodes as Array<{
      ref: string;
      label: string;
      formId?: string;
      nodeType?: "form" | "project_step" | "checklist";
    }>) ?? [];
    const states = (inst.nodeStates as Array<{
      ref: string;
      status?: string;
      assigneeId?: string | null;
    }>) ?? [];
    const activeRefs = (inst.activeNodeRefs as string[]) ?? [];

    for (const ref of activeRefs) {
      const state = states.find((s) => s.ref === ref);
      const node = nodes.find((n) => n.ref === ref);
      if (!state || !node) continue;
      if (state.assigneeId !== userId) continue;
      // Skip project_step / checklist stages — the underlying tasks/items
      // already appear in this feed via sections 1 & 2. The stage row would
      // duplicate them.
      if (node.nodeType === "project_step" || node.nodeType === "checklist") continue;
      stageItems.push({
        id: `${inst.id}::${ref}`,
        type: "form_stage",
        title: node.label,
        parentName: inst.template.name,
        parentHref: `/__ws__/processes/instances/${inst.id}/process`,
        status: "ready",
        dueAt: inst.slaDeadline?.toISOString() ?? null,
        priority: null,
        // Form stages need field input — open the stage instead of one-click
        // complete. Empty completeAction signals the UI to navigate to detail.
        completeAction: "",
      });
    }
  }

  // Sort by due date asc, with no-due-date last; preserve insertion order otherwise.
  const all = [...taskItems, ...checklistItemsOut, ...stageItems];
  all.sort((a, b) => {
    if (!a.dueAt && !b.dueAt) return 0;
    if (!a.dueAt) return 1;
    if (!b.dueAt) return -1;
    return a.dueAt.localeCompare(b.dueAt);
  });

  return { items: all };
}
