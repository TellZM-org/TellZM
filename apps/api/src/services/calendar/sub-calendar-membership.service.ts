// Sub-calendar memberships — polymorphic associations from Project /
// FormProcessInstance / GTD BaseRecord to SubCalendar. Used by the master
// calendar filter and the per-entity "Calendars" picker.
//
// Permission model:
//   - Reading asks whether the entity is open to the caller; a closed project
//     is as missing as an invented one (spec 086).
//   - To set memberships: caller needs edit permission on the entity
//     (project / process instance / GTD record) AND view permission on each
//     sub-calendar being added or removed. A calendar the caller cannot view
//     is neither listed nor touched (spec 088).
//   - GUESTs cannot mutate memberships.
//
// We don't add an integrity FK to the polymorphic `entityId` — the unique
// constraint and lookups are entirely by (entityType, entityId).

import type { PrismaClient, MemberRole } from "@prisma/client";
import type {
  SubCalendarEntityType,
  SubCalendarMembership,
  SubCalendarMembershipWithCalendar,
  SubCalendarScope,
} from "@axon/shared-types";
import { canViewSubCalendar } from "./permissions.js";
import { aggregateCallerGrant } from "./permissions.js";
import { requireInstanceReader } from "../form-process/engine.service.js";
import { hasCapability } from "../permission-resolver.service.js";
import { openProject } from "../project-access/index.js";

export type CallerCtx = { userId: string; role: MemberRole };

export type MembershipError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "VALIDATION_ERROR"; message: string };

export type MembershipResult<T> = { ok: true; data: T } | { ok: false; error: MembershipError };

const NOT_FOUND = { ok: false, error: { code: "NOT_FOUND", message: "Not found" } } as const;

type OpenEntity = { workspaceId: string; caller: CallerCtx; canEdit: boolean };

/** The entity, when the person can open it. Null for a closed, deleted and invented one alike. */
async function openEntity(
  prisma: PrismaClient,
  entityType: SubCalendarEntityType,
  entityId: string,
  userId: string,
): Promise<OpenEntity | null> {
  if (entityType === "PROJECT") {
    const opened = await openProject(prisma, entityId, userId, "read");
    if ("error" in opened) return null;
    return { workspaceId: opened.project.workspaceId, caller: { userId, role: opened.member.role }, canEdit: true };
  }
  const found = await workspaceOfEntity(prisma, entityType, entityId);
  if (found === null) return null;
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: found.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
    select: { role: true },
  });
  if (member === null) return null;
  // A routine and a run are open to whoever may open them on their own pages.
  if (entityType === "ROUTINE" && !(await hasCapability(prisma, userId, found.workspaceId, "view_routines"))) return null;
  if (entityType === "PROCESS_INSTANCE" && (await requireInstanceReader(prisma, entityId, userId))) return null;
  // Somebody else's GTD item is read-only; the other kinds belong to the workspace.
  const canEdit = found.onlyFor === null || found.onlyFor === userId;
  return { workspaceId: found.workspaceId, caller: { userId, role: member.role }, canEdit };
}

