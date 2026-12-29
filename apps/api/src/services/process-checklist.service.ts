/**
 * Process Checklist — tree-of-tasks process with explicit dependencies.
 *
 * Templates are reusable; runs hold the runtime state. Each run item is
 * "blocked" until its dependencies (and parent's first eligible activation)
 * complete; on becoming "ready" the assignee is notified once.
 */
import { capabilityName } from "@axon/shared-types";
import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../lib/service-result.js";
import type { WorkspaceResolver } from "../lib/workspace-guard.js";
import { refuseWithoutRight } from "./administrators.js";
import { decideScopedAccess } from "./permission-resolver.service.js";
import { PERSON } from "../lib/person-select.js";

// ─── Types ───────────────────────────────────────────────────

export type ChecklistItemInput = {
  /** Stable client-side id used to wire dependsOn references in the same payload. */
  clientId: string;
  parentClientId?: string | null;
  position?: number;
  title: string;
  description?: string | null;
  assigneeId?: string | null;
  durationHours?: number | null;
  dependsOn?: string[]; // clientIds of items this depends on
};

export type CreateTemplateInput = {
  workspaceId: string;
  createdById: string;
  name: string;
  description?: string | null;
  items: ChecklistItemInput[];
};

export type UpdateTemplateInput = {
  templateId: string;
  name?: string;
  description?: string | null;
  isActive?: boolean;
  archivedAt?: Date | null;
  /** Full replace of items + dependencies. Existing run items keep pointing at
   *  old item ids (cascade-deleted on item deletion); new runs use the new tree. */
  items?: ChecklistItemInput[];
};

// ─── Authorization ───────────────────────────────────────────
// Helpers return null on success, or an error envelope on failure — so callers
// can `if (err) return err;` and TS narrows cleanly to the success path.

type AuthError = { error: "FORBIDDEN"; message: string };

// Workspace resolvers for the route plugin's workspaceGuard (spec 078 §2).
// These models have no resolver in lib/workspace-guard.ts, so the lookups live
// here per the standing instruction (one query each; null on missing row).
export const resolveChecklistTemplate: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.processChecklistTemplate.findUnique({
    where: { id },
    select: { workspaceId: true, createdById: true },
  });
  return row ? { workspaceId: row.workspaceId, ownerId: row.createdById } : null;
};

export const resolveChecklistRun: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.processChecklistRun.findUnique({
    where: { id },
    select: { workspaceId: true, templateId: true },
  });
  return row ? { workspaceId: row.workspaceId, parentId: row.templateId } : null;
};

export const resolveChecklistRunItem: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.processChecklistRunItem.findUnique({
    where: { id },
    select: { runId: true, run: { select: { workspaceId: true } } },
  });
  return row ? { workspaceId: row.run.workspaceId, parentId: row.runId } : null;
};

async function requireMember(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<AuthError | null> {
  const m = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!m) return { error: "FORBIDDEN", message: "Not a workspace member" };
  return null;
}

/**
 * Scope check for acting on run items (spec 078 T209). Workspace owners and
 * admins are not limited; everyone else needs `act_on_process_stages` at a
 * scope that reaches every owner named.
 */
async function requireItemInScope(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  ownerIds: Array<string | null>,
): Promise<AuthError | null> {
  const decision = await decideScopedAccess(prisma, userId, workspaceId, "act_on_process_stages", ownerIds);
  if (decision === "allowed") return null;
  return {
    error: "FORBIDDEN",
    message:
      decision === "no_capability"
        ? `Your role does not include "${capabilityName("act_on_process_stages")}".`
        : "Your role allows acting only on items that are yours or your team's",
  };
}

/** The right to change (or delete) processes; for a checklist that exists it has to reach the person who made it. */
async function refuseChecklistChange(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  maker?: { createdById: string | null },
  right: "edit_processes" | "delete_processes" = "edit_processes",
): Promise<AuthError | null> {
  const refused = await refuseWithoutRight(prisma, { workspaceId, userId }, right);
  if (refused || maker === undefined) return refused;
  if ((await decideScopedAccess(prisma, userId, workspaceId, right, [maker.createdById])) === "allowed") return null;
  return { error: "FORBIDDEN", message: "Your role allows changing only checklists that are yours or your team's" };
}

