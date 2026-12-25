import type { PrismaClient } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS, type ProjectScope } from "@axon/shared-types";
import { decideOpenProjects } from "./project-access/decide.js";
import { factsOf, loadAccessSnapshot, projectScopeOf, type AccessSnapshot } from "./project-access/facts.js";

// Who can open which project, for everybody at once (spec 086, research R10 and R11): the comparison before and after
// the migration, and the check before a self-hosted upgrade. Both also read a database that does not have the columns
// of this version yet, so every query here and in facts.ts names its columns and none of them is new.

type Workspace = { id: string; name: string };

async function liveWorkspaces(db: PrismaClient): Promise<Workspace[]> {
  const rows = await db.workspace.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
  return rows.sort((a, b) => compare(a.id, b.id));
}

async function liveProjectIds(db: PrismaClient, workspaceId: string): Promise<string[]> {
  const rows = await db.project.findMany({ where: { workspaceId, deletedAt: null }, select: { id: true } });
  return rows.map((row) => row.id).sort(compare);
}

/** Not the order of the database, which depends on its language: two lists are compared line by line. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function openAmong(snapshot: AccessSnapshot, userId: string, live: string[]): string[] {
  const facts = factsOf(snapshot, userId);
  if (facts === null) return [];
  const decision = decideOpenProjects(facts);
  if (decision.all) return live;
  const open = new Set(decision.projectIds);
  return live.filter((id) => open.has(id)); // a grant can name a project that is gone
}

export type OpenProjectsRow = { workspaceId: string; userId: string; projectIds: string[] };

/** `asToday`: the rule until spec 086, by which every active member could open every project. */
export async function listOpenProjects(db: PrismaClient, options: { asToday: boolean }): Promise<OpenProjectsRow[]> {
  const rows: OpenProjectsRow[] = [];
  for (const workspace of await liveWorkspaces(db)) {
    const live = await liveProjectIds(db, workspace.id);
    const snapshot = await loadAccessSnapshot(db, workspace.id);
    for (const userId of [...snapshot.people.keys()].sort(compare)) {
      rows.push({
        workspaceId: workspace.id,
        userId,
        projectIds: options.asToday ? live : openAmong(snapshot, userId, live),
      });
    }
  }
  return rows;
}

// ─── Before the migration: who will lose projects ────────────────────────────

const STANDARD_NAMES: ReadonlySet<string> = new Set(Object.values(BUILT_IN_ROLE_DEFAULTS).map((role) => role.name));

/**
 * The value a role has after the migration 20261224100000_086_view_projects. Its SQL is the original; a test runs both
 * on the same database and compares them.
 */
function scopeAfterMigration(role: { name: string; isBuiltIn: boolean; capabilities: unknown }): ProjectScope | null {
  const { capabilities } = role;
  if (capabilities !== null && typeof capabilities === "object" && !Array.isArray(capabilities)) {
    const stored = (capabilities as Record<string, unknown>)["view_projects"];
    const without = stored === undefined || stored === null;
    if (role.isBuiltIn && role.name === BUILT_IN_ROLE_DEFAULTS.GUEST.name && (without || projectScopeOf(capabilities) === "workspace")) return "own";
    if (without) return "workspace";
    if (stored === "team" && role.isBuiltIn && (role.name === BUILT_IN_ROLE_DEFAULTS.MEMBER.name || !STANDARD_NAMES.has(role.name))) return "workspace";
  }
  return projectScopeOf(capabilities);
}

async function applyMigration(db: PrismaClient, snapshot: AccessSnapshot): Promise<Map<string, string>> {
  const roles = await db.workspaceRole.findMany({
    where: { OR: [{ id: { in: [...snapshot.roles.keys()] } }, { workspaceId: snapshot.workspaceId, isBuiltIn: true }] },
    select: { id: true, name: true, isBuiltIn: true, capabilities: true },
  });
  for (const role of roles) {
    const scope = scopeAfterMigration(role);
    if (snapshot.roles.has(role.id)) snapshot.roles.set(role.id, scope);
    if (!role.isBuiltIn || scope === null) continue;
    for (const type of ["ADMIN", "MEMBER", "GUEST"] as const) {
      if (role.name === BUILT_IN_ROLE_DEFAULTS[type].name) snapshot.scopeOfType[type] = scope;
    }
  }
  return new Map(roles.map((role) => [role.id, role.name]));
}

export type AccessLoss = {
  workspaceId: string;
  workspaceName: string;
  userId: string;
  name: string | null;
  email: string;
  roleName: string;
  keeps: number;
  projects: number;
};

/** People who can open every project now and will not after the migration. Only for a database without it. */
export async function findAccessLosses(db: PrismaClient): Promise<AccessLoss[]> {
  const losses: AccessLoss[] = [];
  for (const workspace of await liveWorkspaces(db)) {
    const live = await liveProjectIds(db, workspace.id);
    if (live.length === 0) continue;
    const snapshot = await loadAccessSnapshot(db, workspace.id);
    const roleNames = await applyMigration(db, snapshot);
    const affected = [...snapshot.people]
      .map(([userId, person]) => ({ userId, person, keeps: openAmong(snapshot, userId, live).length }))
      .filter((entry) => entry.keeps < live.length);
    if (affected.length === 0) continue;
    const users = await db.user.findMany({
      where: { id: { in: affected.map((entry) => entry.userId) } },
      select: { id: true, name: true, email: true },
      orderBy: { email: "asc" },
    });
    for (const user of users) {
      const { person, keeps } = affected.find((entry) => entry.userId === user.id)!;
      losses.push({
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        userId: user.id,
        name: user.name,
        email: user.email,
        roleName: (person.roleId === null ? undefined : roleNames.get(person.roleId)) ?? BUILT_IN_ROLE_DEFAULTS[person.type].name,
        keeps,
        projects: live.length,
      });
    }
  }
  return losses;
}
