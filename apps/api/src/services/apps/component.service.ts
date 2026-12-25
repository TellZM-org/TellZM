// AppComponent CRUD service (feature 056-app-builder).
//
// addComponent  — references an existing primitive
// updateComponent — label / config / sortOrder only (kind + primitiveId are immutable)
// deleteComponent — cascade-delete via the FK on AppWire.sourceComponentId / targetComponentId
// reorderComponents — bulk re-order
//
// Validates per-kind that the primitive id resolves to an existing record in
// the workspace. Bumps `app.designVersion` on structural changes.

import type { MemberRole, PrismaClient } from "@prisma/client";
import type {
  AppComponent,
  AppComponentKind,
  CreateAppComponentInput,
  UpdateAppComponentInput,
} from "@axon/shared-types";
import { canEditApp, canViewApp } from "./permissions.js";
import { emitAppEvent } from "./socket-emit.js";
import type { SocketService } from "../../lib/socket-service.js";
import { appReader, CLOSED_REFUSED, mayAddPart, openParts, partsOfComponent, seenComponent, type AppReader, type SeenComponent } from "./parts.js";

export type CallerCtx = { userId: string; role: MemberRole };

export type ComponentError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "VALIDATION_ERROR"; message: string }
  | { code: "BROKEN_PRIMITIVE_REFERENCE"; message: string };

export type ComponentResult<T> = { ok: true; data: T } | { ok: false; error: ComponentError };

// ---------------------------------------------------------------------------
// Wire conversion
// ---------------------------------------------------------------------------

type ComponentRow = {
  id: string;
  appId: string;
  kind: AppComponentKind;
  primitiveId: string;
  label: string;
  sortOrder: number;
  config: unknown;
  createdByApp: boolean;
  createdAt: Date;
  updatedAt: Date;
};