// ─── Template CRUD ───────────────────────────────────────────

export async function listTemplates(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  opts: { includeArchived?: boolean } = {},
) {
  const memberErr = await requireMember(prisma, workspaceId, userId);
  if (memberErr) return memberErr;
  const rows = await prisma.processChecklistTemplate.findMany({
    where: { workspaceId, ...(opts.includeArchived ? {} : { archivedAt: null }) },
    orderBy: { createdAt: "desc" },
    include: {
      _count: { select: { items: true, runs: true } },
      createdBy: { select: PERSON },
    },
  });
  return { data: rows };
}

export async function getTemplate(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
) {
  const t = await prisma.processChecklistTemplate.findUnique({
    where: { id: templateId },
    include: {
      items: {
        orderBy: [{ position: "asc" }],
        include: {
          assignee: { select: PERSON },
          outgoingDeps: { select: { dependsOnId: true } },
        },
      },
    },
  });
  if (!t) return { error: "NOT_FOUND" as const, message: "Template not found" };
  const memberErr = await requireMember(prisma, t.workspaceId, userId);
  if (memberErr) return memberErr;
  return { data: t };
}

export async function createTemplate(
  prisma: PrismaClient,
  input: CreateTemplateInput,
): Promise<ServiceResult<{ id: string }>> {
  const authErr = await refuseChecklistChange(prisma, input.workspaceId, input.createdById);
  if (authErr) return authErr;
  const created = await prisma.$transaction(async (tx) => {
    const t = await tx.processChecklistTemplate.create({
      data: {
        workspaceId: input.workspaceId,
        name: input.name,
        description: input.description ?? null,
        createdById: input.createdById,
      },
    });
    await materializeItems(tx, t.id, input.items);
    return t;
  });
  return { data: { id: created.id } };
}

export async function updateTemplate(
  prisma: PrismaClient,
  userId: string,
  patch: UpdateTemplateInput,
): Promise<ServiceResult<{ id: string }>> {
  const t = await prisma.processChecklistTemplate.findUnique({ where: { id: patch.templateId } });
  if (!t) return { error: "NOT_FOUND" as const, message: "Template not found" };
  const authErr = await refuseChecklistChange(prisma, t.workspaceId, userId, t);
  if (authErr) return authErr;

  await prisma.$transaction(async (tx) => {
    const data: Prisma.ProcessChecklistTemplateUpdateInput = {};
    if (patch.name !== undefined) data.name = patch.name;
    if (patch.description !== undefined) data.description = patch.description;
    if (patch.isActive !== undefined) data.isActive = patch.isActive;
    if (patch.archivedAt !== undefined) data.archivedAt = patch.archivedAt;
    if (Object.keys(data).length > 0) {
      await tx.processChecklistTemplate.update({ where: { id: patch.templateId }, data });
    }
    if (patch.items) {
      // Full replace: delete existing items (cascades to deps), recreate.
      await tx.processChecklistItem.deleteMany({ where: { templateId: patch.templateId } });
      await materializeItems(tx, patch.templateId, patch.items);
    }
  });
  return { data: { id: patch.templateId } };
}

export async function deleteTemplate(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const t = await prisma.processChecklistTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND" as const, message: "Template not found" };
  const authErr = await refuseChecklistChange(prisma, t.workspaceId, userId, t, "delete_processes");
  if (authErr) return authErr;
  await prisma.processChecklistTemplate.delete({ where: { id: templateId } });
  return { data: { deleted: true } };
}

