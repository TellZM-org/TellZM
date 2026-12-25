import { Prisma, type PrismaClient } from "@prisma/client";
import type { ProjectScope, TaskAccessVia } from "@axon/shared-types";
import { decideOpenProjects, mayHaveAssignedTasks, opensProject } from "./decide.js";
import { factsOf, loadAccessSnapshot, type AccessSnapshot } from "./facts.js";

// Who sees which project: what the rest of the program asks (spec 086, contracts/access-rule.md).
// Everything that shows, finds, counts, sends or changes content of a project asks here. Nothing is kept between
// requests: a change of a role or membership counts with the next one (FR-009). Ask once per request and hand it on.

type Db = PrismaClient | Prisma.TransactionClient;

export type ProjectAccess = {
  workspaceId: string;
  /** Projects in the bin count too. Only for the bin itself. */
  withDeleted?: true;
} & (
  | { all: true }
  | {
      all: false;
      /** Open projects. */
      projectIds: string[];
      /** Tasks of closed projects that are open because they, or a task above them, are assigned to the person. */
      taskIds: string[];
    }
);

/** What a thing is about. Without project and task it is not project content and open to everybody who may read it. */
export type About = { projectId?: string | null | undefined; taskId?: string | null | undefined };

/** "read" lets guests in, "change" does not. */
export type Purpose = "read" | "change";

export type AccessRefusal = { error: "NOT_FOUND" | "FORBIDDEN"; message: string; data?: undefined };

/**
 * The refusal of a thing that was found through its project or task: a comment of a closed task answers like a comment
 * that does not exist.
 */
export function asMissing(refusal: AccessRefusal, message: string): AccessRefusal {
  return refusal.error === "NOT_FOUND" ? { error: "NOT_FOUND", message } : refusal;
}

type MemberRole = "OWNER" | "ADMIN" | "MEMBER" | "GUEST";

function nothing(workspaceId: string): ProjectAccess {
  return { workspaceId, all: false, projectIds: [], taskIds: [] };
}

// ─── What a person sees in a workspace ───────────────────────────────────────

export async function getProjectAccess(
  db: Db,
  userId: string,
  workspaceId: string,
  options: { withDeleted?: true } = {},
): Promise<ProjectAccess> {
  const snapshot = await loadAccessSnapshot(db, workspaceId, {
    userIds: [userId],
    withDeletedProjects: options.withDeleted === true,
  });
  const access = await accessFrom(db, snapshot, userId);
  return options.withDeleted === true ? { ...access, withDeleted: true } : access;
}

async function accessFrom(db: Db, snapshot: AccessSnapshot, userId: string): Promise<ProjectAccess> {
  const { workspaceId } = snapshot;
  const facts = factsOf(snapshot, userId);
  if (facts === null) return nothing(workspaceId);
  const decision = decideOpenProjects(facts);
  if (decision.all) return { workspaceId, all: true };
  const taskIds = mayHaveAssignedTasks(facts)
    ? await assignedTaskIds(db, workspaceId, userId, decision.projectIds)
    : [];
  return { workspaceId, all: false, projectIds: decision.projectIds, taskIds };
}

/**
 * Assigned tasks outside the open projects, with everything below them. Level by level: as one recursive statement the
 * database expects far too many rows and reads every task of the installation (walks.md, load).
 */
async function assignedTaskIds(db: Db, workspaceId: string, userId: string, open: string[]): Promise<string[]> {
  let level = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT t."id" FROM "Task" t JOIN "Project" p ON p."id" = t."projectId"
    WHERE t."workspaceId" = ${workspaceId} AND t."assigneeId" = ${userId}
      AND t."deletedAt" IS NULL AND p."deletedAt" IS NULL AND NOT (t."projectId" = ANY(${open}::text[]))`);
  const found = new Set<string>();
  while (level.length > 0) {
    // Only new ones go on, so a task below itself ends too.
    const fresh = level.flatMap(({ id }) => (found.has(id) ? [] : [id]));
    if (fresh.length === 0) break;
    for (const id of fresh) found.add(id);
    level = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT "id" FROM "Task"
      WHERE "parentTaskId" = ANY(${fresh}::text[]) AND "workspaceId" = ${workspaceId} AND "deletedAt" IS NULL`);
  }
  return [...found].sort();
}

