import { describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { ensureGtdTable } from "../gtd.service.js";

describe("GTD duplicate table consolidation (081 T086)", () => {
  it("keeps the earliest GTD table and moves records from a later duplicate once", async () => {
    const user = await prisma.user.create({
      data: { clerkId: `gtd_${Math.random()}`, email: "gtd-merge@example.test", name: "Gtd" },
    });
    const company = await prisma.company.create({
      data: { name: "Gtd Co", slug: `gtd-${Math.random().toString(36).slice(2, 7)}`, members: { create: { userId: user.id, role: "OWNER", isActive: true } } },
    });
    const workspace = await prisma.workspace.create({
      data: { companyId: company.id, name: "Gtd ws", slug: `gtd-ws-${Math.random().toString(36).slice(2, 7)}` },
    });

    const first = await prisma.baseTable.create({
      data: {
        workspaceId: workspace.id,
        name: "Get Things Done",
        isSystemGtd: true,
        createdById: user.id,
        createdAt: new Date("2020-01-01"),
      },
    });
    const firstTitle = await prisma.baseField.create({
      data: {
        tableId: first.id,
        name: "Title",
        type: "text",
        config: {},
        position: 0,
        isPrimary: true,
        isSystem: true,
      },
    });
    await prisma.baseTable.update({ where: { id: first.id }, data: { primaryFieldId: firstTitle.id } });

    const second = await prisma.baseTable.create({
      data: {
        workspaceId: workspace.id,
        name: "Get Things Done",
        isSystemGtd: true,
        createdById: user.id,
        createdAt: new Date("2021-01-01"),
      },
    });
    const secondTitle = await prisma.baseField.create({
      data: {
        tableId: second.id,
        name: "Title",
        type: "text",
        config: {},
        position: 0,
        isPrimary: true,
        isSystem: true,
      },
    });
    const extra = await prisma.baseField.create({
      data: { tableId: second.id, name: "Mood", type: "text", config: {}, position: 1 },
    });
    const project = await prisma.baseField.create({
      data: { tableId: second.id, name: "Project", type: "relation", config: {}, position: 2, isSystem: true },
    });
    const firstProject = await prisma.baseField.create({
      data: { tableId: first.id, name: "Project", type: "relation", config: {}, position: 2, isSystem: true },
    });
    const item = await prisma.baseRecord.create({
      data: { tableId: second.id, createdById: user.id, values: { [secondTitle.id]: "from the second", [extra.id]: "good" }, createdAt: new Date("2021-02-02") },
    });
    const binned = await prisma.baseRecord.create({
      data: { tableId: second.id, createdById: user.id, values: { [secondTitle.id]: "in the trash" }, deletedAt: new Date() },
    });
    await prisma.crossEntityLink.create({ data: { recordId: item.id, fieldId: project.id, entityType: "project", entityId: "p1" } });

    const results = await Promise.all([1, 2, 3].map(() => ensureGtdTable(prisma, user.id, workspace.id)));
    expect(results.map((t) => t.id)).toEqual([first.id, first.id, first.id]);
    expect(await prisma.baseTable.count({ where: { workspaceId: workspace.id, isSystemGtd: true, deletedAt: null } })).toBe(1);

    const records = await prisma.baseRecord.findMany({ where: { tableId: first.id }, orderBy: { createdAt: "asc" }, include: { crossEntityLinks: true } });
    expect(records.map((r) => r.id)).toEqual([item.id, binned.id]);
    expect(records[0]).toMatchObject({
      values: { [firstTitle.id]: "from the second", [extra.id]: "good" },
      createdAt: new Date("2021-02-02"),
      deletedAt: null,
      crossEntityLinks: [{ fieldId: firstProject.id, entityId: "p1" }],
    });
    expect(records[1]!.deletedAt).not.toBeNull();
    expect(await prisma.baseField.findUnique({ where: { id: extra.id } })).toMatchObject({ tableId: first.id });
  });
});