// Helper — turn the client-shaped items[] payload into rows + dep junction.
async function materializeItems(
  tx: Prisma.TransactionClient,
  templateId: string,
  items: ChecklistItemInput[],
) {
  // First pass — create all items, mapping clientId → real id (preserving order of payload).
  const idMap = new Map<string, string>();
  for (const [idx, raw] of items.entries()) {
    const created = await tx.processChecklistItem.create({
      data: {
        templateId,
        position: raw.position ?? idx,
        title: raw.title,
        description: raw.description ?? null,
        assigneeId: raw.assigneeId ?? null,
        durationHours: raw.durationHours ?? null,
        // parent linked in second pass after we know all ids
      },
    });
    idMap.set(raw.clientId, created.id);
  }
  // Second pass — set parents + create deps.
  for (const raw of items) {
    const id = idMap.get(raw.clientId);
    if (!id) continue;
    if (raw.parentClientId) {
      const parentId = idMap.get(raw.parentClientId);
      if (parentId) await tx.processChecklistItem.update({ where: { id }, data: { parentId } });
    }
    if (raw.dependsOn?.length) {
      for (const dep of raw.dependsOn) {
        const dependsOnId = idMap.get(dep);
        if (!dependsOnId || dependsOnId === id) continue;
        await tx.processChecklistItemDep.create({
          data: { itemId: id, dependsOnId },
        }).catch(() => {/* ignore unique-constraint duplicates */});
      }
    }
  }
}

// ─── Runs ────────────────────────────────────────────────────

export async function startRun(
  prisma: PrismaClient,
  args: {
    templateId: string;
    startedById: string;
    sourceFormProcessInstanceId?: string | null;
    sourceNodeRef?: string | null;
  },
): Promise<ServiceResult<{ runId: string; itemsReady: number }>> {
  const t = await prisma.processChecklistTemplate.findUnique({
    where: { id: args.templateId },
    include: {
      items: { include: { outgoingDeps: { select: { dependsOnId: true } } } },
    },
  });
  if (!t) return { error: "NOT_FOUND" as const, message: "Template not found" };
  if (t.archivedAt || !t.isActive) {
    return { error: "BAD_REQUEST" as const, message: "Template is archived or inactive" };
  }
  const memberErr = await requireMember(prisma, t.workspaceId, args.startedById);
  if (memberErr) return memberErr;

  // Spec 078: the source process instance is named in the request BODY, which
  // the URL-id guard cannot see — it must belong to the template's workspace.
  // Same 404 as a missing instance so a probe learns nothing.
  if (args.sourceFormProcessInstanceId) {
    const src = await prisma.formProcessInstance.findUnique({
      where: { id: args.sourceFormProcessInstanceId },
      select: { workspaceId: true },
    });
    if (!src || src.workspaceId !== t.workspaceId) {
      return { error: "NOT_FOUND" as const, message: "Source process instance not found" };
    }
  }

  const { runId } = await prisma.$transaction(async (tx) => {
    const run = await tx.processChecklistRun.create({
      data: {
        templateId: t.id,
        workspaceId: t.workspaceId,
        startedById: args.startedById,
        sourceFormProcessInstanceId: args.sourceFormProcessInstanceId ?? null,
        sourceNodeRef: args.sourceNodeRef ?? null,
      },
    });
    // Snapshot items into RunItem rows. Status starts blocked unless no deps.
    for (const item of t.items) {
      const hasDeps = item.outgoingDeps.length > 0;
      await tx.processChecklistRunItem.create({
        data: {
          runId: run.id,
          itemId: item.id,
          assigneeId: item.assigneeId ?? null,
          status: hasDeps ? "blocked" : "ready",
          dueAt: !hasDeps && item.durationHours
            ? new Date(Date.now() + item.durationHours * 3600000)
            : null,
        },
      });
    }
    return { runId: run.id };
  });

  // Notify newly-ready items (items with no deps).
  const readyCount = await notifyReadyItems(prisma, runId);
  return { data: { runId, itemsReady: readyCount } };
}

