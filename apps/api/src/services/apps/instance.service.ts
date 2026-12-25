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
import { publishProjectDeleted } from "../project-events.js";
import {
  appReader,
  CLOSED_REFUSED,
  mayAddPart,
  openParts,
  partsOfInstance,
  partsToDelete,
  seenInstance,
  type AppReader,
  type KeptPart,
  type SeenInstance,
} from "./parts.js";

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

/** One record as the person may see it: without name and project or page when that is closed to them (spec 086). */
async function seenBy(prisma: PrismaClient, reader: AppReader, row: InstanceRow): Promise<SeenInstance> {
  return seenInstance(rowToWire(row), await openParts(prisma, reader, partsOfInstance(row)));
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
): Promise<InstanceResult<{ items: Array<SeenInstance & { createdByName: string }>; nextCursor: string | null }>> {
  const guard = await loadAppForUse(prisma, appId, caller);
  if (!guard.ok) return guard;
  const reader = await appReader(prisma, caller.userId, guard.data.workspaceId);

  const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
  const status = query.status ?? "active";

  const rows = await prisma.appInstanceRecord.findMany({
    where: {
      appId,
      deletedAt: null,
      ...(status === "all" ? {} : { status }),
      ...(query.search
        ? { name: { contains: query.search, mode: "insensitive" as const }, id: { notIn: await closedInstances(prisma, reader, appId) } }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }],
    take: limit + 1,
    ...(query.cursor ? { skip: 1, cursor: { id: query.cursor } } : {}),
    include: { createdBy: { select: { name: true, email: true } } },
  });

  const hasMore = rows.length > limit;
  const isOpen = await openParts(prisma, reader, rows.flatMap(partsOfInstance));
  const items = rows.slice(0, limit).map((r) => ({
    ...seenInstance(rowToWire(r), isOpen),
    createdByName: r.createdBy?.name ?? r.createdBy?.email ?? "Unknown",
  }));
  const nextCursor = hasMore ? items[items.length - 1]?.id ?? null : null;

  return { ok: true, data: { items, nextCursor } };
}

/** Records whose name the person does not see: a search must not find them by it. */
async function closedInstances(prisma: PrismaClient, reader: AppReader, appId: string): Promise<string[]> {
  if (reader.projects.all) return [];
  const rows = await prisma.appInstanceRecord.findMany({
    where: { appId, deletedAt: null, OR: [{ projectId: { not: null } }, { pageId: { not: null } }] },
    select: { id: true, projectId: true, pageId: true },
  });
  const isOpen = await openParts(prisma, reader, rows.flatMap(partsOfInstance));
  return rows.filter((row) => !partsOfInstance(row).every(isOpen)).map((row) => row.id);
}

// ---------------------------------------------------------------------------
// Get with all primitives prefetched
// ---------------------------------------------------------------------------

export type InstanceWithPrimitives = {
  instance: SeenInstance;
  primitives: {
    formSubmission: unknown | null;
    project: unknown | null;
    processInstance: unknown | null;
    calendarEvents: unknown[];
    page: unknown | null;
  };
};