/** The setting that counts for a person, for texts and hints. Null for somebody who is no active member. */
export async function getProjectScope(db: Db, userId: string, workspaceId: string): Promise<ProjectScope | null> {
  const facts = factsOf(await loadAccessSnapshot(db, workspaceId, { userIds: [userId] }), userId);
  if (facts === null) return null;
  return decideOpenProjects(facts).all ? "workspace" : facts.scope;
}

// ─── Lists, counts and pages: part of the database query ─────────────────────

/**
 * Projects the person sees, together with the caller's own conditions. The rule is never spread into a larger filter:
 * a second `OR` or `projectId` would silently replace it.
 */
export function projectWhere(access: ProjectAccess, ...and: Prisma.ProjectWhereInput[]): Prisma.ProjectWhereInput {
  const rule: Prisma.ProjectWhereInput = {
    workspaceId: access.workspaceId,
    ...(access.withDeleted === true ? {} : { deletedAt: null }),
    ...(access.all ? {} : { id: { in: access.projectIds } }),
  };
  return { AND: [rule, ...and] };
}

/**
 * Tasks the person sees. `assigned: true` adds the assigned tasks of closed projects: My Work, calendar, search,
 * combined lists. `assigned: false` for screens and figures of projects, teams, processes and reports.
 */
export function taskWhere(
  access: ProjectAccess,
  options: { assigned: boolean },
  ...and: Prisma.TaskWhereInput[]
): Prisma.TaskWhereInput {
  const rule: Prisma.TaskWhereInput = {
    workspaceId: access.workspaceId,
    ...(access.withDeleted === true ? {} : { project: { deletedAt: null } }),
  };
  if (!access.all) {
    if (options.assigned && access.taskIds.length > 0) {
      rule.OR = [{ projectId: { in: access.projectIds } }, { id: { in: access.taskIds } }];
    } else {
      rule.projectId = { in: access.projectIds };
    }
  }
  return { AND: [rule, ...and] };
}

/** The ids of the open projects, for a caller that needs a list (figures that note their projects). Otherwise use `projectWhere`. */
export async function openProjectIds(db: Db, access: ProjectAccess): Promise<string[]> {
  if (!access.all) return access.projectIds;
  const rows = await db.project.findMany({ where: projectWhere(access), select: { id: true }, orderBy: { id: "asc" } });
  return rows.map((row) => row.id);
}

/** The same rule as a condition for raw SQL, on the column that holds the project's id. */
export function projectSql(access: ProjectAccess, column: Prisma.Sql): Prisma.Sql {
  return access.all ? Prisma.sql`TRUE` : Prisma.sql`${column} = ANY(${access.projectIds}::text[])`;
}

// ─── Lists of pages ──────────────────────────────────────────────────────────

/** Which pages a person may read in lists. The rule of `checkPageAccess`, which decides about one page. */
export type PageAccess =
  | { workspaceId: string; all: true }
  | { workspaceId: string; all: false; userId: string; member: boolean; projectIds: string[]; teamIds: string[] };

export async function getPageAccess(db: Db, userId: string, workspaceId: string): Promise<PageAccess> {
  // A page stays when its project is deleted; whoever could open the project keeps it.
  const snapshot = await loadAccessSnapshot(db, workspaceId, { userIds: [userId], withDeletedProjects: true });
  const facts = factsOf(snapshot, userId);
  if (facts === null) return { workspaceId, all: false, userId, member: false, projectIds: [], teamIds: [] };
  const decision = decideOpenProjects(facts);
  if (decision.all) return { workspaceId, all: true };
  const teamIds = [...snapshot.teams].filter(([, team]) => team.userIds.has(userId)).map(([id]) => id);
  return { workspaceId, all: false, userId, member: true, projectIds: decision.projectIds, teamIds };
}

/**
 * Pages of the workspace the person may read: without a project, of an open project, or shared with them, one of their
 * teams or the workspace. Deleted pages are the caller's own condition.
 */
