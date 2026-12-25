import { Prisma, type PrismaClient } from "@prisma/client";
import {
  BUILT_IN_ROLE_DEFAULTS,
  SCOPE_ORDER,
  capabilityToScope,
  type CapabilityValue,
  type ProjectScope,
} from "@axon/shared-types";
import type { ProjectFacts } from "./decide.js";

// Where the facts of the rule come from (spec 086, research R1 and R2). Loading and calculating are apart: one loading
// answers for many people. Every request waits for this, so what belongs together is one statement (walks.md, load).

type Db = PrismaClient | Prisma.TransactionClient;
type MemberType = "OWNER" | "ADMIN" | "MEMBER" | "GUEST";

export type AccessSnapshot = {
  workspaceId: string;
  /** Active members of a live workspace only. */
  people: Map<string, { type: MemberType; roleId: string | null }>;
  /** "View Projects" of each role that somebody here holds; null = the role has no value. */
  roles: Map<string, ProjectScope | null>;
  /** For a membership without a role record: the built-in role of its type. */
  scopeOfType: Record<MemberType, ProjectScope>;
  teams: Map<string, { roleId: string | null; userIds: Set<string> }>;
  /** The projects in which each person is a member: only of people in `people` and `teams`. */
  projectsOf: Map<string, ReadonlySet<string>>;
  grants: { subjectType: "USER" | "TEAM"; subjectId: string; projectId: string | null }[];
  /** Roles that a partner agency gives to its people here, by grant. */
  agency: Map<string, { roleId: string; userId: string }[]>;
};

function wider(a: ProjectScope, b: ProjectScope): ProjectScope {
  return SCOPE_ORDER[a] >= SCOPE_ORDER[b] ? a : b;
}

/** The stored value of a role. Null when the role has none: such a role opens nothing by itself. */
export function projectScopeOf(capabilities: unknown): ProjectScope | null {
  if (capabilities === null || typeof capabilities !== "object") return null;
  const value = (capabilities as Record<string, unknown>)["view_projects"];
  if (typeof value !== "boolean" && !(typeof value === "string" && value in SCOPE_ORDER)) return null;
  return capabilityToScope(value as CapabilityValue);
}

const BUILT_IN_NAMES: Record<MemberType, string> = {
  OWNER: BUILT_IN_ROLE_DEFAULTS.OWNER.name,
  ADMIN: BUILT_IN_ROLE_DEFAULTS.ADMIN.name,
  MEMBER: BUILT_IN_ROLE_DEFAULTS.MEMBER.name,
  GUEST: BUILT_IN_ROLE_DEFAULTS.GUEST.name,
};

export function emptySnapshot(workspaceId: string): AccessSnapshot {
  return {
    workspaceId,
    people: new Map(),
    roles: new Map(),
    scopeOfType: { OWNER: "workspace", ADMIN: "workspace", MEMBER: "none", GUEST: "none" },
    teams: new Map(),
    projectsOf: new Map(),
    grants: [],
    agency: new Map(),
  };
}

