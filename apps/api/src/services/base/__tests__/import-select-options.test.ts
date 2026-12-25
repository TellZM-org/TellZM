import { beforeEach, describe, expect, it } from "vitest";
import type { SelectOption } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { bulkOperate } from "../base-record.service.js";
import { listViews } from "../base-view.service.js";

const key = () => Math.random().toString(36).slice(2, 10);

describe("a table of a person", () => {
  let userId: string;
  let workspaceId: string;
  let tableId: string;

  beforeEach(async () => {
    const user = await prisma.user.create({ data: { clerkId: `imp_${key()}`, email: `${key()}@example.test`, name: "Ada" } });
    const company = await prisma.company.create({ data: { name: "Imp", slug: `imp-${key()}` } });
    const workspace = await prisma.workspace.create({ data: { companyId: company.id, name: "Imp", slug: `imp-${key()}` } });
    await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" } });
    const table = await prisma.baseTable.create({ data: { workspaceId: workspace.id, name: "Stock", createdById: user.id } });
    [userId, workspaceId, tableId] = [user.id, workspace.id, table.id];
  });

  it("gets the options an import misses, once each, and the rows point to them", async () => {
    const field = (name: string, type: string, config: object) =>
      prisma.baseField.create({ data: { tableId, name, type, config: { type, ...config }, position: 0 } });
    const state = await field("State", "select", { options: [{ id: "o1", label: "Late", color: "#f00" }] });
    const tags = await field("Tags", "multi_select", { options: [] });
    const rows = [
      { [state.id]: "late", [tags.id]: ["New", "Cheap"] },
      { [state.id]: "Done", [tags.id]: ["cheap", " "] },
      { [state.id]: "", [tags.id]: null },
      { [state.id]: "done", [tags.id]: ["New"] },
    ];
    const result = await bulkOperate(prisma, tableId, userId, rows.map((values) => ({ op: "create" as const, values })), {
      source: "csv_import",
      autoCreateSelectOptions: true,
    });
    expect("data" in result && result.data.results.map((r) => r.status)).toEqual(["ok", "ok", "ok", "ok"]);

    const optionsOf = async (id: string) =>
      ((await prisma.baseField.findUniqueOrThrow({ where: { id } })).config as { options: SelectOption[] }).options;
    const [states, labels] = [await optionsOf(state.id), await optionsOf(tags.id)];
    expect(states.map((o) => o.label)).toEqual(["Late", "Done"]);
    expect(labels.map((o) => o.label)).toEqual(["New", "Cheap"]);
    const saved = await prisma.baseRecord.findMany({ where: { tableId }, orderBy: { createdAt: "asc" } });
    const [late, done] = states.map((o) => o.id);
    const [isNew, cheap] = labels.map((o) => o.id);
    expect(saved.map((r) => (r.values as Record<string, unknown>)[state.id] ?? null)).toEqual([late, done, null, done]);
    expect(saved.map((r) => (r.values as Record<string, unknown>)[tags.id])).toEqual([[isNew, cheap], [cheap], [], [isNew]]);
  });

  it("always has a view to open, and only one is made", async () => {
    const list = async () => {
      const result = await listViews(prisma, workspaceId, userId, { sourceKind: "custom", sourceId: tableId });
      return "data" in result ? result.data : [];
    };
    const [first] = await list();
    expect(first).toMatchObject({ name: "All records", type: "table", privacy: "workspace" });
    expect((await list()).map((view) => view.id)).toEqual([first!.id]);
    const stranger = await listViews(prisma, "another-workspace", userId, { sourceKind: "custom", sourceId: tableId });
    expect(stranger).toEqual({ data: [] });
  });
});