function rowToWire(row: ComponentRow): AppComponent {
  return {
    id: row.id,
    appId: row.appId,
    kind: row.kind,
    primitiveId: row.primitiveId,
    label: row.label,
    sortOrder: row.sortOrder,
    config: (row.config ?? {}) as Record<string, unknown>,
    createdByApp: row.createdByApp,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// App lookup + permission gate (used by every mutation in this file)
// ---------------------------------------------------------------------------

async function loadAppForEdit(
  prisma: PrismaClient,
  appId: string,
  caller: CallerCtx,
): Promise<ComponentResult<{ workspaceId: string; createdById: string; editScope: string; useScope: string }>> {
  const app = await prisma.app.findUnique({
    where: { id: appId },
    include: {
      permissions: { where: { userId: caller.userId }, select: { userId: true, level: true } },
    },
  });
  if (!app || app.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }
  const ctx = { createdById: app.createdById, editScope: app.editScope, useScope: app.useScope };
  if (!canViewApp({ userId: caller.userId, role: caller.role }, ctx, app.permissions)) {
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }
  if (!canEditApp({ userId: caller.userId, role: caller.role }, ctx, app.permissions)) {
    return { ok: false, error: { code: "FORBIDDEN", message: "You don't have permission to edit this app" } };
  }
  return {
    ok: true,
    data: {
      workspaceId: app.workspaceId,
      createdById: app.createdById,
      editScope: app.editScope,
      useScope: app.useScope,
    },
  };
}

// ---------------------------------------------------------------------------
// Primitive existence + workspace check
// ---------------------------------------------------------------------------

async function verifyPrimitiveInWorkspace(
  prisma: PrismaClient,
  kind: AppComponentKind,
  primitiveId: string,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  switch (kind) {
    case "FORM": {
      const r = await prisma.form.findUnique({ where: { id: primitiveId }, select: { workspaceId: true, deletedAt: true } });
      return !!r && !r.deletedAt && r.workspaceId === workspaceId;
    }
    case "PROJECT":
    case "PAGE":
      return mayAddPart(prisma, userId, workspaceId, { kind, id: primitiveId });
    case "PROCESS": {
      const r = await prisma.formProcessTemplate.findUnique({ where: { id: primitiveId }, select: { workspaceId: true, status: true } });
      return !!r && r.workspaceId === workspaceId;
    }
    case "SUB_CALENDAR": {
      const r = await prisma.subCalendar.findUnique({ where: { id: primitiveId }, select: { workspaceId: true, deletedAt: true } });
      return !!r && !r.deletedAt && r.workspaceId === workspaceId;
    }
    case "WORKFLOW": {
      const r = await prisma.workflow.findUnique({ where: { id: primitiveId }, select: { workspaceId: true } });
      return !!r && r.workspaceId === workspaceId;
    }
  }
}

// ---------------------------------------------------------------------------
// List (read)
// ---------------------------------------------------------------------------

export async function listComponents(
  prisma: PrismaClient,
  appId: string,
  reader: AppReader,
): Promise<SeenComponent[]> {
  const rows = await prisma.appComponent.findMany({
    where: { appId },
    orderBy: { sortOrder: "asc" },
  });
  const components = rows.map(rowToWire);
  const isOpen = await openParts(prisma, reader, components.flatMap(partsOfComponent));
  return components.map((component) => seenComponent(component, isOpen));
}

// ---------------------------------------------------------------------------
// Add
// ---------------------------------------------------------------------------

export async function addComponent(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  input: CreateAppComponentInput,
  caller: CallerCtx,
): Promise<ComponentResult<AppComponent>> {
  const guard = await loadAppForEdit(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  const label = (input.label ?? "").trim();
  if (label.length < 1 || label.length > 80) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "label must be 1-80 chars" } };
  }
  if (!input.primitiveId || typeof input.primitiveId !== "string") {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "primitiveId required" } };
  }

  const exists = await verifyPrimitiveInWorkspace(prisma, input.kind, input.primitiveId, workspaceId, caller.userId);
  if (!exists) {
    return {
      ok: false,
      error: {
        code: "BROKEN_PRIMITIVE_REFERENCE",
        message: `${input.kind} primitive ${input.primitiveId} not found in this workspace`,
      },
    };
  }

  // Find next sort order
  const max = await prisma.appComponent.findFirst({
    where: { appId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  const sortOrder = (max?.sortOrder ?? 0) + 1;

  try {
    const row = await prisma.appComponent.create({
      data: {
        appId,
        kind: input.kind,
        primitiveId: input.primitiveId,
        label,
        sortOrder,
        config: (input.config ?? {}) as never,
      },
    });

    // Bump designVersion
    await prisma.app.update({
      where: { id: appId },
      data: { designVersion: { increment: 1 } },
    });

    const wire = rowToWire(row);
    emitAppEvent(socketService, "app_component:created", { workspaceId, appId, component: { id: wire.id } });
    return { ok: true, data: wire };
  } catch (err) {
    // P2002 unique constraint — primitive already added as this kind to this app
    if ((err as { code?: string }).code === "P2002") {
      return {
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "This primitive is already a component on this app",
        },
      };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export async function updateComponent(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  componentId: string,
  input: UpdateAppComponentInput,
  caller: CallerCtx,
): Promise<ComponentResult<SeenComponent>> {
  const guard = await loadAppForEdit(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  const existing = await prisma.appComponent.findFirst({ where: { id: componentId, appId } });
  if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Component not found" } };
  const isOpen = await openParts(prisma, await appReader(prisma, caller.userId, workspaceId), partsOfComponent(existing));
  const seen = seenComponent(rowToWire(existing), isOpen);
  // Label and settings are hidden then: a new value would replace something the person cannot see.
  if (seen.label === null && (input.label !== undefined || input.config !== undefined)) return { ok: false, error: CLOSED_REFUSED };

  const data: Record<string, unknown> = {};
  const changedFields: string[] = [];
  let structuralChange = false;

  if (input.label !== undefined) {
    const l = input.label.trim();
    if (l.length < 1 || l.length > 80) return { ok: false, error: { code: "VALIDATION_ERROR", message: "label must be 1-80 chars" } };
    data.label = l;
    changedFields.push("label");
  }
  if (input.config !== undefined) {
    data.config = input.config;
    changedFields.push("config");
  }
  if (input.sortOrder !== undefined) {
    data.sortOrder = input.sortOrder;
    changedFields.push("sortOrder");
    structuralChange = true;
  }

  if (changedFields.length === 0) {
    return { ok: true, data: seen };
  }

  const updated = await prisma.appComponent.update({ where: { id: componentId }, data });
  if (structuralChange) {
    await prisma.app.update({
      where: { id: appId },
      data: { designVersion: { increment: 1 } },
    });
  }

  const wire = rowToWire(updated);
  emitAppEvent(socketService, "app_component:updated", { workspaceId, appId, component: { id: wire.id }, changedFields });
  return { ok: true, data: seenComponent(wire, isOpen) };
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

export async function deleteComponent(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  componentId: string,
  caller: CallerCtx,
): Promise<ComponentResult<{ id: string }>> {
  const guard = await loadAppForEdit(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  const existing = await prisma.appComponent.findFirst({ where: { id: componentId, appId } });
  if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Component not found" } };

  await prisma.$transaction(async (tx) => {
    // Cascade: AppWires referencing this component are deleted via the FK
    // (onDelete: Cascade in schema.prisma). No manual wire cleanup needed.
    await tx.appComponent.delete({ where: { id: componentId } });
    await tx.app.update({
      where: { id: appId },
      data: { designVersion: { increment: 1 } },
    });
  });

  emitAppEvent(socketService, "app_component:deleted", { workspaceId, appId, componentId });
  return { ok: true, data: { id: componentId } };
}

// ---------------------------------------------------------------------------
// Bulk reorder
// ---------------------------------------------------------------------------

export async function reorderComponents(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  items: Array<{ id: string; sortOrder: number }>,
  caller: CallerCtx,
): Promise<ComponentResult<{ count: number }>> {
  const guard = await loadAppForEdit(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  // Verify all ids belong to this app
  const existingIds = await prisma.appComponent.findMany({
    where: { appId, id: { in: items.map((i) => i.id) } },
    select: { id: true },
  });
  if (existingIds.length !== items.length) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "One or more component ids don't belong to this app" } };
  }

  await prisma.$transaction(
    items.map((item) =>
      prisma.appComponent.update({
        where: { id: item.id },
        data: { sortOrder: item.sortOrder },
      }),
    ),
  );

  emitAppEvent(socketService, "app_component:reordered", { workspaceId, appId, order: items });
  return { ok: true, data: { count: items.length } };
}