export function pageWhere(access: PageAccess, ...and: Prisma.PageWhereInput[]): Prisma.PageWhereInput {
  const rule: Prisma.PageWhereInput = { workspaceId: access.workspaceId };
  if (!access.all) {
    if (!access.member) rule.id = { in: [] };
    rule.OR = [
      { projectId: null },
      { projectId: { in: access.projectIds } },
      {
        permissions: {
          some: {
            OR: [
              { subjectType: "user", subjectId: access.userId },
              { subjectType: "workspace", subjectId: access.workspaceId },
              { subjectType: "team", subjectId: { in: access.teamIds } },
            ],
          },
        },
      },
    ];
  }
  return { AND: [rule, ...and] };
}

/** The same as a condition for raw SQL. `page` is the alias of the "Page" table; the caller names the workspace. */
export function pageSql(access: PageAccess, page: Prisma.Sql): Prisma.Sql {
  if (access.all) return Prisma.sql`TRUE`;
  if (!access.member) return Prisma.sql`FALSE`;
  return Prisma.sql`(${page}."projectId" IS NULL OR ${page}."projectId" = ANY(${access.projectIds}::text[]) OR EXISTS (
    SELECT 1 FROM "PagePermission" share WHERE share."pageId" = ${page}."id" AND (
      (share."subjectType" = 'user' AND share."subjectId" = ${access.userId})
      OR (share."subjectType" = 'workspace' AND share."subjectId" = ${access.workspaceId})
      OR (share."subjectType" = 'team' AND share."subjectId" = ANY(${access.teamIds}::text[])))))`;
}

// ─── Something already read ──────────────────────────────────────────────────

/** Whether something of this workspace is open. The caller has made sure that it belongs to `access.workspaceId`. */
export function canOpen(access: ProjectAccess, about: About): boolean {
  if (access.all) return true;
  if (about.taskId != null && access.taskIds.includes(about.taskId)) return true;
  if (about.projectId != null) return access.projectIds.includes(about.projectId);
  return about.taskId == null;
}

/** Rows stay in the list; those about something closed come without names and values. */
export function hideClosed<T, H>(access: ProjectAccess, rows: readonly T[], about: (row: T) => About, hidden: (row: T) => H): (T | H)[] {
  if (access.all) return [...rows];
  return rows.map((row) => (canOpen(access, about(row)) ? row : hidden(row)));
}

// ─── One project ─────────────────────────────────────────────────────────────

export type OpenedProject = {
  project: { id: string; workspaceId: string };
  member: { userId: string; role: MemberRole };
};

/** One project by its id. Closed, deleted, of another workspace and missing are one answer (FR-007). */
export async function openProject(
  db: Db,
  projectId: string,
  userId: string,
  purpose: Purpose,
  options: { withDeleted?: true } = {},
): Promise<OpenedProject | AccessRefusal> {
  const missing: AccessRefusal = { error: "NOT_FOUND", message: "Project not found" };
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { id: true, workspaceId: true, deletedAt: true },
  });
  if (project === null || (project.deletedAt !== null && options.withDeleted !== true)) return missing;
  const snapshot = await loadAccessSnapshot(db, project.workspaceId, {
    userIds: [userId],
    withDeletedProjects: options.withDeleted === true,
  });
  const facts = factsOf(snapshot, userId);
  if (facts === null || !opensProject(facts, projectId)) return missing;
  const member = { userId, role: roleOf(snapshot, userId) };
  if (purpose === "change" && member.role === "GUEST") return GUEST_REFUSED;
  return { project: { id: project.id, workspaceId: project.workspaceId }, member };
}

const GUEST_REFUSED: AccessRefusal = { error: "FORBIDDEN", message: "Insufficient permissions" };

function roleOf(snapshot: AccessSnapshot, userId: string): MemberRole {
  return snapshot.people.get(userId)?.type ?? "GUEST";
}

// ─── One task ────────────────────────────────────────────────────────────────