/** The facts of one person, or null for somebody who is no active member. */
export function factsOf(snapshot: AccessSnapshot, userId: string): ProjectFacts | null {
  const person = snapshot.people.get(userId);
  if (person === undefined) return null;

  let scope: ProjectScope =
    person.roleId === null ? snapshot.scopeOfType[person.type] : (snapshot.roles.get(person.roleId) ?? "none");
  const teamIds = new Set<string>();
  const teammates = new Set<string>();
  for (const [teamId, team] of snapshot.teams) {
    if (!team.userIds.has(userId)) continue;
    teamIds.add(teamId);
    if (team.roleId !== null) scope = wider(scope, snapshot.roles.get(team.roleId) ?? "none");
    for (const mate of team.userIds) if (mate !== userId && snapshot.people.has(mate)) teammates.add(mate);
  }
  for (const held of snapshot.agency.values()) {
    for (const entry of held) {
      if (entry.userId === userId) scope = wider(scope, snapshot.roles.get(entry.roleId) ?? "none");
    }
  }

  // Only for the setting it counts for: this runs for everybody of a workspace at once.
  const teammatesMemberOf = new Set<string>();
  if (scope === "team") {
    for (const mate of teammates) for (const projectId of snapshot.projectsOf.get(mate) ?? []) teammatesMemberOf.add(projectId);
  }

  const granted = new Set<string>();
  let grantForAll = false;
  for (const grant of snapshot.grants) {
    const counts = grant.subjectType === "USER" ? grant.subjectId === userId : teamIds.has(grant.subjectId);
    if (!counts) continue;
    if (grant.projectId === null) grantForAll = true;
    else granted.add(grant.projectId);
  }

  return {
    isWorkspaceOwner: person.type === "OWNER",
    scope,
    memberOf: snapshot.projectsOf.get(userId) ?? new Set(),
    teammatesMemberOf,
    grants: { all: grantForAll, projectIds: granted },
  };
}

type LoadOptions = {
  /** Only these people (and, where their setting is "team", what teammates open to them). Everybody when left out. */
  userIds?: readonly string[];
  /** Also members of deleted projects, for the bin. */
  withDeletedProjects?: boolean;
  /**
   * Load everything, also for people whose own role already opens all projects. The daily use leaves it out and is done
   * after one query for them.
   */
  complete?: boolean;
};

export async function loadAccessSnapshot(
  db: Db,
  workspaceId: string,
  options: LoadOptions = {},
): Promise<AccessSnapshot> {
  const snapshot = emptySnapshot(workspaceId);
  const only = options.userIds === undefined ? undefined : [...new Set(options.userIds)];

  // ─── The people and their own roles ───────────────────────────────────────
  const members = await loadMembers(db, workspaceId, only);
  for (const member of members) {
    snapshot.people.set(member.userId, { type: member.role, roleId: member.roleId });
    if (member.roleId !== null) snapshot.roles.set(member.roleId, projectScopeOf(member.capabilities));
  }
  if (members.length === 0) return snapshot;
  const undecided = members.filter(
    (member) => member.role !== "OWNER" && !(member.roleId !== null && snapshot.roles.get(member.roleId) === "workspace"),
  );
  if (options.complete !== true && undecided.length === 0) return snapshot;

  // ─── What does not need each other runs together: every request of a limited person waits for this ───────
  const wanted = { workspaceId, ...(options.withDeletedProjects === true ? {} : { deletedAt: null }) };
  const [teams, builtIn, grants, memberships] = await Promise.all([
    db.$queryRaw<{ id: string; roleId: string | null; capabilities: unknown; userIds: string[] }[]>(Prisma.sql`
      SELECT t."id", t."roleId", r."capabilities",
        ARRAY(SELECT m."userId" FROM "TeamMember" m WHERE m."teamId" = t."id") AS "userIds"
      FROM "Team" t LEFT JOIN "WorkspaceRole" r ON r."id" = t."roleId"
      WHERE t."workspaceId" = ${workspaceId} ${
        only === undefined
          ? Prisma.empty
          : Prisma.sql`AND t."id" IN (SELECT "teamId" FROM "TeamMember" WHERE "userId" = ANY(${only}::text[]))`
      }`),
    undecided.some((member) => member.roleId === null)
      ? db.workspaceRole.findMany({
          where: { workspaceId, isBuiltIn: true, name: { in: Object.values(BUILT_IN_NAMES) } },
          select: { name: true, capabilities: true },
        })
      : null,
    loadGrants(db, wanted, only),
    loadProjectsOf(db, wanted, only),
    loadAgencyRoles(db, snapshot, members.map((member) => member.userId)),
  ]);
  for (const type of ["ADMIN", "MEMBER", "GUEST"] as const) {
    const stored = builtIn?.find((role) => role.name === BUILT_IN_NAMES[type]);
    snapshot.scopeOfType[type] =
      (stored === undefined ? null : projectScopeOf(stored.capabilities)) ??
      capabilityToScope(BUILT_IN_ROLE_DEFAULTS[type].capabilities.view_projects);
  }
  for (const team of teams) {
    snapshot.teams.set(team.id, { roleId: team.roleId, userIds: new Set(team.userIds) });
    if (team.roleId !== null) snapshot.roles.set(team.roleId, projectScopeOf(team.capabilities));
  }
  snapshot.grants = grants;
  for (const row of memberships) snapshot.projectsOf.set(row.userId, new Set(row.projectIds));

  // ─── Teammates, only for somebody who sees their projects ─────────────────
  if (only === undefined) return snapshot;
  if (options.complete !== true && !members.some(({ userId }) => factsOf(snapshot, userId)?.scope === "team")) return snapshot;
  const mates = [...new Set(teams.flatMap((team) => team.userIds))].filter((userId) => !snapshot.people.has(userId));
  if (mates.length === 0) return snapshot;
  const [activeMates, matesProjects] = await Promise.all([
    // They count only while they are active members themselves.
    loadMembers(db, workspaceId, mates),
    loadProjectsOf(db, wanted, mates),
  ]);
  for (const mate of activeMates) snapshot.people.set(mate.userId, { type: mate.role, roleId: mate.roleId });
  for (const row of matesProjects) snapshot.projectsOf.set(row.userId, new Set(row.projectIds));
  return snapshot;
}

