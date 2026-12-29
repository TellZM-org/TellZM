import type { PrismaClient } from "@prisma/client";
import {
  BUILT_IN_ROLE_DEFAULTS,
  type CapabilityScope,
  type CapabilityValue,
  type ReachCapability,
  SCOPE_ORDER,
  SCOPED_CAPABILITIES,
  capabilityToBool,
  capabilityToScope,
} from "@axon/shared-types";
import { noteRightAsked } from "../lib/right-asked.js";

type CapabilitiesMap = Record<string, CapabilityValue>;

function maxScope(a: CapabilityScope, b: CapabilityScope): CapabilityScope {
  return SCOPE_ORDER[a] >= SCOPE_ORDER[b] ? a : b;
}

function mergeCapValue(existing: CapabilityValue | undefined, incoming: CapabilityValue): CapabilityValue {
  if (existing === undefined) return incoming;
  if (SCOPED_CAPABILITIES.has("")) {
    // handled per-key below
  }
  // Both boolean
  if (typeof existing === "boolean" && typeof incoming === "boolean") {
    return existing || incoming;
  }
  // Both scope
  const eScope = capabilityToScope(existing);
  const iScope = capabilityToScope(incoming);
  return maxScope(eScope, iScope);
}

async function rightsOfType(prisma: PrismaClient, workspaceId: string, type: "ADMIN" | "MEMBER" | "GUEST"): Promise<unknown> {
  const standard = BUILT_IN_ROLE_DEFAULTS[type];
  const stored = await prisma.workspaceRole.findFirst({
    where: { workspaceId, isBuiltIn: true, name: standard.name },
    select: { capabilities: true },
  });
  return stored?.capabilities ?? standard.capabilities;
}

export async function getEffectiveCapabilities(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<{ capabilities: CapabilitiesMap; /** Changes nothing, whatever a team adds (spec 086). */ isGuest: boolean; personalRole: { id: string; name: string } | null; teamRoles: Array<{ teamId: string; teamName: string; roleId: string; roleName: string }> }> {
  // ─── Layer 1: direct WorkspaceMember (personal role) ────────────────────
  // Membership means ACTIVE membership (R5): the row must have isActive true,
  // the workspace must not be soft-deleted, and the user must not be
  // soft-deleted. Anything else — no row, a deactivated member, a member of a
  // deleted workspace — gets NO personal-role and NO team-role capabilities.
  // Layer 3 below keeps its own (company-grant) rules.
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    include: {
      workspaceRole: true,
      workspace: { select: { deletedAt: true } },
      user: { select: { deletedAt: true } },
    },
  });
  // Somebody without a role record holds the built-in role of their type, as in project-access/facts.ts (spec 088).
  const activeMember =
    member !== null &&
    member.isActive &&
    member.workspace.deletedAt === null &&
    member.user.deletedAt === null;
  // An owner has every right, whatever role is stored beside the ownership (spec 088 FR-006).
  const personalCaps: CapabilitiesMap = !activeMember
    ? {}
    : member.role === "OWNER"
      ? BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities
      : ((member.workspaceRole?.capabilities ?? (await rightsOfType(prisma, workspaceId, member.role))) as CapabilitiesMap);
  const personalRole =
    activeMember && member?.workspaceRole
      ? { id: member.workspaceRole.id, name: member.workspaceRole.name }
      : null;
  const allCaps: CapabilitiesMap = { ...personalCaps };

  // ─── Layer 2: team-role union (existing) ────────────────────────────────
  const teamRoles: Array<{ teamId: string; teamName: string; roleId: string; roleName: string }> = [];
  const teamMemberships = activeMember
    ? await prisma.teamMember.findMany({
        where: { userId, team: { workspaceId } },
        include: { team: { include: { workspaceRole: true } } },
      })
    : [];
  for (const tm of teamMemberships) {
    if (tm.team.workspaceRole) {
      const teamCaps = (tm.team.workspaceRole.capabilities ?? {}) as CapabilitiesMap;
      teamRoles.push({
        teamId: tm.team.id,
        teamName: tm.team.name,
        roleId: tm.team.workspaceRole.id,
        roleName: tm.team.workspaceRole.name,
      });
      for (const [key, val] of Object.entries(teamCaps)) {
        allCaps[key] = mergeCapValue(allCaps[key], val);
      }
    }
  }

  // ─── Layer 3: cross-tenant CompanyAccessGrants (feature: agencies) ──────
  // If the caller is an active CompanyMember of a Company that is NOT the
  // workspace's owner Company, and that Company holds an active
  // CompanyAccessGrant on this workspace, union in the capabilities of the
  // mapped workspace role for any agency-role the user holds in that
  // Company. Resolves agency roles via WorkspaceRoleMember (same table the
  // personal-role lookup uses).
  // R5: a SOFT-DELETED workspace grants nothing — not even through the
  // agency company-grant layer. Reading the row with deletedAt: null keeps
  // every live-workspace grant working and cuts the layer off once deleted.
  const wsRow = await prisma.workspace.findFirst({
    where: { id: workspaceId, deletedAt: null },
    select: { companyId: true },
  });
  if (wsRow?.companyId) {
    const userAgencyMemberships = await prisma.companyMember.findMany({
      where: { userId, isActive: true, companyId: { not: wsRow.companyId }, company: { deletedAt: null } },
      select: { companyId: true },
    });
    if (userAgencyMemberships.length > 0) {
      const agencyCompanyIds = userAgencyMemberships.map((m) => m.companyId);
      const grants = await prisma.companyAccessGrant.findMany({
        where: {
          workspaceId,
          revokedAt: null,
          agencyCompanyId: { in: agencyCompanyIds },
        },
      });
      if (grants.length > 0) {
        // The user's workspace-role memberships (any workspace) — used to
        // determine which agency-side WorkspaceRoles the user holds.
        const userWsRoles = await prisma.workspaceRoleMember.findMany({
          where: { userId },
          select: { roleId: true },
        });
        const userRoleIds = new Set(userWsRoles.map((r) => r.roleId));
        for (const grant of grants) {
          const mappings = (grant.roleMappings ?? {}) as Record<string, string>;
          for (const [agencyRoleId, wsRoleId] of Object.entries(mappings)) {
            if (!userRoleIds.has(agencyRoleId)) continue;
            const targetRole = await prisma.workspaceRole.findUnique({
              where: { id: wsRoleId },
              select: { capabilities: true },
            });
            if (targetRole) {
              const targetCaps = (targetRole.capabilities ?? {}) as CapabilitiesMap;
              for (const [k, v] of Object.entries(targetCaps)) {
                allCaps[k] = mergeCapValue(allCaps[k], v);
              }
            }
          }
        }
      }
    }
  }

  return { capabilities: allCaps, isGuest: member?.role === "GUEST", personalRole, teamRoles };
}

