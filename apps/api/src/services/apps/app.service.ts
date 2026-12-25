// App CRUD service (feature 056-app-builder).
//
// Implements list / get / create / update / delete / duplicate for the App
// entity. Permission gates via ./permissions. Bumps `designVersion` on
// structural changes. Soft-deletes on delete (cascade to components / wires /
// instances via the FKs in schema.prisma).

import type { MemberRole, PrismaClient } from "@prisma/client";
import type {
  App,
  AppPermission,
  AppSummary,
  CreateAppInput,
  UpdateAppInput,
} from "@axon/shared-types";
import {
  canChangeAppScope,
  canCreateApp,
  canEditApp,
  canViewApp,
} from "./permissions.js";
import {
  emitAppEvent,
} from "./socket-emit.js";
import type { SocketService } from "../../lib/socket-service.js";
import { notifyPageAccessChanged } from "../page/live/access-notify.js";
import { publishProjectDeleted } from "../project-events.js";
import { appReader, openParts, partsOfComponent, partsOfWire, partsToDelete, type KeptPart } from "./parts.js";

export type CallerCtx = { userId: string; role: MemberRole };

export type AppError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "GUEST_NOT_ALLOWED"; message: string }
  | { code: "SCOPE_TRANSITION_NOT_ALLOWED"; message: string }
  | { code: "VALIDATION_ERROR"; message: string }
  | { code: "PRIMARY_ACTION_CONFLICT"; message: string };

export type AppResult<T> = { ok: true; data: T } | { ok: false; error: AppError };

const COLOR_RX = /^#[0-9A-Fa-f]{6}$/;
const SLUG_RX = /^[a-z0-9-]+$/;

// ---------------------------------------------------------------------------
// Wire conversion
// ---------------------------------------------------------------------------

type AppRow = {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string;
  createdById: string;
  editScope: "CREATOR_ONLY" | "CREATOR_AND_ADMINS" | "ANYONE";
  useScope: "MEMBERS" | "MEMBERS_AND_GUESTS";
  primaryActionComponentId: string | null;
  designVersion: number;
  templateId: string | null;
  pinnedSortOrder: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  deletedById: string | null;
};

function rowToWire(row: AppRow): App {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    icon: row.icon,
    color: row.color,
    createdById: row.createdById,
    editScope: row.editScope,
    useScope: row.useScope,
    primaryActionComponentId: row.primaryActionComponentId,
    designVersion: row.designVersion,
    templateId: row.templateId,
    pinnedSortOrder: row.pinnedSortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt?.toISOString() ?? null,
    deletedById: row.deletedById,
  };
}

// ---------------------------------------------------------------------------
// Slug generation — unique-per-workspace
// ---------------------------------------------------------------------------