// Without the fields that name other projects and pages: where a form was filled in, what a process has made, and where a
// page stands (a shared page is open while its project is closed).
const SUBMISSION_SELECT = {
  id: true, formId: true, submitterId: true, values: true, status: true, language: true, createdAt: true, updatedAt: true,
} as const;
const PROCESS_SELECT = {
  id: true, templateId: true, status: true, activeNodeRefs: true, triggeredById: true, triggeredAt: true,
  slaDeadline: true, completedAt: true, cancelledAt: true, template: { select: { name: true } },
} as const;
const PAGE_SELECT = {
  id: true, workspaceId: true, title: true, icon: true, coverImageUrl: true, status: true, ownerId: true, createdAt: true, updatedAt: true,
} as const;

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

  // The ids of a closed project or page are gone from here on, so nothing below can load them.
  const wire = await seenBy(prisma, await appReader(prisma, caller.userId, guard.data.workspaceId), row);

  // Fan out to fetch primitives in parallel; null entries when the primitive is missing.
  const [formSubmission, project, processInstance, calendarEvents, page] = await Promise.all([
    wire.formSubmissionId
      ? prisma.formSubmission.findUnique({ where: { id: wire.formSubmissionId }, select: SUBMISSION_SELECT }).catch(() => null)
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
          select: PROCESS_SELECT,
        }).catch(() => null)
      : Promise.resolve(null),
    wire.calendarEventIds.length > 0
      ? prisma.calendarEvent.findMany({ where: { id: { in: wire.calendarEventIds } } }).catch(() => [])
      : Promise.resolve([]),
    wire.pageId
      ? prisma.page.findUnique({ where: { id: wire.pageId }, select: PAGE_SELECT }).catch(() => null)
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
  emitAppEvent(socketService, "app_instance:created", { workspaceId, appId, instance: { id: wire.id } });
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
): Promise<InstanceResult<SeenInstance>> {
  const guard = await loadAppForUse(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  const existing = await prisma.appInstanceRecord.findFirst({ where: { id: instanceId, appId, deletedAt: null } });
  if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Instance not found" } };
  const reader = await appReader(prisma, caller.userId, workspaceId);
  const seen = await seenBy(prisma, reader, existing);
  // Name and metadata are hidden then: a new value would replace something the person cannot see.
  if (seen.name === null && (input.name !== undefined || input.metadata !== undefined)) return { ok: false, error: CLOSED_REFUSED };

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

  if (changedFields.length === 0) return { ok: true, data: seen };

  const updated = await prisma.appInstanceRecord.update({ where: { id: instanceId }, data });
  emitAppEvent(socketService, "app_instance:updated", { workspaceId, appId, instance: { id: updated.id }, changedFields });
  return { ok: true, data: await seenBy(prisma, reader, updated) };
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
): Promise<InstanceResult<SeenInstance>> {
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

  const wsId = guard.data.workspaceId;
  const reader = await appReader(prisma, caller.userId, wsId);
  // Replacing a closed project or page would lose it and show the hidden name.
  if ((await seenBy(prisma, reader, existing)).name === null) return { ok: false, error: CLOSED_REFUSED };

  // Verify the primitive exists in the same workspace as the app, and that a project or page is open to the person
  let primitiveOk = false;
  switch (input.field) {
    case "formSubmissionId": {
      const r = await prisma.formSubmission.findUnique({ where: { id: input.primitiveId }, select: { form: { select: { workspaceId: true } } } });
      primitiveOk = !!r && !!r.form && r.form.workspaceId === wsId;
      break;
    }
    case "projectId":
      primitiveOk = await mayAddPart(prisma, caller.userId, wsId, { kind: "PROJECT", id: input.primitiveId });
      break;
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
    case "pageId":
      primitiveOk = await mayAddPart(prisma, caller.userId, wsId, { kind: "PAGE", id: input.primitiveId });
      break;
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

  emitAppEvent(socketService, "app_instance:pointer_populated", {
    workspaceId: wsId,
    appId,
    instanceId,
    field: input.field,
  });
  return { ok: true, data: rowToWire(updated) };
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
): Promise<
  InstanceResult<{ id: string; deletedAt: string; deletedPrimitives: Array<{ kind: string; id: string }>; keptPrimitives: KeptPart[] }>
> {
  const guard = await loadAppForUse(prisma, appId, caller);
  if (!guard.ok) return guard;
  if (!guard.data.canEdit) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Instance delete requires app edit permission" } };
  }

  const existing = await prisma.appInstanceRecord.findFirst({ where: { id: instanceId, appId, deletedAt: null } });
  if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Instance not found" } };

  const deletedAt = new Date();
  const deletedPrimitives: Array<{ kind: string; id: string }> = [];
  const { workspaceId } = guard.data;
  const { isDeleted, kept } = await partsToDelete(
    prisma,
    { userId: caller.userId, role: caller.role, workspaceId },
    cascadePrimitives === "all" ? partsOfInstance(existing) : [],
  );

  await prisma.$transaction(async (tx) => {
    await tx.appInstanceRecord.update({ where: { id: instanceId }, data: { deletedAt } });

    if (cascadePrimitives === "all") {
      const wire = rowToWire(existing);
      // Soft-delete each pointer's primitive when supported
      if (wire.projectId && isDeleted({ kind: "PROJECT", id: wire.projectId })) {
        try {
          await tx.project.update({ where: { id: wire.projectId }, data: { deletedAt, deletedById: caller.userId } });
          deletedPrimitives.push({ kind: "PROJECT", id: wire.projectId });
        } catch {}
      }
      if (wire.pageId && isDeleted({ kind: "PAGE", id: wire.pageId })) {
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

  for (const entry of deletedPrimitives) {
    if (entry.kind === "PAGE") notifyPageAccessChanged(entry.id);
    else if (entry.kind === "PROJECT") await publishProjectDeleted({ id: entry.id, workspaceId });
  }

  emitAppEvent(socketService, "app_instance:deleted", { workspaceId, appId, instanceId });

  return {
    ok: true,
    data: { id: instanceId, deletedAt: deletedAt.toISOString(), deletedPrimitives, keptPrimitives: kept },
  };
}
