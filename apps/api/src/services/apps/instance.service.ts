// AppInstanceRecord CRUD + read-with-primitives (feature 056-app-builder, US2).
//
// list — paginated by status, used by the dashboard
// getWithPrimitives — single-instance read that fans out into the underlying
//   primitive tables (form submission, project, process instance, calendar
//   events, page) and bundles them; powers the per-instance page
// createManually — manual instance creation (without firing the primary-action wire)
// update — name / status / metadata
// attachPointer — admin-grade tool to link an existing primitive to an instance
// delete — soft-delete with optional cascade

import type { MemberRole, PrismaClient } from "@prisma/client";
import type {
  AppInstanceRecord,
  AppInstanceStatus,
  AttachAppInstancePointerInput,
  CreateAppInstanceInput,
  UpdateAppInstanceInput,
} from "@axon/shared-types";
import { canEditApp, canUseApp, canViewApp } from "./permissions.js";
import { emitAppEvent } from "./socket-emit.js";
import type { SocketService } from "../../lib/socket-service.js";
import { notifyPageAccessChanged } from "../page/live/access-notify.js";

export type CallerCtx = { userId: string; role: MemberRole };

export type InstanceError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "VALIDATION_ERROR"; message: string }
  | { code: "INSTANCE_POINTER_INVALID"; message: string };

export type InstanceResult<T> = { ok: true; data: T } | { ok: false; error: InstanceError };

const VALID_POINTER_FIELDS = new Set<string>([
  "formSubmissionId",
  "projectId",
  "processInstanceId",
  "calendarEventIds",
  "pageId",
]);

// ---------------------------------------------------------------------------
// Wire conversion
// ---------------------------------------------------------------------------

type InstanceRow = {
  id: string;
  appId: string;
  name: string;
  status: string;
  formSubmissionId: string | null;
  projectId: string | null;
  processInstanceId: string | null;
  calendarEventIds: unknown;
  pageId: string | null;
  metadata: unknown;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
  deletedAt: Date | null;
};