export async function hasCapability(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  capability: string,
): Promise<boolean> {
  noteRightAsked(capability);
  const { capabilities } = await getEffectiveCapabilities(prisma, userId, workspaceId);
  return capabilityToBool(capabilities[capability] ?? false);
}

/**
 * Check if a user has a capability at a specific scope level.
 * For scoped capabilities, checks if the user's scope >= required scope.
 * For boolean capabilities, any truthy value passes.
 */
export async function hasCapabilityAtScope(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  capability: string,
  requiredScope: CapabilityScope,
): Promise<boolean> {
  noteRightAsked(capability);
  const { capabilities } = await getEffectiveCapabilities(prisma, userId, workspaceId);
  const val = capabilities[capability];
  if (val === undefined) return false;
  const userScope = capabilityToScope(val);
  return SCOPE_ORDER[userScope] >= SCOPE_ORDER[requiredScope];
}

/**
 * Get the effective scope level for a capability.
 * Returns "none" if the user doesn't have the capability.
 */
export async function getCapabilityScope(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  capability: string,
): Promise<CapabilityScope> {
  noteRightAsked(capability);
  const { capabilities } = await getEffectiveCapabilities(prisma, userId, workspaceId);
  const val = capabilities[capability];
  if (val === undefined) return "none";
  return capabilityToScope(val);
}

/**
 * The outcome of a scoped capability check against the people a resource
 * belongs to (spec 078 T209).
 *   allowed       — the caller's scope covers every owner.
 *   no_capability — the caller's scope is "none".
 *   out_of_scope  — the caller holds the capability, but at a scope ("own" or
 *                   "team") that does not reach at least one owner.
 */
export type ScopedDecision = "allowed" | "no_capability" | "out_of_scope";

/**
 * Decide a scoped capability for a resource owned by `ownerIds` (several when
 * one request touches several resources — every one must be covered).
 *   workspace — always allowed.
 *   team      — every owner is the caller or shares a team of this workspace
 *               with the caller.
 *   own       — every owner is the caller.
 * An empty owner list is never covered by "own" or "team".
 */
export async function decideScopedAccess(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  capability: string,
  ownerIds: Array<string | null | undefined>,
): Promise<ScopedDecision> {
  const scope = await getCapabilityScope(prisma, userId, workspaceId, capability);
  if (scope === "workspace") return "allowed";
  if (scope === "none") return "no_capability";

  if (ownerIds.length === 0) return "out_of_scope";
  if (ownerIds.some((id) => !id)) return "out_of_scope";
  const others = [...new Set(ownerIds as string[])].filter((id) => id !== userId);
  if (others.length === 0) return "allowed";
  if (scope === "own") return "out_of_scope";

  // scope === "team": every other owner must be a teammate in this workspace.
  const myTeams = await prisma.teamMember.findMany({
    where: { userId, team: { workspaceId } },
    select: { teamId: true },
  });
  if (myTeams.length === 0) return "out_of_scope";
  const mates = await prisma.teamMember.findMany({
    where: { teamId: { in: myTeams.map((t) => t.teamId) }, userId: { in: others } },
    select: { userId: true },
  });
  const mateIds = new Set(mates.map((m) => m.userId));
  return others.every((id) => mateIds.has(id)) ? "allowed" : "out_of_scope";
}

/**
 * The same for something that belongs to several people, each of whom is enough: a run belongs to its starter and to the
 * maker of its process (spec 088). `decideScopedAccess` asks that every one is covered.
 */
export async function reachesAnyOf(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  capability: ReachCapability,
  ownerIds: Array<string | null | undefined>,
): Promise<boolean> {
  const people = [...new Set(ownerIds.filter((id): id is string => Boolean(id)))];
  const decisions = await Promise.all(
    (people.length === 0 ? [[]] : people.map((id) => [id])).map((one) => decideScopedAccess(prisma, userId, workspaceId, capability, one)),
  );
  return decisions.includes("allowed");
}
