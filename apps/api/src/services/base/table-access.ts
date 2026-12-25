import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * Who sees a data table (owner decision, 2026-12-24): every member of the workspace, but no guest. A guest is somebody
 * from outside and sees what was shared with them, and a table cannot be shared with one person.
 *
 * The table behind a space is another matter: it follows the space, whose own rule says who reads and who writes
 * (services/space/space-permissions.service.ts). This file is the only place that decides about the others; whatever
 * shows a table, a record, a field, a view or a name of one asks it. A closed table answers like a missing one.
 */

type Db = PrismaClient | Prisma.TransactionClient;

const activeMember = (userId: string) =>
  ({ userId, isActive: true, user: { deletedAt: null }, workspace: { deletedAt: null } }) satisfies Prisma.WorkspaceMemberWhereInput;

const OF_A_SPACE = { space: { is: { deletedAt: null } } } satisfies Prisma.BaseTableWhereInput;

/** Whether tables are open to this person at all in this workspace; for a guest it depends on the table. */
export async function seesAllTables(prisma: Db, userId: string, workspaceId: string): Promise<boolean> {
  return (await prisma.workspaceMember.count({ where: { ...activeMember(userId), workspaceId, role: { not: "GUEST" } } })) > 0;
}

/** The tables of a workspace that are open to this person. Use it with AND: never spread other conditions over it. */
export async function tableWhere(prisma: Db, userId: string, workspaceId: string): Promise<Prisma.BaseTableWhereInput> {
  if (await seesAllTables(prisma, userId, workspaceId)) return { workspaceId };
  return { workspaceId, workspace: { members: { some: activeMember(userId) } }, ...OF_A_SPACE };
}

/** Which of these tables are open to this person; the tables can be of several workspaces. */
export async function openTableIds(prisma: Db, userId: string, tableIds: Iterable<string>): Promise<Set<string>> {
  const ids = [...new Set(tableIds)];
  if (ids.length === 0) return new Set();
  const active = activeMember(userId);
  const rows = await prisma.baseTable.findMany({
    where: {
      id: { in: ids },
      workspace: { members: { some: active } },
      OR: [{ workspace: { members: { some: { ...active, role: { not: "GUEST" } } } } }, OF_A_SPACE],
    },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

/** Whether one table is open to this person. A deleted table counts: whether it can be used is for the caller to say. */
export async function tableOpens(prisma: Db, userId: string, tableId: string): Promise<boolean> {
  return (await openTableIds(prisma, userId, [tableId])).has(tableId);
}

/** `opens` of the route guard: for a table, field, rule or view in the address. */
export async function tableInUrlOpens(
  prisma: PrismaClient,
  params: Record<string, string | undefined>,
  userId: string,
): Promise<boolean> {
  const { fieldId, ruleId, viewId } = params;
  let tableId = params["tableId"];
  if (tableId === undefined && fieldId) {
    tableId = (await prisma.baseField.findUnique({ where: { id: fieldId }, select: { tableId: true } }))?.tableId;
  } else if (tableId === undefined && ruleId) {
    tableId = (await prisma.baseTableRule.findUnique({ where: { id: ruleId }, select: { tableId: true } }))?.tableId;
  } else if (tableId === undefined && viewId) {
    const view = await prisma.baseView.findUnique({ where: { id: viewId }, select: { sourceKind: true, sourceId: true } });
    if (view?.sourceKind === "custom") tableId = view.sourceId;
  }
  // No table in the address: a list, a new table, or a view of tasks or projects. Those ask for themselves.
  return tableId === undefined || tableOpens(prisma, userId, tableId);
}