async function generateUniqueSlug(
  prisma: PrismaClient,
  workspaceId: string,
  name: string,
): Promise<string> {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "app";
  let slug = base;
  let counter = 1;
  while (
    await prisma.app.findUnique({ where: { workspaceId_slug: { workspaceId, slug } } })
  ) {
    slug = `${base}-${counter++}`;
    if (counter > 999) {
      slug = `${base}-${Date.now()}`;
      break;
    }
  }
  return slug;
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

export async function listApps(
  prisma: PrismaClient,
  workspaceId: string,
  caller: CallerCtx,
): Promise<AppSummary[]> {
  const rows = await prisma.app.findMany({
    where: { workspaceId, deletedAt: null },
    include: {
      createdBy: { select: { name: true, email: true } },
      _count: { select: { components: true, instances: { where: { deletedAt: null, status: "active" } } } },
      permissions: { where: { userId: caller.userId }, select: { userId: true, level: true } },
    },
    orderBy: [{ pinnedSortOrder: "asc" }, { createdAt: "desc" }],
  });

  return rows
    .filter((r) =>
      canViewApp(
        { userId: caller.userId, role: caller.role },
        { createdById: r.createdById, editScope: r.editScope, useScope: r.useScope },
        r.permissions,
      ),
    )
    .map((r) => {
      const wire = rowToWire(r);
      const summary: AppSummary = {
        ...wire,
        createdByName: r.createdBy?.name ?? r.createdBy?.email ?? "Unknown",
        componentCount: r._count.components,
        instanceCount: r._count.instances,
        canEdit: canEditApp(
          { userId: caller.userId, role: caller.role },
          { createdById: r.createdById, editScope: r.editScope, useScope: r.useScope },
          r.permissions,
        ),
      };
      return summary;
    });
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getApp(
  prisma: PrismaClient,
  appId: string,
  caller: CallerCtx,
): Promise<AppResult<{ app: App; canEdit: boolean }>> {
  const row = await prisma.app.findUnique({
    where: { id: appId },
    include: {
      permissions: { where: { userId: caller.userId }, select: { userId: true, level: true } },
    },
  });
  if (!row || row.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }
  if (
    !canViewApp(
      { userId: caller.userId, role: caller.role },
      { createdById: row.createdById, editScope: row.editScope, useScope: row.useScope },
      row.permissions,
    )
  ) {
    // Hide existence — privacy rule: a guest who can't use it can't even know it exists.
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }
  const canEdit = canEditApp(
    { userId: caller.userId, role: caller.role },
    { createdById: row.createdById, editScope: row.editScope, useScope: row.useScope },
    row.permissions,
  );
  return { ok: true, data: { app: rowToWire(row), canEdit } };
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export async function createApp(
  prisma: PrismaClient,
  socketService: SocketService | null,
  workspaceId: string,
  input: CreateAppInput,
  caller: CallerCtx,
): Promise<AppResult<App>> {
  const name = (input.name ?? "").trim();
  if (name.length < 1 || name.length > 80) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "name must be 1-80 chars" } };
  }
  if (input.description != null && input.description.length > 500) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "description must be ≤ 500 chars" } };
  }
  if (!COLOR_RX.test(input.color)) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "color must be #RRGGBB" } };
  }

  if (!canCreateApp({ userId: caller.userId, role: caller.role })) {
    return { ok: false, error: { code: "GUEST_NOT_ALLOWED", message: "GUESTs cannot create apps" } };
  }

  const slug = await generateUniqueSlug(prisma, workspaceId, name);

  const row = await prisma.app.create({
    data: {
      workspaceId,
      slug,
      name,
      description: input.description?.trim() || null,
      icon: input.icon?.trim() || null,
      color: input.color,
      createdById: caller.userId,
      editScope: input.editScope ?? "CREATOR_AND_ADMINS",
      useScope: input.useScope ?? "MEMBERS",
    },
  });

  const wire = rowToWire(row);
  emitAppEvent(socketService, "app:created", { workspaceId, app: { id: wire.id } });
  return { ok: true, data: wire };
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export async function updateApp(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  input: UpdateAppInput,
  caller: CallerCtx,
): Promise<AppResult<App>> {
  const row = await prisma.app.findUnique({
    where: { id: appId },
    include: {
      permissions: { where: { userId: caller.userId }, select: { userId: true, level: true } },
    },
  });
  if (!row || row.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };

  const appCtx = { createdById: row.createdById, editScope: row.editScope, useScope: row.useScope };
  if (!canViewApp({ userId: caller.userId, role: caller.role }, appCtx, row.permissions)) {
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }
  if (!canEditApp({ userId: caller.userId, role: caller.role }, appCtx, row.permissions)) {
    return { ok: false, error: { code: "FORBIDDEN", message: "You don't have permission to edit this app" } };
  }

  const data: Record<string, unknown> = {};
  const changedFields: string[] = [];
  if (input.name !== undefined) {
    const n = input.name.trim();
    if (n.length < 1 || n.length > 80) return { ok: false, error: { code: "VALIDATION_ERROR", message: "name must be 1-80 chars" } };
    data.name = n;
    changedFields.push("name");
  }
  if (input.description !== undefined) {
    if (input.description != null && input.description.length > 500) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "description must be ≤ 500 chars" } };
    }
    data.description = input.description?.trim() || null;
    changedFields.push("description");
  }
  if (input.icon !== undefined) {
    data.icon = input.icon?.trim() || null;
    changedFields.push("icon");
  }
  if (input.color !== undefined) {
    if (!COLOR_RX.test(input.color)) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "color must be #RRGGBB" } };
    }
    data.color = input.color;
    changedFields.push("color");
  }
  if (input.pinnedSortOrder !== undefined) {
    data.pinnedSortOrder = input.pinnedSortOrder;
    changedFields.push("pinnedSortOrder");
  }

  // Scope flips — creator-only
  if ((input.editScope !== undefined && input.editScope !== row.editScope) ||
      (input.useScope !== undefined && input.useScope !== row.useScope)) {
    if (!canChangeAppScope({ userId: caller.userId, role: caller.role }, { createdById: row.createdById })) {
      return {
        ok: false,
        error: { code: "SCOPE_TRANSITION_NOT_ALLOWED", message: "Only the creator can change an app's scope" },
      };
    }
    if (input.editScope !== undefined) { data.editScope = input.editScope; changedFields.push("editScope"); }
    if (input.useScope !== undefined) { data.useScope = input.useScope; changedFields.push("useScope"); }
  }

  // Primary-action component must exist on this app
  if (input.primaryActionComponentId !== undefined) {
    if (input.primaryActionComponentId !== null) {
      const owns = await prisma.appComponent.findFirst({
        where: { id: input.primaryActionComponentId, appId },
        select: { id: true },
      });
      if (!owns) {
        return { ok: false, error: { code: "PRIMARY_ACTION_CONFLICT", message: "primaryActionComponentId does not belong to this app" } };
      }
    }
    data.primaryActionComponentId = input.primaryActionComponentId;
    changedFields.push("primaryActionComponentId");
  }

  // Bump designVersion if structural fields changed
  const structural = ["primaryActionComponentId"];
  if (changedFields.some((f) => structural.includes(f))) {
    data.designVersion = (row.designVersion ?? 1) + 1;
  }

  const updated = await prisma.app.update({ where: { id: appId }, data });
  const wire = rowToWire(updated);
  emitAppEvent(socketService, "app:updated", {
    workspaceId: row.workspaceId,
    app: { id: wire.id },
    changedFields,
  });
  return { ok: true, data: wire };
}