function rowToWire(row: InstanceRow): AppInstanceRecord {
  return {
    id: row.id,
    appId: row.appId,
    name: row.name,
    status: row.status as AppInstanceStatus,
    formSubmissionId: row.formSubmissionId,
    projectId: row.projectId,
    processInstanceId: row.processInstanceId,
    calendarEventIds: Array.isArray(row.calendarEventIds) ? (row.calendarEventIds as string[]) : [],
    pageId: row.pageId,
    metadata: (row.metadata ?? {}) as Record<string, unknown>,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

// ---------------------------------------------------------------------------
// App lookup + permission gate
// ---------------------------------------------------------------------------

async function loadAppForUse(
  prisma: PrismaClient,
  appId: string,
  caller: CallerCtx,
): Promise<InstanceResult<{ workspaceId: string; canEdit: boolean }>> {
  const app = await prisma.app.findUnique({
    where: { id: appId },
    include: {
      permissions: { where: { userId: caller.userId }, select: { userId: true, level: true } },
    },
  });
  if (!app || app.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  const ctx = { createdById: app.createdById, editScope: app.editScope, useScope: app.useScope };
  if (!canViewApp({ userId: caller.userId, role: caller.role }, ctx, app.permissions)) {
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }
  if (!canUseApp({ userId: caller.userId, role: caller.role }, ctx, app.permissions)) {
    return { ok: false, error: { code: "FORBIDDEN", message: "You don't have permission to use this app" } };
  }
  const canEdit = canEditApp({ userId: caller.userId, role: caller.role }, ctx, app.permissions);
  return { ok: true, data: { workspaceId: app.workspaceId, canEdit } };
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export type ListInstancesQuery = {
  status?: AppInstanceStatus | "all";
  search?: string;
  cursor?: string;
  limit?: number;
};

export async function listInstances(
  prisma: PrismaClient,
  appId: string,
  caller: CallerCtx,
  query: ListInstancesQuery,
): Promise<InstanceResult<{ items: Array<AppInstanceRecord & { createdByName: string }>; nextCursor: string | null }>> {
  const guard = await loadAppForUse(prisma, appId, caller);
  if (!guard.ok) return guard;

  const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
  const status = query.status ?? "active";

  const rows = await prisma.appInstanceRecord.findMany({
    where: {
      appId,
      deletedAt: null,
      ...(status === "all" ? {} : { status }),
      ...(query.search ? { name: { contains: query.search, mode: "insensitive" as const } } : {}),
    },
    orderBy: [{ createdAt: "desc" }],
    take: limit + 1,
    ...(query.cursor ? { skip: 1, cursor: { id: query.cursor } } : {}),
    include: { createdBy: { select: { name: true, email: true } } },
  });

  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map((r) => ({
    ...rowToWire(r),
    createdByName: r.createdBy?.name ?? r.createdBy?.email ?? "Unknown",
  }));
  const nextCursor = hasMore ? items[items.length - 1]?.id ?? null : null;

  return { ok: true, data: { items, nextCursor } };
}

// ---------------------------------------------------------------------------
// Get with all primitives prefetched
// ---------------------------------------------------------------------------

export type InstanceWithPrimitives = {
  instance: AppInstanceRecord;
  primitives: {
    formSubmission: unknown | null;
    project: unknown | null;
    processInstance: unknown | null;
    calendarEvents: unknown[];
    page: unknown | null;
  };
};

export async function getInstanceWithPrimitives(
  prisma: PrismaClient,
  appId: string,
  instanceId: string,
  caller: CallerCtx,
): Promise<InstanceResult<InstanceWithPrimitives>> {
  const guard = await loadAppForUse(prisma, appId, caller);
  if (!guard.ok) return guard;

  const row = await prisma.appInstanceRecord.findFirst({
    where: { id: instanceId, appId, deletedAt: null },
  });
  if (!row) return { ok: false, error: { code: "NOT_FOUND", message: "Instance not found" } };

  const wire = rowToWire(row);

  // Fan out to fetch primitives in parallel; null entries when the primitive is missing.
  const [formSubmission, project, processInstance, calendarEvents, page] = await Promise.all([
    wire.formSubmissionId
      ? prisma.formSubmission.findUnique({ where: { id: wire.formSubmissionId } }).catch(() => null)
      : Promise.resolve(null),
    wire.projectId
      ? prisma.project.findUnique({
          where: { id: wire.projectId },
          include: { sections: { include: { _count: { select: { tasks: true } } } } },
        }).catch(() => null)
      : Promise.resolve(null),
    wire.processInstanceId
      ? prisma.formProcessInstance.findUnique({
          where: { id: wire.processInstanceId },
          include: { template: { select: { name: true } } },
        }).catch(() => null)
      : Promise.resolve(null),
    wire.calendarEventIds.length > 0
      ? prisma.calendarEvent.findMany({ where: { id: { in: wire.calendarEventIds } } }).catch(() => [])
      : Promise.resolve([]),
    wire.pageId
      ? prisma.page.findUnique({ where: { id: wire.pageId } }).catch(() => null)
      : Promise.resolve(null),
  ]);

  return {
    ok: true,
    data: {
      instance: wire,
      primitives: { formSubmission, project, processInstance, calendarEvents, page },
    },
  };
}

// ---------------------------------------------------------------------------
// Manual create (without firing the primary-action wire)
// ---------------------------------------------------------------------------

export async function createInstanceManually(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  input: CreateAppInstanceInput,
  caller: CallerCtx,
): Promise<InstanceResult<AppInstanceRecord>> {
  const guard = await loadAppForUse(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  const name = (input.name ?? "").trim();
  if (name.length < 1 || name.length > 200) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "name must be 1-200 chars" } };
  }

  const row = await prisma.appInstanceRecord.create({
    data: {
      appId,
      name,
      createdById: caller.userId,
      metadata: (input.metadata ?? {}) as never,
    },
  });
  const wire = rowToWire(row);
  emitAppEvent(socketService, "app_instance:created", { workspaceId, appId, instance: wire });
  return { ok: true, data: wire };
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export async function updateInstance(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  instanceId: string,
  input: UpdateAppInstanceInput,
  caller: CallerCtx,
): Promise<InstanceResult<AppInstanceRecord>> {
  const guard = await loadAppForUse(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  const existing = await prisma.appInstanceRecord.findFirst({ where: { id: instanceId, appId, deletedAt: null } });
  if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Instance not found" } };

  const data: Record<string, unknown> = {};
  const changedFields: string[] = [];

  if (input.name !== undefined) {
    const n = input.name.trim();
    if (n.length < 1 || n.length > 200) return { ok: false, error: { code: "VALIDATION_ERROR", message: "name must be 1-200 chars" } };
    data.name = n;
    changedFields.push("name");
  }
  if (input.status !== undefined) {
    if (!["active", "archived", "completed"].includes(input.status)) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "status must be active|archived|completed" } };
    }
    data.status = input.status;
    if (input.status === "archived") data.archivedAt = new Date();
    changedFields.push("status");
  }
  if (input.metadata !== undefined) {
    data.metadata = input.metadata;
    changedFields.push("metadata");
  }

  if (changedFields.length === 0) return { ok: true, data: rowToWire(existing) };

  const updated = await prisma.appInstanceRecord.update({ where: { id: instanceId }, data });
  const wire = rowToWire(updated);
  emitAppEvent(socketService, "app_instance:updated", { workspaceId, appId, instance: wire, changedFields });
  return { ok: true, data: wire };
}

// ---------------------------------------------------------------------------
// Attach a primitive to an instance pointer (admin-grade)
// ---------------------------------------------------------------------------

export async function attachPointer(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  instanceId: string,
  input: AttachAppInstancePointerInput,
  caller: CallerCtx,
): Promise<InstanceResult<AppInstanceRecord>> {
  const guard = await loadAppForUse(prisma, appId, caller);
  if (!guard.ok) return guard;
  if (!guard.data.canEdit) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Pointer attach requires app edit permission" } };
  }

  const existing = await prisma.appInstanceRecord.findFirst({ where: { id: instanceId, appId, deletedAt: null } });
  if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Instance not found" } };

  if (!VALID_POINTER_FIELDS.has(input.field)) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "field must be a valid pointer field" } };
  }
  if (!input.primitiveId || typeof input.primitiveId !== "string") {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "primitiveId required" } };
  }

  // Verify the primitive exists in the same workspace as the app
  const app = await prisma.app.findUnique({ where: { id: appId }, select: { workspaceId: true } });
  const wsId = app!.workspaceId;
  let primitiveOk = false;
  switch (input.field) {
    case "formSubmissionId": {
      const r = await prisma.formSubmission.findUnique({ where: { id: input.primitiveId }, select: { form: { select: { workspaceId: true } } } });
      primitiveOk = !!r && !!r.form && r.form.workspaceId === wsId;
      break;
    }
    case "projectId": {
      const r = await prisma.project.findUnique({ where: { id: input.primitiveId }, select: { workspaceId: true, deletedAt: true } });
      primitiveOk = !!r && !r.deletedAt && r.workspaceId === wsId;
      break;
    }
    case "processInstanceId": {
      const r = await prisma.formProcessInstance.findUnique({ where: { id: input.primitiveId }, select: { workspaceId: true } });
      primitiveOk = !!r && r.workspaceId === wsId;
      break;
    }
    case "calendarEventIds": {
      const r = await prisma.calendarEvent.findUnique({
        where: { id: input.primitiveId },
        select: { subCalendar: { select: { workspaceId: true } } },
      });
      primitiveOk = !!r && r.subCalendar.workspaceId === wsId;
      break;
    }
    case "pageId": {
      const r = await prisma.page.findUnique({ where: { id: input.primitiveId }, select: { workspaceId: true, deletedAt: true } });
      primitiveOk = !!r && !r.deletedAt && r.workspaceId === wsId;
      break;
    }
  }
  if (!primitiveOk) {
    return {
      ok: false,
      error: { code: "INSTANCE_POINTER_INVALID", message: `${input.field} primitive not found in this workspace` },
    };
  }

  // Apply
  let data: Record<string, unknown>;
  if (input.field === "calendarEventIds") {
    const existingIds = Array.isArray(existing.calendarEventIds) ? (existing.calendarEventIds as string[]) : [];
    if (existingIds.includes(input.primitiveId)) {
      // Already attached — no-op
      return { ok: true, data: rowToWire(existing) };
    }
    data = { calendarEventIds: [...existingIds, input.primitiveId] };
  } else {
    data = { [input.field]: input.primitiveId };
  }
  const updated = await prisma.appInstanceRecord.update({ where: { id: instanceId }, data });
  const wire = rowToWire(updated);

  emitAppEvent(socketService, "app_instance:pointer_populated", {
    workspaceId: wsId,
    appId,
    instanceId,
    field: input.field,
    primitiveId: input.primitiveId,
  });
  return { ok: true, data: wire };
}

