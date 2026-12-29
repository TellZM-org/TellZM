import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { AccessLoss, AccessLossPerson } from "@axon/shared-types";
import { projectAccessChanged } from "./changes.js";
import { decideOpenProjects, mayHaveAssignedTasks } from "./decide.js";
import { factsOf, loadAccessSnapshot, type AccessSnapshot } from "./facts.js";

// Nobody loses a project without somebody having seen it (spec 086 FR-012, contracts/api.md "Requests that can close
// projects"). The change is made in a transaction, and who sees what is read before and after it. If projects close and
// that has not been confirmed, everything is rolled back and the caller answers with the overview. So the overview is
// the real effect, whatever kind of change it is.

export type AccessLossRefusal = { error: "ACCESS_LOSS"; message: string; details: AccessLoss };
export function isAccessLoss(result: object): result is AccessLossRefusal {
  return "error" in result && result.error === "ACCESS_LOSS";
}

/** What a saved change closed, for the audit log. */
export type ClosedByChange = { people: number; projects: number };

class NotConfirmed extends Error {
  constructor(readonly overview: AccessLoss) {
    super("ACCESS_LOSS");
  }
}

/**
 * Makes a change that can close projects to people: the setting of a role, a role of a person or team, a team, members of
 * a project, a grant. `change` only writes to the database; mails, seats and the audit log follow afterwards. Open
 * screens are told here.
 */
export async function changeAccess<T>(
  prisma: PrismaClient,
  request: {
    workspaceId: string;
    actorId: string;
    confirmed?: string | undefined;
    /** Other workspaces that the change reaches: those of clients, for a role that an agency's people hold. */
    alsoIn?: readonly string[];
    /** Somebody leaves on their own: they can do nothing about what closes to others, and are not shown it. */
    unasked?: boolean;
  },
  change: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<{ value: T; closed: ClosedByChange } | AccessLossRefusal> {
  const { workspaceId, actorId, confirmed, alsoIn = [], unasked = false } = request;
  const workspaceIds = [...new Set([workspaceId, ...alsoIn])];
  const readAll = async (tx: Prisma.TransactionClient) => {
    const snapshots: AccessSnapshot[] = [];
    for (const id of workspaceIds) snapshots.push(await loadAccessSnapshot(tx, id, { complete: true }));
    return snapshots;
  };
  const attempt = () =>
    prisma.$transaction(
      async (tx) => {
        // Two changes at once could each close nothing alone, and together close projects without a question. So the
        // second waits here for the first; the write then makes the database refuse it (40001), and it starts again.
        await tx.$executeRaw`UPDATE "Workspace" SET "name" = "name" WHERE "id" = ANY(${workspaceIds}::text[])`;
        const before = await readAll(tx);
        const value = await change(tx);
        const after = await readAll(tx);
        const effects: Effect[] = [];
        for (const [index, snapshot] of before.entries()) effects.push(await compare(tx, snapshot, after[index]!, actorId));
        const { overview, closed } = together(effects);
        if (overview !== null && !unasked && overview.fingerprint !== confirmed) throw new NotConfirmed(overview);
        return { value, closed };
      },
      // Both readings show the same moment, so that a change of somebody else is not taken for an effect of this one.
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 20_000 },
    );
  try {
    const done = await againOnConflict(attempt);
    for (const id of workspaceIds) await projectAccessChanged({ workspaceId: id, rights: true });
    return done;
  } catch (err) {
    if (!(err instanceof NotConfirmed)) throw err;
    const people = err.overview.people.length;
    return {
      error: "ACCESS_LOSS",
      message: `${people} ${people === 1 ? "person" : "people"} would lose access`,
      details: err.overview,
    };
  }
}

const ATTEMPTS = 8;

/** Somebody else changed the same rows: a refused serialization, or two that waited for each other. */
function isConflict(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  return err.code === "P2034" || (err.code === "P2010" && ["40001", "40P01"].includes(String(err.meta?.["code"])));
}

async function againOnConflict<T>(attempt: () => Promise<T>): Promise<T> {
  for (let left = ATTEMPTS - 1; ; left -= 1) {
    try {
      return await attempt();
    } catch (err) {
      if (!isConflict(err)) throw err;
      if (left > 0) continue;
      // The error handler answers with it.
      throw Object.assign(new Error("Other changes to roles, teams or members are being saved. Try again in a moment."), { statusCode: 409 });
    }
  }
}

type Effect = { overview: AccessLoss | null; closed: ClosedByChange };