/** Active members of a live workspace, with the content of their role. */
function loadMembers(db: Db, workspaceId: string, userIds: string[] | undefined) {
  return db.$queryRaw<{ userId: string; role: MemberType; roleId: string | null; capabilities: unknown }[]>(Prisma.sql`
    SELECT m."userId", m."role"::text AS "role", m."roleId", r."capabilities"
    FROM "WorkspaceMember" m
    JOIN "Workspace" w ON w."id" = m."workspaceId" AND w."deletedAt" IS NULL
    JOIN "User" u ON u."id" = m."userId" AND u."deletedAt" IS NULL
    LEFT JOIN "WorkspaceRole" r ON r."id" = m."roleId"
    WHERE m."workspaceId" = ${workspaceId} AND m."isActive"
      ${userIds === undefined ? Prisma.empty : Prisma.sql`AND m."userId" = ANY(${userIds}::text[])`}`);
}

type WantedProjects = { workspaceId: string; deletedAt?: null };

function loadProjectsOf(db: Db, wanted: WantedProjects, userIds: string[] | undefined) {
  return db.$queryRaw<{ userId: string; projectIds: string[] }[]>(Prisma.sql`
    SELECT m."userId", ARRAY_AGG(m."projectId") AS "projectIds"
    FROM "ProjectMember" m JOIN "Project" p ON p."id" = m."projectId"
    WHERE p."workspaceId" = ${wanted.workspaceId} ${"deletedAt" in wanted ? Prisma.sql`AND p."deletedAt" IS NULL` : Prisma.empty}
      ${userIds === undefined ? Prisma.empty : Prisma.sql`AND m."userId" = ANY(${userIds}::text[])`}
    GROUP BY m."userId"`);
}

/** Grants of these people and of all teams; those of other teams count for nobody in `factsOf`. */
async function loadGrants(db: Db, wanted: WantedProjects, userIds: string[] | undefined): Promise<AccessSnapshot["grants"]> {
  const grants = await db.permission.findMany({
    where: {
      workspaceId: wanted.workspaceId,
      resourceType: "PROJECT",
      level: { not: "NONE" },
      ...(userIds === undefined ? {} : { OR: [{ subjectType: "USER", subjectId: { in: userIds } }, { subjectType: "TEAM" }] }),
    },
    select: { subjectType: true, subjectId: true, resourceId: true },
  });
  // A grant names its project without a foreign key: it stays when the project is deleted.
  const named = [...new Set(grants.flatMap((grant) => grant.resourceId ?? []))];
  const live = named.length === 0 ? [] : await db.project.findMany({ where: { id: { in: named }, ...wanted }, select: { id: true } });
  const grantable = new Set(live.map((project) => project.id));
  return grants
    .filter((grant) => grant.resourceId === null || grantable.has(grant.resourceId))
    .map((grant) => ({ subjectType: grant.subjectType, subjectId: grant.subjectId, projectId: grant.resourceId }));
}