const TASK_SELECT = {
  id: true,
  projectId: true,
  workspaceId: true,
  sectionId: true,
  parentTaskId: true,
  assigneeId: true,
  deletedAt: true,
  project: { select: { deletedAt: true } },
} as const;

export type OpenedTask = {
  task: {
    id: string;
    projectId: string;
    workspaceId: string;
    sectionId: string | null;
    parentTaskId: string | null;
    assigneeId: string | null;
  };
  member: { userId: string; role: MemberRole };
  /** "assignment": the project is closed; the person sees this task and those below it only. */
  via: TaskAccessVia;
};

export async function openTask(
  db: Db,
  taskId: string,
  userId: string,
  purpose: Purpose,
  options: { withDeleted?: true } = {},
): Promise<OpenedTask | AccessRefusal> {
  const missing: AccessRefusal = { error: "NOT_FOUND", message: "Task not found" };
  const row = await db.task.findUnique({ where: { id: taskId }, select: TASK_SELECT });
  if (row === null) return missing;
  if (options.withDeleted !== true && (row.deletedAt !== null || row.project.deletedAt !== null)) return missing;
  const snapshot = await loadAccessSnapshot(db, row.workspaceId, {
    userIds: [userId],
    withDeletedProjects: options.withDeleted === true,
  });
  const facts = factsOf(snapshot, userId);
  if (facts === null) return missing;
  let via: TaskAccessVia;
  if (opensProject(facts, row.projectId)) via = "project";
  else if (mayHaveAssignedTasks(facts) && (await assigneesUpwards(db, row.id)).has(userId)) via = "assignment";
  else return missing;
  const member = { userId, role: roleOf(snapshot, userId) };
  if (purpose === "change" && member.role === "GUEST") return GUEST_REFUSED;
  const { deletedAt: _deletedAt, project: _project, ...task } = row;
  return { task, member, via };
}

/** The assignees of a task and of every task above it. */
async function assigneesUpwards(db: Db, taskId: string): Promise<Set<string>> {
  const rows = await db.$queryRaw<{ assigneeId: string }[]>(Prisma.sql`
    WITH RECURSIVE up AS (
      SELECT t."id", t."parentTaskId", t."assigneeId" FROM "Task" t WHERE t."id" = ${taskId}
      UNION
      SELECT p."id", p."parentTaskId", p."assigneeId" FROM "Task" p JOIN up ON up."parentTaskId" = p."id"
      WHERE p."deletedAt" IS NULL
    )
    SELECT DISTINCT "assigneeId" FROM up WHERE "assigneeId" IS NOT NULL`);
  return new Set(rows.map((row) => row.assigneeId));
}

// ─── Several people, one thing: notifications, mentions, watchers ────────────

/** Which of these people can open it. Without project and task: every active member. */
export async function whoCanOpen(db: Db, workspaceId: string, userIds: readonly string[], about: About): Promise<Set<string>> {
  const result = new Set<string>();
  if (userIds.length === 0) return result;
  let { projectId = null } = about;
  const { taskId = null } = about;
  if (taskId !== null) {
    const task = await db.task.findUnique({ where: { id: taskId }, select: { projectId: true, workspaceId: true } });
    // Deleted for good: only the project is left to ask.
    if (task !== null) {
      if (task.workspaceId !== workspaceId) return result;
      projectId = task.projectId;
    } else if (projectId === null) return result;
  }
  if (projectId !== null) {
    const project = await db.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
    if (project !== null && project.workspaceId !== workspaceId) return result;
  }
  const snapshot = await loadAccessSnapshot(db, workspaceId, { userIds, withDeletedProjects: true });
  const undecided: string[] = [];
  for (const userId of new Set(userIds)) {
    const facts = factsOf(snapshot, userId);
    if (facts === null) continue;
    if (projectId === null || opensProject(facts, projectId)) result.add(userId);
    else if (taskId !== null && mayHaveAssignedTasks(facts)) undecided.push(userId);
  }
  if (undecided.length > 0 && taskId !== null) {
    const assignees = await assigneesUpwards(db, taskId);
    for (const userId of undecided) if (assignees.has(userId)) result.add(userId);
  }
  return result;
}
