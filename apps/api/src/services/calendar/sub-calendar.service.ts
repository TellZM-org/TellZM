// Sub-calendar CRUD service (feature 055-master-calendar).
//
// Scope rules (research decision 8):
//   - PERSONAL : only the creator can read/write. Admins cannot see them.
//   - WORKSPACE: any member reads. Creator + workspace OWNER/ADMIN write.
//   - GUESTs   : read-only on every scope; cannot create.
//   - Scope flip (PERSONAL ↔ WORKSPACE) is creator-only — admins cannot
//     privatise / publicise someone else's calendar.

import type { PrismaClient, MemberRole } from "@prisma/client";
import type {
  CreateSubCalendarInput,
  SubCalendar,
  SubCalendarScope,
  SubCalendarSummary,
  UpdateSubCalendarInput,
} from "@axon/shared-types";
import {
  aggregateCallerGrant,
  canChangeScope,
  canCreateSubCalendar,
  canEditSubCalendar,
  canViewSubCalendar,
  type CallerGrant,
} from "./permissions.js";
import {
  audienceFor,
  emitCalendarEvent,
  type CalendarAudience,
} from "./socket-emit.js";
import type { SocketService } from "../../lib/socket-service.js";
import { PERSON } from "../../lib/person-select.js";

export type CallerCtx = {
  userId: string;
  role: MemberRole;
};

const COLOR_RX = /^#[0-9A-Fa-f]{6}$/;

// ---------------------------------------------------------------------------
// Errors — return as ServiceError-style results to bubble through routes
// ---------------------------------------------------------------------------

export type SubCalendarError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "GUEST_NOT_ALLOWED"; message: string }
  | { code: "SCOPE_TRANSITION_NOT_ALLOWED"; message: string }
  | { code: "VALIDATION_ERROR"; message: string };

export type SubCalendarResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: SubCalendarError };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function dbToWire(row: {
  id: string;
  workspaceId: string;
  createdById: string;
  name: string;
  description: string | null;
  color: string;
  scope: string;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  deletedById: string | null;
}): SubCalendar {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    createdById: row.createdById,
    name: row.name,
    description: row.description,
    color: row.color,
    scope: row.scope as SubCalendarScope,
    isArchived: row.isArchived,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt?.toISOString() ?? null,
    deletedById: row.deletedById,
  };
}

// ---------------------------------------------------------------------------
// Grant resolution (TEAMS_AND_USERS only)
// ---------------------------------------------------------------------------

/**
 * Build a `subCalendarId → CallerGrant` map for a list of sub-calendars by
 * doing two aggregate queries (access rows + caller's team memberships).
 * Used by listSubCalendars to filter + label rows in one pass.
 */
async function buildGrantMap(
  prisma: PrismaClient,
  subCalendars: ReadonlyArray<{ id: string; scope: string }>,
  callerUserId: string,
  workspaceId: string,
): Promise<Map<string, CallerGrant>> {
  const restrictedIds = subCalendars
    .filter((sc) => sc.scope === "TEAMS_AND_USERS")
    .map((sc) => sc.id);
  const map = new Map<string, CallerGrant>();
  if (restrictedIds.length === 0) return map;

  const [accessRows, teamMemberships] = await Promise.all([
    prisma.subCalendarAccess.findMany({
      where: { subCalendarId: { in: restrictedIds } },
      select: { subCalendarId: true, userId: true, teamId: true, level: true },
    }),
    prisma.teamMember.findMany({
      where: { userId: callerUserId, team: { workspaceId } },
      select: { teamId: true },
    }),
  ]);
  const teamIds = teamMemberships.map((m) => m.teamId);

  // Group access rows by subCalendarId
  const grouped = new Map<string, typeof accessRows>();
  for (const r of accessRows) {
    const arr = grouped.get(r.subCalendarId) ?? [];
    arr.push(r);
    grouped.set(r.subCalendarId, arr);
  }
  for (const id of restrictedIds) {
    map.set(id, aggregateCallerGrant(callerUserId, teamIds, grouped.get(id) ?? []));
  }
  return map;
}

/**
 * Single-row variant — looks up grant aggregation for one sub-calendar.
 */
