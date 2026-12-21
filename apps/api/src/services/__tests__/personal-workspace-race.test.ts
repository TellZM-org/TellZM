import { expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { ensureGtdTable } from "../gtd.service.js";
import { ensurePersonalWorkspace } from "../personal-workspace.service.js";

// The first page of a new person sends several requests at once (spec 081 T085: one of them answered 500).
it("many first requests at once make one personal workspace and one task table", async () => {
  const user = await prisma.user.create({ data: { clerkId: "local_race", email: "race@example.test", name: "Race" } });
  const company = await prisma.company.create({
    data: { name: "Race", slug: "race", members: { create: { userId: user.id, role: "MEMBER", isActive: true } } },
  });
  const eight = <T>(call: () => Promise<T>) => Promise.all(Array.from({ length: 8 }, call));

  const workspaces = await eight(() => ensurePersonalWorkspace(prisma, user.id));
  expect(new Set(workspaces.map((w) => w?.id)).size).toBe(1);
  expect(await prisma.workspace.count({ where: { companyId: company.id } })).toBe(1);

  const tables = await eight(() => ensureGtdTable(prisma, user.id, workspaces[0]!.id));
  expect(new Set(tables.map((t) => t.id)).size).toBe(1);
  expect(await prisma.baseTable.count({ where: { workspaceId: workspaces[0]!.id } })).toBe(1);
});