// ---------------------------------------------------------------------------
// Delete (soft)
// ---------------------------------------------------------------------------

export async function deleteInstance(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  instanceId: string,
  cascadePrimitives: "none" | "all",
  caller: CallerCtx,
): Promise<InstanceResult<{ id: string; deletedAt: string; deletedPrimitives: Array<{ kind: string; id: string }> }>> {
  const guard = await loadAppForUse(prisma, appId, caller);
  if (!guard.ok) return guard;
  if (!guard.data.canEdit) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Instance delete requires app edit permission" } };
  }

  const existing = await prisma.appInstanceRecord.findFirst({ where: { id: instanceId, appId, deletedAt: null } });
  if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Instance not found" } };

  const deletedAt = new Date();
  const deletedPrimitives: Array<{ kind: string; id: string }> = [];

  await prisma.$transaction(async (tx) => {
    await tx.appInstanceRecord.update({ where: { id: instanceId }, data: { deletedAt } });

    if (cascadePrimitives === "all") {
      const wire = rowToWire(existing);
      // Soft-delete each pointer's primitive when supported
      if (wire.projectId) {
        try {
          await tx.project.update({ where: { id: wire.projectId }, data: { deletedAt, deletedById: caller.userId } });
          deletedPrimitives.push({ kind: "PROJECT", id: wire.projectId });
        } catch {}
      }
      if (wire.pageId) {
        try {
          await tx.page.update({ where: { id: wire.pageId }, data: { deletedAt, deletedById: caller.userId } });
          deletedPrimitives.push({ kind: "PAGE", id: wire.pageId });
        } catch {}
      }
      if (wire.formSubmissionId) {
        try {
          await tx.formSubmission.delete({ where: { id: wire.formSubmissionId } });
          deletedPrimitives.push({ kind: "FORM_SUBMISSION", id: wire.formSubmissionId });
        } catch {}
      }
      // Calendar events + process instance: leave for v1 (deletion semantics
      // cross too many systems; admins can clean those up separately).
    }
  });

  for (const entry of deletedPrimitives) if (entry.kind === "PAGE") notifyPageAccessChanged(entry.id);

  const wsApp = await prisma.app.findUnique({ where: { id: appId }, select: { workspaceId: true } });
  emitAppEvent(socketService, "app_instance:deleted", {
    workspaceId: wsApp!.workspaceId,
    appId,
    instanceId,
  });

  return {
    ok: true,
    data: { id: instanceId, deletedAt: deletedAt.toISOString(), deletedPrimitives },
  };
}