async function buildGrantOne(
  prisma: PrismaClient,
  subCalendarId: string,
  scope: SubCalendarScope,
  callerUserId: string,
  workspaceId: string,
): Promise<CallerGrant> {
  if (scope !== "TEAMS_AND_USERS") return null;
  const m = await buildGrantMap(prisma, [{ id: subCalendarId, scope }], callerUserId, workspaceId);
  return m.get(subCalendarId) ?? null;
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function listSubCalendars(
  prisma: PrismaClient,
  workspaceId: string,
  caller: CallerCtx,
): Promise<SubCalendarSummary[]> {
  const rows = await prisma.subCalendar.findMany({
    where: { workspaceId, deletedAt: null },
    include: {
      createdBy: { select: PERSON },
      _count: { select: { events: { where: { deletedAt: null } }, access: true } },
    },
    orderBy: [{ name: "asc" }],
  });

  const grantMap = await buildGrantMap(prisma, rows, caller.userId, workspaceId);

  return rows
    .filter((r) =>
      canViewSubCalendar(
        { userId: caller.userId, role: caller.role },
        { scope: r.scope as SubCalendarScope, createdById: r.createdById },
        grantMap.get(r.id) ?? null,
      ),
    )
    .map((r) => {
      const grant = grantMap.get(r.id) ?? null;
      const wire = dbToWire(r);
      const summary: SubCalendarSummary = {
        ...wire,
        createdByName: r.createdBy?.name ?? "Unknown",
        eventCount: r._count.events,
        grantCount: r._count.access,
        canEdit: canEditSubCalendar(
          { userId: caller.userId, role: caller.role },
          { scope: r.scope as SubCalendarScope, createdById: r.createdById },
          grant,
        ),
      };
      return summary;
    });
}

export async function getSubCalendar(
  prisma: PrismaClient,
  subCalendarId: string,
  caller: CallerCtx,
): Promise<SubCalendarResult<SubCalendar>> {
  const row = await prisma.subCalendar.findUnique({ where: { id: subCalendarId } });
  if (!row || row.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  const grant = await buildGrantOne(prisma, row.id, row.scope as SubCalendarScope, caller.userId, row.workspaceId);
  if (
    !canViewSubCalendar(
      { userId: caller.userId, role: caller.role },
      { scope: row.scope as SubCalendarScope, createdById: row.createdById },
      grant,
    )
  ) {
    // Hide existence — privacy rule for PERSONAL / restricted.
    return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  }
  return { ok: true, data: dbToWire(row) };
}

export async function createSubCalendar(
  prisma: PrismaClient,
  socketService: SocketService | null,
  workspaceId: string,
  input: CreateSubCalendarInput,
  caller: CallerCtx,
): Promise<SubCalendarResult<SubCalendar>> {
  // Validation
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
  const scope: SubCalendarScope = input.scope ?? "WORKSPACE";

  if (!canCreateSubCalendar({ userId: caller.userId, role: caller.role }, scope)) {
    return { ok: false, error: { code: "GUEST_NOT_ALLOWED", message: "GUESTs cannot create sub-calendars" } };
  }

  const row = await prisma.subCalendar.create({
    data: {
      workspaceId,
      createdById: caller.userId,
      name,
      description: input.description?.trim() || null,
      color: input.color,
      scope,
    },
  });
  const wire = dbToWire(row);

  if (socketService) {
    emitCalendarEvent(
      socketService,
      "subcalendar:created",
      { workspaceId, subCalendar: wire },
      audienceFor(scope, caller.userId, workspaceId),
    );
  }
  return { ok: true, data: wire };
}

export async function updateSubCalendar(
  prisma: PrismaClient,
  socketService: SocketService | null,
  subCalendarId: string,
  input: UpdateSubCalendarInput,
  caller: CallerCtx,
): Promise<SubCalendarResult<SubCalendar>> {
  const row = await prisma.subCalendar.findUnique({ where: { id: subCalendarId } });
  if (!row || row.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };

  const grant = await buildGrantOne(prisma, row.id, row.scope as SubCalendarScope, caller.userId, row.workspaceId);
  if (
    !canViewSubCalendar(
      { userId: caller.userId, role: caller.role },
      { scope: row.scope as SubCalendarScope, createdById: row.createdById },
      grant,
    )
  ) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  }
  if (
    !canEditSubCalendar(
      { userId: caller.userId, role: caller.role },
      { scope: row.scope as SubCalendarScope, createdById: row.createdById },
      grant,
    )
  ) {
    return { ok: false, error: { code: "FORBIDDEN", message: "You don't have permission to edit this sub-calendar" } };
  }

  // Validate fields
  const data: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const n = input.name.trim();
    if (n.length < 1 || n.length > 80) return { ok: false, error: { code: "VALIDATION_ERROR", message: "name must be 1-80 chars" } };
    data.name = n;
  }
  if (input.description !== undefined) {
    if (input.description != null && input.description.length > 500) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "description must be ≤ 500 chars" } };
    }
    data.description = input.description?.trim() || null;
  }
  if (input.color !== undefined) {
    if (!COLOR_RX.test(input.color)) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "color must be #RRGGBB" } };
    }
    data.color = input.color;
  }
  if (input.isArchived !== undefined) data.isArchived = input.isArchived;

  // Scope flip — creator-only
  const scopeFlip = input.scope !== undefined && input.scope !== row.scope;
  if (scopeFlip) {
    if (!canChangeScope({ userId: caller.userId, role: caller.role }, { createdById: row.createdById })) {
      return {
        ok: false,
        error: {
          code: "SCOPE_TRANSITION_NOT_ALLOWED",
          message: "Only the creator can change a sub-calendar's scope",
        },
      };
    }
    data.scope = input.scope;
  }

  const oldScope = row.scope as SubCalendarScope;
  const updated = await prisma.subCalendar.update({ where: { id: row.id }, data });
  const wire = dbToWire(updated);

  if (socketService) {
    if (scopeFlip) {
      const newScope = updated.scope as SubCalendarScope;
      // Tell the OLD audience the calendar disappeared.
      emitCalendarEvent(
        socketService,
        "subcalendar:deleted",
        { workspaceId: row.workspaceId, subCalendarId: row.id, deletedAt: new Date().toISOString() },
        audienceFor(oldScope, row.createdById, row.workspaceId),
      );
      // Tell the NEW audience it appeared.
      emitCalendarEvent(
        socketService,
        "subcalendar:created",
        { workspaceId: row.workspaceId, subCalendar: wire },
        audienceFor(newScope, row.createdById, row.workspaceId),
      );
      // Audit event — workspace room except when oldScope=PERSONAL (then just owner).
      const auditAudience: CalendarAudience =
        oldScope === "PERSONAL"
          ? { kind: "user", userId: row.createdById }
          : { kind: "workspace", workspaceId: row.workspaceId };
      emitCalendarEvent(
        socketService,
        "subcalendar:scope_changed",
        {
          workspaceId: row.workspaceId,
          subCalendarId: row.id,
          oldScope,
          newScope,
          byUserId: caller.userId,
          at: new Date().toISOString(),
        },
        auditAudience,
      );
    } else {
      emitCalendarEvent(
        socketService,
        "subcalendar:updated",
        { workspaceId: row.workspaceId, subCalendar: wire, changedFields: Object.keys(data) },
        audienceFor(updated.scope as SubCalendarScope, row.createdById, row.workspaceId),
      );
    }
  }

  return { ok: true, data: wire };
}