async function workspaceOfEntity(
  prisma: PrismaClient,
  entityType: Exclude<SubCalendarEntityType, "PROJECT">,
  entityId: string,
): Promise<{ workspaceId: string; onlyFor: string | null } | null> {
  if (entityType === "PROCESS_INSTANCE") {
    const row = await prisma.formProcessInstance.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
    return row && { workspaceId: row.workspaceId, onlyFor: null };
  }
  if (entityType === "ROUTINE") {
    const row = await prisma.routine.findUnique({ where: { id: entityId, deletedAt: null }, select: { workspaceId: true } });
    return row && { workspaceId: row.workspaceId, onlyFor: null };
  }
  const row = await prisma.baseRecord.findUnique({
    where: { id: entityId },
    select: { createdById: true, table: { select: { workspaceId: true, isSystemGtd: true } } },
  });
  return row?.table.isSystemGtd === true ? { workspaceId: row.table.workspaceId, onlyFor: row.createdById } : null;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function listMembershipsForEntity(
  prisma: PrismaClient,
  entityType: SubCalendarEntityType,
  entityId: string,
  userId: string,
): Promise<MembershipResult<SubCalendarMembershipWithCalendar[]>> {
  const entity = await openEntity(prisma, entityType, entityId, userId);
  if (entity === null) return NOT_FOUND;
  const rows = await prisma.subCalendarMembership.findMany({
    where: { entityType, entityId },
    include: { subCalendar: { select: { id: true, name: true, color: true } } },
    orderBy: { createdAt: "asc" },
  });
  // A calendar that is closed to the person is not mentioned: its name can tell something too.
  const viewable = await viewableSubCalendarIds(prisma, entity.workspaceId, rows.map((r) => r.subCalendarId), entity.caller);
  const data = rows.filter((r) => viewable.has(r.subCalendarId)).map((r) => ({
    id: r.id,
    subCalendarId: r.subCalendarId,
    entityType: r.entityType as SubCalendarEntityType,
    entityId: r.entityId,
    createdById: r.createdById,
    createdAt: r.createdAt.toISOString(),
    subCalendarName: r.subCalendar.name,
    subCalendarColor: r.subCalendar.color,
  }));
  return { ok: true, data };
}

/**
 * Returns the set of entityIds (of a given type) that have at least one
 * membership in the supplied sub-calendar set. Used by master-calendar to
 * narrow a result set in one query.
 */
export async function entityIdsInSubCalendars(
  prisma: PrismaClient,
  entityType: SubCalendarEntityType,
  subCalendarIds: ReadonlyArray<string>,
): Promise<Set<string>> {
  if (subCalendarIds.length === 0) return new Set();
  const rows = await prisma.subCalendarMembership.findMany({
    where: { entityType, subCalendarId: { in: [...subCalendarIds] } },
    select: { entityId: true },
    distinct: ["entityId"],
  });
  return new Set(rows.map((r) => r.entityId));
}

/**
 * Returns the set of entityIds (of a given type) that should be HIDDEN given
 * the caller's "visible sub-calendars" selection. An entity is hidden iff:
 *   - it has at least one membership row, AND
 *   - none of those memberships are in the visible set.
 * Entities with no memberships at all are NEVER hidden — they show by default.
 */
export async function entitiesHiddenByCalendarFilter(
  prisma: PrismaClient,
  workspaceId: string,
  entityType: SubCalendarEntityType,
  visibleSubCalendarIds: ReadonlyArray<string>,
): Promise<Set<string>> {
  // All entities of this type that have any membership row.
  const haveAny = await prisma.subCalendarMembership.findMany({
    where: { entityType, subCalendar: { workspaceId } },
    select: { entityId: true },
    distinct: ["entityId"],
  });
  const haveAnySet = new Set(haveAny.map((r) => r.entityId));
  if (haveAnySet.size === 0) return new Set();

  // Entities that have at least one membership in the visible set.
  const visible = await entityIdsInSubCalendars(prisma, entityType, visibleSubCalendarIds);

  // Hidden = haveAny − visible
  const hidden = new Set<string>();
  for (const id of haveAnySet) if (!visible.has(id)) hidden.add(id);
  return hidden;
}

// ---------------------------------------------------------------------------
// Write — replace the entity's full membership set in one transaction.
// ---------------------------------------------------------------------------

/** Which of these calendars of the workspace the caller may view. */
async function viewableSubCalendarIds(
  prisma: PrismaClient,
  workspaceId: string,
  subCalendarIds: ReadonlyArray<string>,
  caller: CallerCtx,
): Promise<Set<string>> {
  if (subCalendarIds.length === 0) return new Set();
  const subs = await prisma.subCalendar.findMany({
    where: { id: { in: [...subCalendarIds] }, workspaceId },
    select: { id: true, scope: true, createdById: true },
  });

  // For TEAMS_AND_USERS, resolve grants in bulk
  const restricted = subs.filter((s) => s.scope === "TEAMS_AND_USERS").map((s) => s.id);
  let grantBySubId = new Map<string, "VIEW" | "EDIT" | null>();
  if (restricted.length > 0) {
    const [accessRows, teamMemberships] = await Promise.all([
      prisma.subCalendarAccess.findMany({
        where: { subCalendarId: { in: restricted } },
        select: { subCalendarId: true, userId: true, teamId: true, level: true },
      }),
      prisma.teamMember.findMany({
        where: { userId: caller.userId, team: { workspaceId } },
        select: { teamId: true },
      }),
    ]);
    const teamIds = teamMemberships.map((m) => m.teamId);
    const grouped = new Map<string, typeof accessRows>();
    for (const r of accessRows) {
      const arr = grouped.get(r.subCalendarId) ?? [];
      arr.push(r);
      grouped.set(r.subCalendarId, arr);
    }
    grantBySubId = new Map(
      restricted.map((id) => [id, aggregateCallerGrant(caller.userId, teamIds, grouped.get(id) ?? [])]),
    );
  }

  const viewable = subs.filter((s) =>
    canViewSubCalendar(
      { userId: caller.userId, role: caller.role },
      { scope: s.scope as SubCalendarScope, createdById: s.createdById },
      grantBySubId.get(s.id) ?? null,
    ),
  );
  return new Set(viewable.map((s) => s.id));
}

/**
 * Replace the calendars the entity stands in with the supplied ones, among those the person can view. In the others it
 * stays, and they are not mentioned.
 */
export async function setMembershipsForEntity(
  prisma: PrismaClient,
  entityType: SubCalendarEntityType,
  entityId: string,
  subCalendarIds: ReadonlyArray<string>,
  userId: string,
): Promise<MembershipResult<SubCalendarMembership[]>> {
  const entity = await openEntity(prisma, entityType, entityId, userId);
  if (entity === null) return NOT_FOUND;
  if (!entity.canEdit) return { ok: false, error: { code: "FORBIDDEN", message: "You can't edit this entity" } };
  const { workspaceId, caller } = entity;
  if (caller.role === "GUEST") {
    return { ok: false, error: { code: "FORBIDDEN", message: "GUESTs cannot manage calendar memberships" } };
  }

  // Dedupe + non-empty validation of ids
  const dedup = Array.from(new Set(subCalendarIds.filter((id) => typeof id === "string" && id.length > 0)));

  // Authorise view on every sub-calendar being attached.
  const attachable = await viewableSubCalendarIds(prisma, workspaceId, dedup, caller);
  const blocked = dedup.filter((id) => !attachable.has(id));
  if (blocked.length > 0) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: `You don't have access to ${blocked.length} of the requested sub-calendar(s)`,
      },
    };
  }

  const before = await prisma.subCalendarMembership.findMany({ where: { entityType, entityId }, select: { subCalendarId: true } });
  const viewable = await viewableSubCalendarIds(prisma, workspaceId, before.map((m) => m.subCalendarId), caller);
  const mine = [...new Set([...viewable, ...dedup])];

  // Replace set in one transaction
  const finalRows = await prisma.$transaction(async (tx) => {
    const existing = await tx.subCalendarMembership.findMany({
      where: { entityType, entityId, subCalendarId: { in: mine } },
      select: { id: true, subCalendarId: true },
    });
    const have = new Set(existing.map((e) => e.subCalendarId));
    const want = new Set(dedup);

    const toRemove = existing.filter((e) => !want.has(e.subCalendarId)).map((e) => e.id);
    const toAdd = dedup.filter((id) => !have.has(id));

    if (toRemove.length > 0) {
      await tx.subCalendarMembership.deleteMany({ where: { id: { in: toRemove } } });
    }
    if (toAdd.length > 0) {
      await tx.subCalendarMembership.createMany({
        data: toAdd.map((subCalendarId) => ({
          subCalendarId,
          entityType,
          entityId,
          createdById: caller.userId,
        })),
      });
    }
    return tx.subCalendarMembership.findMany({
      where: { entityType, entityId, subCalendarId: { in: mine } },
      orderBy: { createdAt: "asc" },
    });
  });

  return {
    ok: true,
    data: finalRows.map((r) => ({
      id: r.id,
      subCalendarId: r.subCalendarId,
      entityType: r.entityType as SubCalendarEntityType,
      entityId: r.entityId,
      createdById: r.createdById,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}
