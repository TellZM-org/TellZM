// Sub-calendar access grants — CRUD over the SubCalendarAccess table.
// Applies to sub-calendars whose scope = TEAMS_AND_USERS. Each row grants
// either a user or a team (never both) at level VIEW or EDIT. The creator
// and workspace OWNER/ADMIN always have full access regardless of grants.

import type { PrismaClient, MemberRole } from "@prisma/client";
import type {
  GrantSubCalendarAccessInput,
  SubCalendarAccess,
  SubCalendarAccessLevel,
  SubCalendarAccessWithSubject,
  SubCalendarScope,
} from "@axon/shared-types";
import { canManageAccess, canViewSubCalendar, aggregateCallerGrant, type CallerGrant } from "./permissions.js";
import {
  audienceFor,
  emitCalendarEvent,
} from "./socket-emit.js";
import type { SocketService } from "../../lib/socket-service.js";
import { getVisiblePeople, withoutAddress, type VisiblePeople } from "../visible-people.service.js";

export type CallerCtx = { userId: string; role: MemberRole };

export type AccessError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "VALIDATION_ERROR"; message: string }
  | { code: "WRONG_SCOPE"; message: string };

export type AccessResult<T> = { ok: true; data: T } | { ok: false; error: AccessError };

// ---------------------------------------------------------------------------
// Internal — grant aggregation for the caller on a single sub-calendar
// ---------------------------------------------------------------------------

/**
 * Resolve the caller's effective grant on a sub-calendar (null if none).
 * Used internally by sub-calendar.service / calendar-event.service to feed
 * the permissions helpers when scope = TEAMS_AND_USERS. For other scopes
 * just returns null — the helpers don't consult the grant in those cases.
 */
export async function loadCallerGrant(
  prisma: PrismaClient,
  subCalendarId: string,
  scope: SubCalendarScope,
  callerUserId: string,
  callerWorkspaceId: string,
): Promise<CallerGrant> {
  if (scope !== "TEAMS_AND_USERS") return null;
  const [accessRows, teamMemberships] = await Promise.all([
    prisma.subCalendarAccess.findMany({
      where: { subCalendarId },
      select: { userId: true, teamId: true, level: true },
    }),
    prisma.teamMember.findMany({
      where: {
        userId: callerUserId,
        team: { workspaceId: callerWorkspaceId },
      },
      select: { teamId: true },
    }),
  ]);
  const teamIds = teamMemberships.map((m) => m.teamId);
  return aggregateCallerGrant(callerUserId, teamIds, accessRows);
}

/** Of these calendars, the ones of the workspace that a person sees: the rule of the list of calendars, asked once for all. */
export async function openCalendars(
  prisma: PrismaClient,
  { userId, workspaceId }: { userId: string; workspaceId: string },
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const [member, teams, calendars] = await Promise.all([
    prisma.workspaceMember.findFirst({ where: { workspaceId, userId, isActive: true }, select: { role: true } }),
    prisma.teamMember.findMany({ where: { userId, team: { workspaceId } }, select: { teamId: true } }),
    prisma.subCalendar.findMany({
      where: { id: { in: [...ids] }, workspaceId },
      select: { id: true, scope: true, createdById: true, access: { select: { userId: true, teamId: true, level: true } } },
    }),
  ]);
  const caller = { userId, role: member?.role ?? null };
  const teamIds = teams.map((team) => team.teamId);
  const open = calendars.filter((one) => canViewSubCalendar(caller, one, one.scope === "TEAMS_AND_USERS" ? aggregateCallerGrant(userId, teamIds, one.access) : null));
  return new Set(open.map((one) => one.id));
}

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