/** One overview for all workspaces of a change. A person of an agency can lose projects at several clients. */
function together(effects: Effect[]): Effect {
  const overviews = effects.flatMap(({ overview }) => overview ?? []);
  const [first, ...others] = overviews;
  const projects = effects.reduce((sum, { closed }) => sum + closed.projects, 0);
  if (first === undefined) return { overview: null, closed: { people: 0, projects } };
  if (others.length === 0) return { overview: first, closed: { people: first.people.length, projects } };
  const people = new Map<string, AccessLossPerson>();
  for (const person of overviews.flatMap((overview) => overview.people)) {
    const seen = people.get(person.userId);
    people.set(person.userId, seen === undefined ? person : {
      ...seen,
      keeps: seen.keeps + person.keeps,
      closes: [...seen.closes, ...person.closes],
      closesHidden: seen.closesHidden + person.closesHidden,
      assignedTasksKept: seen.assignedTasksKept + person.assignedTasksKept,
      assignedTasksClosed: seen.assignedTasksClosed + person.assignedTasksClosed,
    });
  }
  return {
    overview: {
      fingerprint: createHash("sha256").update(overviews.map((overview) => overview.fingerprint).join()).digest("hex").slice(0, 32),
      people: [...people.values()],
      projects: overviews.flatMap((overview) => overview.projects),
      hiddenProjects: overviews.reduce((sum, overview) => sum + overview.hiddenProjects, 0),
    },
    closed: { people: people.size, projects },
  };
}

type Sees = { projectIds: ReadonlySet<string>; assigned: boolean };

function whatSees(snapshot: AccessSnapshot, userId: string, all: ReadonlySet<string>): Sees | null {
  const facts = factsOf(snapshot, userId);
  if (facts === null) return null;
  const decision = decideOpenProjects(facts);
  return {
    projectIds: decision.all ? all : new Set(decision.projectIds),
    assigned: mayHaveAssignedTasks(facts),
  };
}

async function compare(
  tx: Prisma.TransactionClient,
  before: AccessSnapshot,
  after: AccessSnapshot,
  actorId: string,
): Promise<Effect> {
  const { workspaceId } = before;
  const rows = await tx.project.findMany({ where: { workspaceId, deletedAt: null }, select: { id: true, name: true } });
  const all = new Set(rows.map((project) => project.id));

  type Change = { userId: string; keeps: number; closes: string[]; was: Sees; is: Sees };
  const found: Change[] = [];
  for (const userId of before.people.keys()) {
    const [was, is] = [whatSees(before, userId, all), whatSees(after, userId, all)];
    // Somebody who leaves the workspace is not part of this overview.
    if (was === null || is === null) continue;
    const closes = [...was.projectIds].filter((id) => !is.projectIds.has(id)).sort();
    if (closes.length > 0 || (was.assigned && !is.assigned)) found.push({ userId, keeps: is.projectIds.size, closes, was, is });
  }
  if (found.length === 0) return { overview: null, closed: { people: 0, projects: 0 } };

  const userIds = found.map((entry) => entry.userId);
  const [users, tasks] = await Promise.all([
    tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, clerkId: true } }),
    tx.task.groupBy({
      by: ["assigneeId", "projectId"],
      where: { workspaceId, assigneeId: { in: userIds }, deletedAt: null, project: { deletedAt: null } },
      _count: { _all: true },
    }),
  ]);
  // Somebody invited who has no account yet has seen nothing and loses nothing.
  const names = new Map(users.filter((user) => !user.clerkId.startsWith("placeholder_")).map((user) => [user.id, user.name]));
  const changes = found.filter((entry) => names.has(entry.userId));
  const visible = whatSees(before, actorId, all)?.projectIds ?? new Set<string>();

  const people: AccessLossPerson[] = [];
  for (const { userId, keeps, closes, was, is } of changes) {
    let [assignedTasksKept, assignedTasksClosed] = [0, 0];
    for (const row of tasks) {
      if (row.assigneeId !== userId || is.projectIds.has(row.projectId)) continue;
      if (is.assigned) assignedTasksKept += was.projectIds.has(row.projectId) ? row._count._all : 0;
      else if (was.assigned || was.projectIds.has(row.projectId)) assignedTasksClosed += row._count._all;
    }
    if (closes.length === 0 && assignedTasksClosed === 0) continue;
    const shown = closes.filter((id) => visible.has(id));
    people.push({
      userId,
      name: names.get(userId) ?? null,
      keeps,
      closes: shown,
      closesHidden: closes.length - shown.length,
      assignedTasksKept,
      assignedTasksClosed,
    });
  }
  const closing = new Set(changes.flatMap((entry) => entry.closes));
  const closed = { people: people.length, projects: closing.size };
  if (people.length === 0) return { overview: null, closed };

  people.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.userId.localeCompare(b.userId));
  const projects = rows
    .filter((project) => closing.has(project.id) && visible.has(project.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const effect = changes.map(({ userId, closes }) => [userId, closes, people.find((entry) => entry.userId === userId)?.assignedTasksClosed ?? 0]);
  return {
    overview: {
      fingerprint: createHash("sha256").update(JSON.stringify(effect.sort())).digest("hex").slice(0, 32),
      people,
      projects,
      hiddenProjects: closing.size - projects.length,
    },
    closed,
  };
}