/** Workspaces of other companies where people work because they hold this role in the workspace of their own company. */
export async function workspacesReachedByRole(db: Db, roleId: string): Promise<string[]> {
  const role = await db.workspaceRole.findUnique({ where: { id: roleId }, select: { workspace: { select: { companyId: true } } } });
  const agencyCompanyId = role?.workspace.companyId;
  if (!agencyCompanyId) return [];
  const grants = await db.companyAccessGrant.findMany({
    where: { agencyCompanyId, revokedAt: null },
    select: { workspaceId: true, roleMappings: true },
  });
  return [...new Set(grants.flatMap((grant) => (roleId in ((grant.roleMappings ?? {}) as object) ? [grant.workspaceId] : [])))];
}

/** Workspaces of other companies where people of this company work. Leaving the company closes them. */
export async function workspacesReachedByCompany(db: Db, companyId: string): Promise<string[]> {
  const grants = await db.companyAccessGrant.findMany({
    where: { agencyCompanyId: companyId, revokedAt: null },
    select: { workspaceId: true },
    distinct: ["workspaceId"],
  });
  return grants.map((grant) => grant.workspaceId);
}

/**
 * Layer 3 of `getEffectiveCapabilities`: a person of a partner company holds the workspace role that the grant maps to
 * their role over there. The same conditions as in permission-resolver.service.ts.
 */
async function loadAgencyRoles(db: Db, snapshot: AccessSnapshot, userIds: string[]): Promise<void> {
  const grants = await db.$queryRaw<{ id: string; agencyCompanyId: string; roleMappings: unknown }[]>(Prisma.sql`
    SELECT g."id", g."agencyCompanyId", g."roleMappings"
    FROM "CompanyAccessGrant" g JOIN "Workspace" w ON w."id" = g."workspaceId"
    WHERE g."workspaceId" = ${snapshot.workspaceId} AND g."revokedAt" IS NULL AND w."companyId" <> g."agencyCompanyId"`);
  if (grants.length === 0) return;
  const [employees, held] = await Promise.all([
    db.companyMember.findMany({
      where: { userId: { in: userIds }, isActive: true, companyId: { in: grants.map((grant) => grant.agencyCompanyId) } },
      select: { userId: true, companyId: true },
    }),
    db.workspaceRoleMember.findMany({ where: { userId: { in: userIds } }, select: { userId: true, roleId: true } }),
  ]);
  const targets = new Set<string>();
  for (const grant of grants) {
    const mappings = (grant.roleMappings ?? {}) as Record<string, string>;
    const staff = new Set(employees.filter((row) => row.companyId === grant.agencyCompanyId).map((row) => row.userId));
    const entries = held.flatMap((row) => {
      const roleId = mappings[row.roleId];
      return roleId !== undefined && staff.has(row.userId) ? [{ roleId, userId: row.userId }] : [];
    });
    snapshot.agency.set(grant.id, entries);
    for (const entry of entries) targets.add(entry.roleId);
  }
  const missing = [...targets].filter((roleId) => !snapshot.roles.has(roleId));
  if (missing.length === 0) return;
  const roles = await db.workspaceRole.findMany({ where: { id: { in: missing } }, select: { id: true, capabilities: true } });
  for (const role of roles) snapshot.roles.set(role.id, projectScopeOf(role.capabilities));
}