// ---------------------------------------------------------------------------
// Delete (soft)
// ---------------------------------------------------------------------------

export type DeleteAppOptions = {
  cascadePrimitives?: "none" | "created-by-app" | "all";
};

export async function deleteApp(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  options: DeleteAppOptions,
  caller: CallerCtx,
): Promise<
  AppResult<{ id: string; deletedAt: string; deletedPrimitives: Array<{ kind: string; id: string }>; keptPrimitives: KeptPart[] }>
> {
  const row = await prisma.app.findUnique({
    where: { id: appId },
    include: {
      permissions: { where: { userId: caller.userId }, select: { userId: true, level: true } },
      components: { select: { id: true, kind: true, primitiveId: true, createdByApp: true } },
    },
  });
  if (!row || row.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };

  const appCtx = { createdById: row.createdById, editScope: row.editScope, useScope: row.useScope };
  if (!canEditApp({ userId: caller.userId, role: caller.role }, appCtx, row.permissions)) {
    return { ok: false, error: { code: "FORBIDDEN", message: "You don't have permission to delete this app" } };
  }

  const cascade = options.cascadePrimitives ?? "none";
  const chosen =
    cascade === "all"
      ? row.components
      : cascade === "created-by-app"
        ? row.components.filter((c) => c.createdByApp)
        : [];
  const { isDeleted, kept } = await partsToDelete(
    prisma,
    { userId: caller.userId, role: caller.role, workspaceId: row.workspaceId },
    chosen.flatMap(partsOfComponent),
  );
  const componentsToDelete = chosen.filter((c) => partsOfComponent(c).every(isDeleted));

  const deletedAt = new Date();
  const deletedPrimitives: Array<{ kind: string; id: string }> = [];

  await prisma.$transaction(async (tx) => {
    await tx.app.update({
      where: { id: appId },
      data: { deletedAt, deletedById: caller.userId },
    });

    for (const comp of componentsToDelete) {
      // Soft-delete the underlying primitive in a kind-specific way. Each
      // primitive table has its own deletedAt column; we never hard-delete.
      // The pushed entry exposes the PRIMITIVE id, not the AppComponent id.
      const entry = { kind: comp.kind, id: comp.primitiveId };
      try {
        switch (comp.kind) {
          case "FORM":
            await tx.form.update({ where: { id: comp.primitiveId }, data: { deletedAt } });
            deletedPrimitives.push(entry);
            break;
          case "PROJECT":
            await tx.project.update({ where: { id: comp.primitiveId }, data: { deletedAt, deletedById: caller.userId } });
            deletedPrimitives.push(entry);
            break;
          case "PROCESS":
            // FormProcessTemplate has no soft-delete column — set status=ARCHIVED instead.
            await tx.formProcessTemplate.update({ where: { id: comp.primitiveId }, data: { status: "ARCHIVED" } });
            deletedPrimitives.push(entry);
            break;
          case "SUB_CALENDAR":
            await tx.subCalendar.update({
              where: { id: comp.primitiveId },
              data: { deletedAt, deletedById: caller.userId },
            });
            deletedPrimitives.push(entry);
            break;
          case "PAGE":
            await tx.page.update({
              where: { id: comp.primitiveId },
              data: { deletedAt, deletedById: caller.userId },
            });
            deletedPrimitives.push(entry);
            break;
          case "WORKFLOW":
            // Workflow has no soft-delete column; leave it alone.
            break;
        }
      } catch {
        // Primitive may already be deleted from outside the app — skip silently.
      }
    }
  });

  // Pages that went with the app: the live page rooms re-check them at once.
  for (const entry of deletedPrimitives) {
    if (entry.kind === "PAGE") notifyPageAccessChanged(entry.id);
    else if (entry.kind === "PROJECT") await publishProjectDeleted({ id: entry.id, workspaceId: row.workspaceId });
  }

  emitAppEvent(socketService, "app:deleted", {
    workspaceId: row.workspaceId,
    appId: row.id,
    deletedAt: deletedAt.toISOString(),
  });

  return {
    ok: true,
    data: {
      id: row.id,
      deletedAt: deletedAt.toISOString(),
      deletedPrimitives,
      keptPrimitives: kept,
    },
  };
}