export async function deleteSubCalendar(
  prisma: PrismaClient,
  socketService: SocketService | null,
  subCalendarId: string,
  caller: CallerCtx,
): Promise<SubCalendarResult<{ id: string; deletedAt: string }>> {
  const row = await prisma.subCalendar.findUnique({ where: { id: subCalendarId } });
  if (!row || row.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };

  const grant = await buildGrantOne(prisma, row.id, row.scope as SubCalendarScope, caller.userId, row.workspaceId);
  if (
    !canViewSubCalendar(
      { userId: caller.userId, role: caller.role },
      { scope: row.scope as SubCalendarScope, createdById: row.createdById },
      grant,
    )
  ) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  }
  if (
    !canEditSubCalendar(
      { userId: caller.userId, role: caller.role },
      { scope: row.scope as SubCalendarScope, createdById: row.createdById },
      grant,
    )
  ) {
    return { ok: false, error: { code: "FORBIDDEN", message: "You don't have permission to delete this sub-calendar" } };
  }

  const deletedAt = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.subCalendar.update({
      where: { id: row.id },
      data: { deletedAt, deletedById: caller.userId },
    });
    // Soft-cascade: also mark events as deleted so they don't show up in
    // queries that filter on `subCalendar.deletedAt: null` (the master
    // calendar's listSubCalendars already filters them, but other code paths
    // might access events directly).
    await tx.calendarEvent.updateMany({
      where: { subCalendarId: row.id, deletedAt: null },
      data: { deletedAt, deletedById: caller.userId },
    });
  });

  if (socketService) {
    emitCalendarEvent(
      socketService,
      "subcalendar:deleted",
      { workspaceId: row.workspaceId, subCalendarId: row.id, deletedAt: deletedAt.toISOString() },
      audienceFor(row.scope as SubCalendarScope, row.createdById, row.workspaceId),
    );
  }

  return { ok: true, data: { id: row.id, deletedAt: deletedAt.toISOString() } };
}
