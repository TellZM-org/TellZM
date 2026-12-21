import type { PrismaClient } from "@prisma/client";
import { PERMISSION_LEVEL_ORDER } from "@axon/shared-types";

type PermissionResourceType = "WORKSPACE" | "PROJECT" | "TEAM" | "ROUTINE" | "TEMPLATE" | "WORKFLOW" | "INTEGRATION";
type PermissionLevel = "NONE" | "VIEW" | "CREATE" | "EDIT" | "DELETE" | "MANAGE";

// Role → default permission levels per resource type
const ROLE_DEFAULTS: Record<string, Record<string, PermissionLevel>> = {
  OWNER: {
    WORKSPACE: "MANAGE", PROJECT: "MANAGE", TEAM: "MANAGE",
    ROUTINE: "MANAGE", TEMPLATE: "MANAGE", WORKFLOW: "MANAGE", INTEGRATION: "MANAGE",
  },
  ADMIN: {
    WORKSPACE: "MANAGE", PROJECT: "MANAGE", TEAM: "MANAGE",
    ROUTINE: "MANAGE", TEMPLATE: "MANAGE", WORKFLOW: "MANAGE", INTEGRATION: "MANAGE",
  },
  MEMBER: {
    WORKSPACE: "VIEW", PROJECT: "EDIT", TEAM: "VIEW",
    ROUTINE: "EDIT", TEMPLATE: "EDIT", WORKFLOW: "EDIT", INTEGRATION: "VIEW",
  },
  GUEST: {
    WORKSPACE: "NONE", PROJECT: "VIEW", TEAM: "NONE",
    ROUTINE: "NONE", TEMPLATE: "NONE", WORKFLOW: "NONE", INTEGRATION: "NONE",
  },
};

function levelValue(level: string): number {
  return PERMISSION_LEVEL_ORDER[level] ?? 0;
}

function maxLevel(...levels: string[]): PermissionLevel {
  let max = 0;
  let maxName: PermissionLevel = "NONE";
  for (const l of levels) {
    const v = levelValue(l);
    if (v > max) { max = v; maxName = l as PermissionLevel; }
  }
  return maxName;
}

/**
 * Membership means ACTIVE membership of a non-deleted workspace (R5): a
 * deactivated member, or a member of a soft-deleted workspace, is not a
 * member here. One query — the role rides along on the same row.
 */
async function fetchActiveMember(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<{ role: string } | null> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true, isActive: true, workspace: { select: { deletedAt: true } } },
  });
  if (!member || !member.isActive || member.workspace.deletedAt !== null) return null;
  return { role: member.role };
}

/**
 * Check if a user has at least the required permission level on a resource.
 */
export async function checkPermission(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  resourceType: PermissionResourceType,
  requiredLevel: PermissionLevel,
  resourceId?: string,
): Promise<boolean> {
  // Get workspace membership
  const member = await fetchActiveMember(prisma, workspaceId, userId);
  if (!member) return false;

  // OWNER always has full access
  if (member.role === "OWNER") return true;

  // Get role default
  const roleDefaults = ROLE_DEFAULTS[member.role] ?? ROLE_DEFAULTS["GUEST"]!;
  const roleDefault = roleDefaults[resourceType] ?? "NONE";

  // If role default already meets requirement, fast path
  if (levelValue(roleDefault) >= levelValue(requiredLevel)) return true;

  // Get user's team IDs
  const teamMemberships = await prisma.teamMember.findMany({
    where: { userId, team: { workspaceId } },
    select: { teamId: true },
  });
  const teamIds = teamMemberships.map((tm) => tm.teamId);

  // Query all matching permissions (direct user + team grants)
  const subjectFilter = [
    { subjectType: "USER" as const, subjectId: userId },
    ...(teamIds.length > 0 ? [{ subjectType: "TEAM" as const, subjectId: { in: teamIds } }] : []),
  ];

  const resourceFilter = resourceId
    ? [{ resourceId: null }, { resourceId }]
    : [{ resourceId: null }];

  const permissions = await prisma.permission.findMany({
    where: {
      workspaceId,
      resourceType,
      AND: [
        { OR: subjectFilter },
        { OR: resourceFilter },
      ],
    },
    select: { level: true, resourceId: true },
  });

  // Collect all applicable levels
  const levels = [roleDefault, ...permissions.map((p) => p.level)];

  // If checking a specific resource, also check if there's a type-level grant
  // that applies (resourceId = null means "all of this type")
  const effective = maxLevel(...levels);

  return levelValue(effective) >= levelValue(requiredLevel);
}

/**
 * Get full effective permissions map for a user (for the matrix UI).
 */