// ---------------------------------------------------------------------------
// Duplicate
// ---------------------------------------------------------------------------

function settingsOf(wire: { targetAction: string; actionConfig: unknown }) {
  return { targetAction: wire.targetAction, actionConfig: (wire.actionConfig ?? {}) as Record<string, unknown> };
}

export async function duplicateApp(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  newName: string | undefined,
  caller: CallerCtx,
): Promise<AppResult<App>> {
  const source = await prisma.app.findUnique({
    where: { id: appId },
    include: {
      permissions: { where: { userId: caller.userId }, select: { userId: true, level: true } },
      components: true,
      wires: true,
    },
  });
  if (!source || source.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };

  const appCtx = { createdById: source.createdById, editScope: source.editScope, useScope: source.useScope };
  if (!canViewApp({ userId: caller.userId, role: caller.role }, appCtx, source.permissions)) {
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }
  if (!canCreateApp({ userId: caller.userId, role: caller.role })) {
    return { ok: false, error: { code: "GUEST_NOT_ALLOWED", message: "GUESTs cannot create apps" } };
  }

  // The copy belongs to the caller, so it gets only what is open to them. A wire goes with the component it hangs on:
  // without its source it would run for every event of its kind.
  const parts = [...source.components.flatMap(partsOfComponent), ...source.wires.flatMap((w) => partsOfWire(settingsOf(w)))];
  const isOpen = await openParts(prisma, await appReader(prisma, caller.userId, source.workspaceId), parts);
  const components = source.components.filter((c) => partsOfComponent(c).every(isOpen));
  const isCopied = (componentId: string | null) => componentId === null || components.some((c) => c.id === componentId);
  const wires = source.wires.filter(
    (w) => isCopied(w.sourceComponentId) && isCopied(w.targetComponentId) && partsOfWire(settingsOf(w)).every(isOpen),
  );

  const targetName = (newName ?? `${source.name} (copy)`).slice(0, 80);
  const slug = await generateUniqueSlug(prisma, source.workspaceId, targetName);

  // Map old component id -> new component id so we can rewire correctly
  const componentIdMap = new Map<string, string>();

  const newApp = await prisma.$transaction(async (tx) => {
    const created = await tx.app.create({
      data: {
        workspaceId: source.workspaceId,
        slug,
        name: targetName,
        description: source.description,
        icon: source.icon,
        color: source.color,
        createdById: caller.userId,
        editScope: source.editScope,
        useScope: source.useScope,
      },
    });

    for (const c of components) {
      const newComp = await tx.appComponent.create({
        data: {
          appId: created.id,
          kind: c.kind,
          primitiveId: c.primitiveId,    // shared reference, not cloned
          label: c.label,
          sortOrder: c.sortOrder,
          config: c.config as never,
          createdByApp: false,            // duplicate ≠ ownership transfer
        },
      });
      componentIdMap.set(c.id, newComp.id);
    }

    for (const w of wires) {
      await tx.appWire.create({
        data: {
          appId: created.id,
          sourceComponentId: w.sourceComponentId ? componentIdMap.get(w.sourceComponentId) ?? null : null,
          sourceEvent: w.sourceEvent,
          condition: w.condition as never,
          targetComponentId: w.targetComponentId ? componentIdMap.get(w.targetComponentId) ?? null : null,
          targetAction: w.targetAction,
          actionConfig: w.actionConfig as never,
          populatesInstancePointer: w.populatesInstancePointer,
          instancePointerField: w.instancePointerField,
          isPrimaryActionWire: w.isPrimaryActionWire,
          sortOrder: w.sortOrder,
          enabled: w.enabled,
        },
      });
    }

    if (source.primaryActionComponentId) {
      const newPrimary = componentIdMap.get(source.primaryActionComponentId) ?? null;
      if (newPrimary) {
        await tx.app.update({
          where: { id: created.id },
          data: { primaryActionComponentId: newPrimary },
        });
        return { ...created, primaryActionComponentId: newPrimary };
      }
    }
    return created;
  });

  const wire = rowToWire(newApp);
  emitAppEvent(socketService, "app:created", { workspaceId: source.workspaceId, app: { id: wire.id } });
  return { ok: true, data: wire };
}
