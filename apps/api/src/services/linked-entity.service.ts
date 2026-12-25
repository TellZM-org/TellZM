import type { Prisma, PrismaClient } from "@prisma/client";
import { getPageAccess, getProjectAccess, pageWhere, projectWhere, taskWhere } from "./project-access/index.js";

// What a record, a space entry or a form points at by kind and id (relations, links, sources). A thing of a project is
// named only to people who can open it (spec 086).

type Db = PrismaClient | Prisma.TransactionClient;

export type EntityRef = { type: string; id: string };

export const PROJECT_KINDS: ReadonlySet<string> = new Set(["project", "task", "section", "page"]);

/** Whether this kind of thing belongs to a project. The other kinds (space, record, link) follow no project. */
export function followsProject(type: string): boolean {
  return PROJECT_KINDS.has(type);
}

/**
 * The names of those the person can open. The answer is null for a closed, deleted or unknown one and for one of another
 * workspace: nobody can tell them apart.
 */
export async function namesOfOpen(
  db: Db,
  viewerId: string,
  workspaceId: string,
  refs: readonly EntityRef[],
): Promise<(ref: EntityRef) => string | null> {
  const ids = (type: string): string[] => [...new Set(refs.filter((ref) => ref.type === type).map((ref) => ref.id))];
  const [projects, tasks, sections, pages] = [ids("project"), ids("task"), ids("section"), ids("page")];
  const names = new Map<string, string>();

  if (projects.length + tasks.length + sections.length > 0) {
    const access = await getProjectAccess(db, viewerId, workspaceId);
    if (projects.length > 0) {
      const rows = await db.project.findMany({ where: projectWhere(access, { id: { in: projects } }), select: { id: true, name: true } });
      for (const row of rows) names.set(`project:${row.id}`, row.name);
    }
    if (tasks.length > 0) {
      const rows = await db.task.findMany({
        where: taskWhere(access, { assigned: true }, { id: { in: tasks }, deletedAt: null }),
        select: { id: true, title: true },
      });
      for (const row of rows) names.set(`task:${row.id}`, row.title);
    }
    if (sections.length > 0) {
      const rows = await db.section.findMany({
        where: { id: { in: sections }, deletedAt: null, project: projectWhere(access) },
        select: { id: true, name: true },
      });
      for (const row of rows) names.set(`section:${row.id}`, row.name);
    }
  }
  if (pages.length > 0) {
    const access = await getPageAccess(db, viewerId, workspaceId);
    const rows = await db.page.findMany({
      where: pageWhere(access, { id: { in: pages }, deletedAt: null }),
      select: { id: true, title: true },
    });
    for (const row of rows) names.set(`page:${row.id}`, row.title);
  }
  return (ref) => names.get(`${ref.type}:${ref.id}`) ?? null;
}