function rowToAccess(row: {
  id: string;
  subCalendarId: string;
  userId: string | null;
  teamId: string | null;
  level: SubCalendarAccessLevel;
  grantedById: string;
  createdAt: Date;
}): SubCalendarAccess {
  return {
    id: row.id,
    subCalendarId: row.subCalendarId,
    userId: row.userId,
    teamId: row.teamId,
    level: row.level,
    grantedById: row.grantedById,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

/** The name in a list of people; the address of somebody without one only for people who may see it. */
function nameFor(visible: VisiblePeople, user: { id: string; name: string | null; email: string }): string {
  const { name, email } = withoutAddress(visible, user);
  return name ?? email;
}

export async function listAccess(
  prisma: PrismaClient,
  subCalendarId: string,
  caller: CallerCtx,
): Promise<AccessResult<SubCalendarAccessWithSubject[]>> {
  const sc = await prisma.subCalendar.findUnique({
    where: { id: subCalendarId },
    select: { id: true, workspaceId: true, scope: true, createdById: true, deletedAt: true },
  });
  if (!sc || sc.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  }
  // Only the creator and OWNER/ADMIN can read the full access list. Others
  // could still see the calendar (if granted) but the list itself is
  // management-only — same gate as canManageAccess minus the scope check.
  if (caller.role === null || caller.role === "GUEST") {
    return { ok: false, error: { code: "FORBIDDEN", message: "Insufficient permissions" } };
  }
  const isCreator = sc.createdById === caller.userId;
  const isAdmin = caller.role === "ADMIN" || caller.role === "OWNER";
  if (!isCreator && !isAdmin) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Insufficient permissions" } };
  }

  const rows = await prisma.subCalendarAccess.findMany({
    where: { subCalendarId },
    include: {
      user: { select: { id: true, name: true, email: true } },
      team: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const visible = await getVisiblePeople(prisma, caller.userId, sc.workspaceId);
  return {
    ok: true,
    data: rows.map((r) => ({
      ...rowToAccess(r),
      subjectKind: (r.userId ? "user" : "team") as "user" | "team",
      subjectName:
        r.userId && r.user
          ? nameFor(visible, r.user)
          : r.team?.name ?? "Unknown",
    })),
  };
}

export async function grantAccess(
  prisma: PrismaClient,
  socketService: SocketService | null,
  subCalendarId: string,
  input: GrantSubCalendarAccessInput,
  caller: CallerCtx,
): Promise<AccessResult<SubCalendarAccessWithSubject>> {
  // Mutual-exclusion check
  if ((!input.userId && !input.teamId) || (input.userId && input.teamId)) {
    return {
      ok: false,
      error: { code: "VALIDATION_ERROR", message: "exactly one of userId or teamId is required" },
    };
  }
  if (input.level !== "VIEW" && input.level !== "EDIT") {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "level must be VIEW or EDIT" } };
  }

  const sc = await prisma.subCalendar.findUnique({
    where: { id: subCalendarId },
    select: { id: true, scope: true, workspaceId: true, createdById: true, deletedAt: true },
  });
  if (!sc || sc.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  }
  if (sc.scope !== "TEAMS_AND_USERS") {
    return {
      ok: false,
      error: { code: "WRONG_SCOPE", message: "Access list applies only to TEAMS_AND_USERS sub-calendars" },
    };
  }
  if (
    !canManageAccess(
      { userId: caller.userId, role: caller.role },
      { scope: sc.scope as SubCalendarScope, createdById: sc.createdById },
    )
  ) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Insufficient permissions" } };
  }

  // Validate target belongs to the same workspace
  if (input.userId) {
    const target = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: sc.workspaceId, userId: input.userId } },
      select: { isActive: true },
    });
    if (!target || !target.isActive) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "Target user is not an active workspace member" } };
    }
  } else if (input.teamId) {
    const team = await prisma.team.findUnique({
      where: { id: input.teamId },
      select: { workspaceId: true },
    });
    if (!team || team.workspaceId !== sc.workspaceId) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "Team not found in this workspace" } };
    }
  }

  // Upsert by (subCalendarId, userId) or (subCalendarId, teamId).
  // Prisma can't express the partial-unique constraints declaratively, so we
  // do a find + create/update sequence inside a transaction to mirror upsert
  // semantics atomically.
  const row = await prisma.$transaction(async (tx) => {
    const existing = await tx.subCalendarAccess.findFirst({
      where: input.userId
        ? { subCalendarId, userId: input.userId }
        : { subCalendarId, teamId: input.teamId },
      select: { id: true },
    });
    if (existing) {
      return tx.subCalendarAccess.update({
        where: { id: existing.id },
        data: { level: input.level, grantedById: caller.userId },
        include: {
          user: { select: { id: true, name: true, email: true } },
          team: { select: { id: true, name: true } },
        },
      });
    }
    return tx.subCalendarAccess.create({
      data: {
        subCalendarId,
        userId: input.userId ?? null,
        teamId: input.teamId ?? null,
        level: input.level,
        grantedById: caller.userId,
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        team: { select: { id: true, name: true } },
      },
    });
  });

  if (socketService) {
    emitCalendarEvent(
      socketService,
      "subcalendar:updated",
      {
        workspaceId: sc.workspaceId,
        subCalendar: { id: sc.id } as never,
        changedFields: ["access"],
      },
      audienceFor("WORKSPACE", sc.createdById, sc.workspaceId),
    );
  }

  return {
    ok: true,
    data: {
      ...rowToAccess(row),
      subjectKind: (row.userId ? "user" : "team") as "user" | "team",
      subjectName:
        row.userId && row.user
          ? nameFor(await getVisiblePeople(prisma, caller.userId, sc.workspaceId), row.user)
          : row.team?.name ?? "Unknown",
    },
  };
}

export async function revokeAccess(
  prisma: PrismaClient,
  socketService: SocketService | null,
  subCalendarId: string,
  accessId: string,
  caller: CallerCtx,
): Promise<AccessResult<{ revoked: boolean }>> {
  const sc = await prisma.subCalendar.findUnique({
    where: { id: subCalendarId },
    select: { id: true, scope: true, workspaceId: true, createdById: true, deletedAt: true },
  });
  if (!sc || sc.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  }
  if (
    !canManageAccess(
      { userId: caller.userId, role: caller.role },
      { scope: sc.scope as SubCalendarScope, createdById: sc.createdById },
    )
  ) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Insufficient permissions" } };
  }

  const result = await prisma.subCalendarAccess.deleteMany({
    where: { id: accessId, subCalendarId },
  });

  if (result.count > 0 && socketService) {
    emitCalendarEvent(
      socketService,
      "subcalendar:updated",
      {
        workspaceId: sc.workspaceId,
        subCalendar: { id: sc.id } as never,
        changedFields: ["access"],
      },
      audienceFor("WORKSPACE", sc.createdById, sc.workspaceId),
    );
  }

  return { ok: true, data: { revoked: result.count > 0 } };
}