export async function getRun(
  prisma: PrismaClient,
  runId: string,
  userId: string,
) {
  const run = await prisma.processChecklistRun.findUnique({
    where: { id: runId },
    include: {
      template: { select: { id: true, name: true } },
      items: {
        orderBy: [{ item: { position: "asc" } }, { id: "asc" }],
        include: {
          item: {
            include: { outgoingDeps: { select: { dependsOnId: true } } },
          },
          assignee: { select: PERSON },
        },
      },
      startedBy: { select: PERSON },
    },
  });
  if (!run) return { error: "NOT_FOUND" as const, message: "Run not found" };
  const memberErr = await requireMember(prisma, run.workspaceId, userId);
  if (memberErr) return memberErr;
  return { data: run };
}

export async function listRuns(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  opts: { templateId?: string; status?: string } = {},
) {
  const memberErr = await requireMember(prisma, workspaceId, userId);
  if (memberErr) return memberErr;
  const rows = await prisma.processChecklistRun.findMany({
    where: {
      workspaceId,
      ...(opts.templateId ? { templateId: opts.templateId } : {}),
      ...(opts.status ? { status: opts.status } : {}),
    },
    orderBy: { startedAt: "desc" },
    include: {
      template: { select: { id: true, name: true } },
      startedBy: { select: PERSON },
      items: { select: { status: true } },
    },
  });
  return {
    data: rows.map(({ items, ...run }) => ({
      ...run,
      progress: {
        done: items.filter((i) => i.status === "completed" || i.status === "skipped").length,
        total: items.length,
      },
    })),
  };
}

// ─── Item state changes ──────────────────────────────────────

export async function setRunItemStatus(
  prisma: PrismaClient,
  args: {
    runItemId: string;
    actorUserId: string;
    nextStatus: "in_progress" | "completed" | "skipped";
  },
): Promise<ServiceResult<{ runId: string; cascadedReady: string[]; runCompleted: boolean }>> {
  const ri = await prisma.processChecklistRunItem.findUnique({
    where: { id: args.runItemId },
    include: { run: true, item: { select: { assigneeId: true } } },
  });
  if (!ri) return { error: "NOT_FOUND" as const, message: "Run item not found" };
  const memberErr = await requireMember(prisma, ri.run.workspaceId, args.actorUserId);
  if (memberErr) return memberErr;
  // Spec 078 T209 — `act_on_process_stages` is scoped. An item belongs to its
  // assignee (the run-time override, else the template's default); an
  // unassigned item belongs to the person who started the run.
  //
  // Spec 078 T225 — the item's own assignee may always act on it, like a
  // process step, where the assignee needs no capability
  // (requireStageActor). The route's capability right was removed so this
  // rule — not the guard — decides.
  const effectiveAssignee = ri.assigneeId ?? ri.item.assigneeId ?? null;
  if (effectiveAssignee !== args.actorUserId) {
    const scopeErr = await requireItemInScope(prisma, ri.run.workspaceId, args.actorUserId, [
      effectiveAssignee ?? ri.run.startedById,
    ]);
    if (scopeErr) return scopeErr;
  }
  if (ri.run.status !== "ACTIVE") {
    return { error: "BAD_REQUEST" as const, message: `Run is ${ri.run.status}` };
  }
  if (ri.status === "blocked" && args.nextStatus !== "skipped") {
    return { error: "BAD_REQUEST" as const, message: "Item is still blocked by its dependencies" };
  }

  const now = new Date();
  await prisma.processChecklistRunItem.update({
    where: { id: ri.id },
    data: {
      status: args.nextStatus,
      ...(args.nextStatus === "in_progress" && !ri.startedAt ? { startedAt: now } : {}),
      ...(args.nextStatus === "completed" || args.nextStatus === "skipped"
        ? { completedAt: now, completedById: args.actorUserId }
        : {}),
    },
  });

  let cascaded: string[] = [];
  let runCompleted = false;

  if (args.nextStatus === "completed" || args.nextStatus === "skipped") {
    // Re-evaluate all blocked items in this run. Anything whose deps are now
    // all complete/skipped becomes ready and gets notified.
    cascaded = await recomputeReadiness(prisma, ri.runId);

    // If every item is completed/skipped, mark the run done.
    const remaining = await prisma.processChecklistRunItem.count({
      where: { runId: ri.runId, status: { notIn: ["completed", "skipped"] } },
    });
    if (remaining === 0) {
      await prisma.processChecklistRun.update({
        where: { id: ri.runId },
        data: { status: "COMPLETED", completedAt: now },
      });
      runCompleted = true;
      // Hook back into the FormProcess engine if this run was spawned by a node.
      if (ri.run.sourceFormProcessInstanceId && ri.run.sourceNodeRef) {
        try {
          const { onChecklistRunCompleted } = await import("./form-process/engine.service.js");
          await onChecklistRunCompleted(prisma, {
            runId: ri.runId,
            instanceId: ri.run.sourceFormProcessInstanceId,
            nodeRef: ri.run.sourceNodeRef,
          });
        } catch (err) {
          console.error("[checklist] engine advance failed:", err);
        }
      }
    }
  }

  return { data: { runId: ri.runId, cascadedReady: cascaded, runCompleted } };
}