/**
 * Get all project IDs a user can access (VIEW+) in a workspace.
 * OWNER/ADMIN see all projects; MEMBER/GUEST are filtered by permission grants.
 */
export async function getAccessibleProjectIds(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<string[]> {
  const member = await fetchActiveMember(prisma, workspaceId, userId);
  if (!member) return [];

  // OWNER/ADMIN see all projects (excluding soft-deleted; archived projects
  // remain accessible because users may still review tasks inside them).
  if (member.role === "OWNER" || member.role === "ADMIN") {
    const projects = await prisma.project.findMany({
      where: { workspaceId, deletedAt: null },
      select: { id: true },
    });
    return projects.map((p) => p.id);
  }

  // For MEMBER/GUEST: use role defaults + batch permission query (1 query instead of N)
  const roleDefaults = ROLE_DEFAULTS[member.role] ?? ROLE_DEFAULTS["GUEST"]!;
  const roleDefaultLevel = levelValue(roleDefaults["PROJECT"] ?? "NONE");

  // If role default already grants VIEW, they can see all projects
  if (roleDefaultLevel >= levelValue("VIEW")) {
    const projects = await prisma.project.findMany({
      where: { workspaceId, deletedAt: null },
      select: { id: true },
    });
    return projects.map((p) => p.id);
  }

  // Otherwise, check explicit permission grants (batch query)
  const allProjects = await prisma.project.findMany({
    where: { workspaceId, deletedAt: null },
    select: { id: true },
  });

  // Get user's teams in this workspace
  const teamMemberships = await prisma.teamMember.findMany({
    where: { userId, team: { workspaceId } },
    select: { teamId: true },
  });
  const teamIds = teamMemberships.map((tm) => tm.teamId);

  // Single query: get all PROJECT permissions for this user + their teams
  const subjectFilter = [
    { subjectType: "USER" as const, subjectId: userId },
    ...(teamIds.length > 0 ? [{ subjectType: "TEAM" as const, subjectId: { in: teamIds } }] : []),
  ];

  const projectPerms = await prisma.permission.findMany({
    where: {
      workspaceId,
      resourceType: "PROJECT",
      OR: subjectFilter,
      level: { notIn: ["NONE"] },
    },
    select: { resourceId: true, level: true },
  });

  // Build set of accessible project IDs
  const accessibleSet = new Set<string>();

  // Type-level grants (resourceId = null) → access to ALL projects
  const hasTypeGrant = projectPerms.some((p) => p.resourceId === null && levelValue(p.level) >= levelValue("VIEW"));
  if (hasTypeGrant) {
    return allProjects.map((p) => p.id);
  }

  // Instance-level grants
  for (const perm of projectPerms) {
    if (perm.resourceId && levelValue(perm.level) >= levelValue("VIEW")) {
      accessibleSet.add(perm.resourceId);
    }
  }

  return allProjects.filter((p) => accessibleSet.has(p.id)).map((p) => p.id);
}

export async function getEffectivePermissions(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<{ role: string; permissions: Record<string, Record<string, string>> }> {
  const member = await fetchActiveMember(prisma, workspaceId, userId);
  if (!member) return { role: "NONE", permissions: {} };

  const roleDefaults = ROLE_DEFAULTS[member.role] ?? ROLE_DEFAULTS["GUEST"]!;

  // Get user's team IDs
  const teamMemberships = await prisma.teamMember.findMany({
    where: { userId, team: { workspaceId } },
    select: { teamId: true },
  });
  const teamIds = teamMemberships.map((tm) => tm.teamId);

  // Get all permissions for user + teams in this workspace
  const allPerms = await prisma.permission.findMany({
    where: {
      workspaceId,
      OR: [
        { subjectType: "USER", subjectId: userId },
        ...(teamIds.length > 0 ? [{ subjectType: "TEAM" as const, subjectId: { in: teamIds } }] : []),
      ],
    },
    select: { resourceType: true, resourceId: true, level: true },
  });

  // Build permissions map
  const resourceTypes: PermissionResourceType[] = ["WORKSPACE", "PROJECT", "TEAM", "ROUTINE", "TEMPLATE", "WORKFLOW", "INTEGRATION"];
  const result: Record<string, Record<string, string>> = {};

  for (const rt of resourceTypes) {
    result[rt] = { _default: roleDefaults[rt] ?? "NONE" };
  }

  // Apply grants (take max with existing)
  for (const perm of allPerms) {
    const key = perm.resourceId ?? "_default";
    const current = result[perm.resourceType]?.[key] ?? "NONE";
    const effective = maxLevel(current, perm.level);
    if (!result[perm.resourceType]) result[perm.resourceType] = {};
    result[perm.resourceType]![key] = effective;
  }

  return { role: member.role, permissions: result };
}
