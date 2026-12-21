// Sub-calendar permissions helpers (feature 055-master-calendar).
//
// Three scopes:
//
//   PERSONAL
//     - Visible only to the creator. Workspace OWNER/ADMIN do NOT see them.
//     - Editable only by the creator.
//
//   WORKSPACE
//     - Visible to every workspace member (including GUEST).
//     - Editable by the creator OR workspace OWNER/ADMIN.
//     - GUESTs are read-only on every sub-calendar regardless of scope.
//
//   TEAMS_AND_USERS
//     - Visible only to: the creator, workspace OWNER/ADMIN, and any user
//       holding a SubCalendarAccess grant directly OR via team membership.
//     - Editable by: the creator, workspace OWNER/ADMIN, and any user whose
//       grant level (or any team-grant they inherit) is EDIT.
//
//   Scope flips
//     - Allowed only by the creator. Admins cannot privatise / publicise
//       / restrict someone else's calendar.

import type { MemberRole } from "@prisma/client";
import type {
  SubCalendar,
  SubCalendarAccessLevel,
  SubCalendarScope,
} from "@axon/shared-types";

export type CallerContext = {
  userId: string;
  /** The caller's role in the sub-calendar's workspace. `null` if not a member. */
  role: MemberRole | null;
};

/**
 * Effective grant for a caller on a TEAMS_AND_USERS sub-calendar. `null`
 * means "no grant"; "VIEW" or "EDIT" otherwise. Aggregates direct user grants
 * with grants inherited from the caller's team memberships, taking the
 * strongest level.
 */
export type CallerGrant = SubCalendarAccessLevel | null;

function isAdmin(role: MemberRole | null): boolean {
  return role === "ADMIN" || role === "OWNER";
}

/**
 * Whether the caller may see this sub-calendar in lists and feeds.
 *   PERSONAL        — creator only
 *   WORKSPACE       — any workspace member (incl. GUEST)
 *   TEAMS_AND_USERS — creator OR OWNER/ADMIN OR has any grant
 */
export function canViewSubCalendar(
  caller: CallerContext,
  sc: Pick<SubCalendar, "scope" | "createdById">,
  callerGrant: CallerGrant = null,
): boolean {
  if (caller.role === null) return false;
  if (sc.scope === "PERSONAL") return sc.createdById === caller.userId;
  if (sc.scope === "WORKSPACE") return true;
  // TEAMS_AND_USERS
  if (sc.createdById === caller.userId) return true;
  if (isAdmin(caller.role)) return true;
  return callerGrant !== null;
}

/**
 * Whether the caller may edit this sub-calendar's metadata or its events.
 * GUESTs cannot edit anything.
 *   PERSONAL        — creator only
 *   WORKSPACE       — creator + ADMIN/OWNER
 *   TEAMS_AND_USERS — creator + ADMIN/OWNER + any grant of level EDIT
 */
export function canEditSubCalendar(
  caller: CallerContext,
  sc: Pick<SubCalendar, "scope" | "createdById">,
  callerGrant: CallerGrant = null,
): boolean {
  if (caller.role === null) return false;
  if (caller.role === "GUEST") return false;
  if (sc.scope === "PERSONAL") return sc.createdById === caller.userId;
  if (sc.createdById === caller.userId) return true;
  if (isAdmin(caller.role)) return true;
  if (sc.scope === "TEAMS_AND_USERS") return callerGrant === "EDIT";
  // WORKSPACE for non-creator non-admin
  return false;
}

/**
 * Whether the caller may flip the sub-calendar's scope. Creator only.
 */
export function canChangeScope(
  caller: CallerContext,
  sc: Pick<SubCalendar, "createdById">,
): boolean {
  if (caller.role === null) return false;
  return sc.createdById === caller.userId;
}

/**
 * Whether the caller may grant or revoke access on this sub-calendar.
 * Same as edit access, scoped to TEAMS_AND_USERS calendars (no other scope
 * has a grant list).
 */
export function canManageAccess(
  caller: CallerContext,
  sc: Pick<SubCalendar, "scope" | "createdById">,
): boolean {
  if (sc.scope !== "TEAMS_AND_USERS") return false;
  if (caller.role === null || caller.role === "GUEST") return false;
  if (sc.createdById === caller.userId) return true;
  return isAdmin(caller.role);
}

/**
 * Whether the caller may create new sub-calendars in their workspace.
 * GUESTs cannot create any. Anyone else (MEMBER, ADMIN, OWNER) can.
 */
export function canCreateSubCalendar(caller: CallerContext, _scope: SubCalendarScope): boolean {
  if (caller.role === null) return false;
  if (caller.role === "GUEST") return false;
  return true;
}

/**
 * Aggregate the strongest grant a caller holds on a sub-calendar, given
 * the full access list (rows for users + teams) and the caller's team
 * memberships in this workspace. Returns `null` if no grant.
 *
 * Pure function — push the access rows + team-id set in from the service.
 */
export function aggregateCallerGrant(
  callerUserId: string,
  callerTeamIds: ReadonlyArray<string>,
  accessRows: ReadonlyArray<{ userId: string | null; teamId: string | null; level: SubCalendarAccessLevel }>,
): CallerGrant {
  let best: CallerGrant = null;
  const teamSet = new Set(callerTeamIds);
  for (const row of accessRows) {
    const matches =
      (row.userId !== null && row.userId === callerUserId) ||
      (row.teamId !== null && teamSet.has(row.teamId));
    if (!matches) continue;
    if (row.level === "EDIT") return "EDIT"; // can't beat this
    if (row.level === "VIEW" && best === null) best = "VIEW";
  }
  return best;
}