// ─── Readiness + notifications ───────────────────────────────

/**
 * Walk every blocked item in the run; mark as ready any whose dependencies
 * are now all completed/skipped, then notify each newly-ready assignee
 * (deduped via notifiedAt).
 */
async function recomputeReadiness(
  prisma: PrismaClient,
  runId: string,
): Promise<string[]> {
  const blocked = await prisma.processChecklistRunItem.findMany({
    where: { runId, status: "blocked" },
    include: {
      item: { include: { outgoingDeps: { select: { dependsOnId: true } } } },
    },
  });
  if (blocked.length === 0) return [];

  // Need the per-item completion map for this run.
  const allItems = await prisma.processChecklistRunItem.findMany({
    where: { runId },
    select: { itemId: true, status: true },
  });
  const doneSet = new Set(
    allItems.filter((r) => r.status === "completed" || r.status === "skipped").map((r) => r.itemId),
  );

  const newlyReady: string[] = [];
  for (const ri of blocked) {
    const depIds = ri.item.outgoingDeps.map((d) => d.dependsOnId);
    const allDepsDone = depIds.every((d) => doneSet.has(d));
    if (allDepsDone) {
      const due = ri.item.durationHours
        ? new Date(Date.now() + ri.item.durationHours * 3600000)
        : null;
      await prisma.processChecklistRunItem.update({
        where: { id: ri.id },
        data: { status: "ready", dueAt: due },
      });
      newlyReady.push(ri.id);
    }
  }
  if (newlyReady.length > 0) {
    await notifyReadyItems(prisma, runId);
  }
  return newlyReady;
}

/**
 * Notify the assignee of every "ready" item that hasn't been notified yet.
 * Idempotent — uses notifiedAt as the dedupe key. Routes through the
 * centralized dispatcher so workspace admins can configure which channels
 * fire for `checklist_item_ready` (in-app, email, slack, …).
 */
async function notifyReadyItems(prisma: PrismaClient, runId: string): Promise<number> {
  const due = await prisma.processChecklistRunItem.findMany({
    where: { runId, status: "ready", notifiedAt: null, assigneeId: { not: null } },
    include: {
      item: { select: { title: true, description: true } },
      run: { select: { template: { select: { name: true } }, workspaceId: true } },
    },
  });
  const { dispatchNotification } = await import("./notification-dispatcher.service.js");
  for (const ri of due) {
    await dispatchNotification(prisma, {
      typeKey: "checklist_item_ready",
      userId: ri.assigneeId!,
      workspaceId: ri.run.workspaceId,
      about: { workspaceId: ri.run.workspaceId },
      title: `${ri.run.template.name} — ${ri.item.title}`,
      body: ri.item.description ?? "Ready to start",
      data: {
        runId,
        runItemId: ri.id,
        itemTitle: ri.item.title,
        dueAt: ri.dueAt?.toISOString() ?? null,
      },
    });
    await prisma.processChecklistRunItem.update({
      where: { id: ri.id },
      data: { notifiedAt: new Date() },
    });
  }
  return due.length;
}
