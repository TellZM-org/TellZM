// Sub-calendar memberships — polymorphic associations from Project /
// FormProcessInstance / GTD BaseRecord to SubCalendar. Used by the master
// calendar filter and the per-entity "Calendars" picker.
//
// Permission model:
//   - To set memberships: caller needs edit permission on the entity
//     (project / process instance / GTD record) AND view permission on each
//     sub-calendar being added. Removing a membership only requires entity
//     edit permission (you can always detach).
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

export type CallerCtx = { userId: string; role: MemberRole };

export type MembershipError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "VALIDATION_ERROR"; message: string };

export type MembershipResult<T> = { ok: true; data: T } | { ok: false; error: MembershipError };

const VALID_TYPES: ReadonlyArray<SubCalendarEntityType> = ["PROJECT", "PROCESS_INSTANCE", "GTD_ITEM", "ROUTINE"];

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function listMembershipsForEntity(
  prisma: PrismaClient,
  entityType: SubCalendarEntityType,
  entityId: string,
): Promise<SubCalendarMembershipWithCalendar[]> {
  const rows = await prisma.subCalendarMembership.findMany({
    where: { entityType, entityId },
    include: { subCalendar: { select: { id: true, name: true, color: true } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({
    id: r.id,
    subCalendarId: r.subCalendarId,
    entityType: r.entityType as SubCalendarEntityType,
    entityId: r.entityId,
    createdById: r.createdById,
    createdAt: r.createdAt.toISOString(),
    subCalendarName: r.subCalendar.name,
    subCalendarColor: r.subCalendar.color,
  }));
}

/**
 * Bulk lookup: for a given entityType + list of ids, returns a map of
 * entityId → array of subCalendarId. Used by master-calendar to filter
 * tasks/projects/process instances by the caller's selected sub-calendars.
 */
export async function membershipsByEntityIds(
  prisma: PrismaClient,
  entityType: SubCalendarEntityType,
  entityIds: ReadonlyArray<string>,
): Promise<Map<string, string[]>> {
  if (entityIds.length === 0) return new Map();
  const rows = await prisma.subCalendarMembership.findMany({
    where: { entityType, entityId: { in: [...entityIds] } },
    select: { entityId: true, subCalendarId: true },
  });
  const map = new Map<string, string[]>();
  for (const r of rows) {
    const arr = map.get(r.entityId) ?? [];
    arr.push(r.subCalendarId);
    map.set(r.entityId, arr);
  }
  return map;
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
  entityType: SubCalendarEntityType,
  visibleSubCalendarIds: ReadonlyArray<string>,
): Promise<Set<string>> {
  // All entities of this type that have any membership row.
  const haveAny = await prisma.subCalendarMembership.findMany({
    where: { entityType },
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

/**
 * Authorise the caller to view each sub-calendar in `subCalendarIds`.
 * Returns the IDs the caller cannot view (so the route can 403 on those).
 * Empty array means "all OK".
 */
async function rejectInaccessibleSubCalendars(
  prisma: PrismaClient,
  workspaceId: string,
  subCalendarIds: ReadonlyArray<string>,
  caller: CallerCtx,
): Promise<string[]> {
  if (subCalendarIds.length === 0) return [];
  const subs = await prisma.subCalendar.findMany({
    where: { id: { in: [...subCalendarIds] }, workspaceId },
    select: { id: true, scope: true, createdById: true },
  });
  if (subs.length !== subCalendarIds.length) {
    return subCalendarIds.filter((id) => !subs.find((s) => s.id === id));
  }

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

  const blocked: string[] = [];
  for (const s of subs) {
    const ok = canViewSubCalendar(
      { userId: caller.userId, role: caller.role },
      { scope: s.scope as SubCalendarScope, createdById: s.createdById },
      grantBySubId.get(s.id) ?? null,
    );
    if (!ok) blocked.push(s.id);
  }
  return blocked;
}

/**
 * Replace the entity's full membership set with the supplied sub-calendar ids.
 * Caller must already have been authorised to edit the entity (the route
 * does that gate against project / process / GTD permissions). This service
 * only validates the sub-calendar side.
 */
export async function setMembershipsForEntity(
  prisma: PrismaClient,
  workspaceId: string,
  entityType: SubCalendarEntityType,
  entityId: string,
  subCalendarIds: ReadonlyArray<string>,
  caller: CallerCtx,
): Promise<MembershipResult<SubCalendarMembership[]>> {
  if (!VALID_TYPES.includes(entityType)) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: `Unknown entityType: ${entityType}` } };
  }
  if (caller.role === "GUEST") {
    return { ok: false, error: { code: "FORBIDDEN", message: "GUESTs cannot manage calendar memberships" } };
  }

  // Dedupe + non-empty validation of ids
  const dedup = Array.from(new Set(subCalendarIds.filter((id) => typeof id === "string" && id.length > 0)));

  // Authorise view on every sub-calendar being attached.
  const blocked = await rejectInaccessibleSubCalendars(prisma, workspaceId, dedup, caller);
  if (blocked.length > 0) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: `You don't have access to ${blocked.length} of the requested sub-calendar(s)`,
      },
    };
  }

  // Replace set in one transaction
  const finalRows = await prisma.$transaction(async (tx) => {
    const existing = await tx.subCalendarMembership.findMany({
      where: { entityType, entityId },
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
      where: { entityType, entityId },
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
