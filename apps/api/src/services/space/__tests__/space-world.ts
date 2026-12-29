import { prisma } from "../../../__tests__/setup.js";
import type { AccessWorld } from "../../project-access/__tests__/world.js";

// A space with its table, for the tests of the role in the space.

export type SpaceWorld = Awaited<ReturnType<typeof spaceIn>>;

export async function spaceIn(w: Pick<AccessWorld, "workspaceId" | "owner">, name = "Ideas") {
  const n = Math.random().toString(36).slice(2, 10);
  const table = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: `Table ${n}`, createdById: w.owner } });
  const title = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: {}, position: 0, isPrimary: true },
  });
  const space = await prisma.space.create({
    data: { workspaceId: w.workspaceId, tableId: table.id, name, slug: `space-${n}`, createdById: w.owner },
  });
  const give = (userId: string, role: "viewer" | "contributor" | "manager") =>
    prisma.spaceRole.create({ data: { spaceId: space.id, subjectType: "user", subjectId: userId, role } });
  const take = (userId: string) => prisma.spaceRole.deleteMany({ where: { spaceId: space.id, subjectId: userId } });
  const entry = async (createdById: string, text = "Entry") =>
    (await prisma.baseRecord.create({ data: { tableId: table.id, createdById, values: { [title.id]: text } } })).id;
  const entries = async () =>
    (await prisma.baseRecord.findMany({ where: { tableId: table.id, deletedAt: null }, orderBy: { createdAt: "asc" } })).map((row) => ({
      id: row.id,
      createdById: row.createdById,
      title: (row.values as Record<string, unknown>)[title.id],
    }));
  return { spaceId: space.id, tableId: table.id, titleId: title.id, give, take, entry, entries };
}
