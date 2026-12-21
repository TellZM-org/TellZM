import { beforeEach, describe, expect, it } from "vitest";
import type { FilterLeaf, FilterTree } from "@axon/shared-types";
import { filterRecords, sortRecords } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { listRecords } from "../base-record.service.js";
import { resolveByToken } from "../base-view-share.service.js";
import { fieldFromDb } from "../field-types.js";
import { getExposedRecord, type ResolvedEndpoint } from "../../data-table-api/data-table-api-read.service.js";

const key = () => Math.random().toString(36).slice(2, 10);
const options = [
  { id: "o1", label: "Late", color: "" },
  { id: "o2", label: "Done", color: "" },
];

async function seed() {
  const user = await prisma.user.create({ data: { clerkId: `rows_${key()}`, email: `${key()}@example.test`, name: "Ada" } });
  const company = await prisma.company.create({ data: { name: "Rows", slug: `rows-${key()}` } });
  const workspace = await prisma.workspace.create({ data: { companyId: company.id, name: "Rows", slug: `rows-${key()}` } });
  const table = await prisma.baseTable.create({ data: { workspaceId: workspace.id, name: "Stock", createdById: user.id } });
  const field = (name: string, type: string, config: object = {}) =>
    prisma.baseField.create({ data: { tableId: table.id, name, type, config: { type, ...config }, position: 0 } });
  const f = {
    name: await field("Name", "text"),
    price: await field("Price", "number"),
    secret: await field("Purchase price", "number"),
    state: await field("State", "select", { options }),
    tags: await field("Tags", "multi_select", { options }),
    who: await field("Who", "user"),
    margin: await field("Margin", "formula", { expression: "{Price} - {Purchase price}" }),
  };
  const add = (name: string, price: number | null, tags: string[] | null, state: string | null) =>
    prisma.baseRecord.create({
      data: {
        tableId: table.id,
        createdById: user.id,
        values: { [f.name.id]: name, [f.price.id]: price, [f.secret.id]: 1, [f.tags.id]: tags, [f.state.id]: state, [f.who.id]: { userId: user.id } },
      },
    });
  const rows = {
    pen: await add("Pen", 2, ["o1"], "o2"),
    book: await add("Book", 9, ["o1", "o2"], "o1"),
    lamp: await add("Lamp", 5, null, null),
  };
  return { user, workspace, table, f, rows };
}

describe("the rows of a view", () => {
  let w: Awaited<ReturnType<typeof seed>>;
  const source = () => ({ kind: "custom" as const, id: w.table.id });
  const filter = (...children: FilterLeaf[]): FilterTree => ({ op: "and", children });

  beforeEach(async () => {
    w = await seed();
  });

  it("are the same in the database and in the browser, for every condition", async () => {
    const { f, user } = w;
    const cases: [FilterLeaf[], string[]][] = [
      [[{ fieldId: f.tags.id, op: "is_any_of", value: ["o2"] }], ["Book"]],
      [[{ fieldId: f.tags.id, op: "contains_all", value: ["o1", "o2"] }], ["Book"]],
      [[{ fieldId: f.tags.id, op: "is_none_of", value: ["o2"] }], ["Lamp", "Pen"]],
      // The second condition counts next to one about a list.
      [[{ fieldId: f.tags.id, op: "is_any_of", value: ["o1"] }, { fieldId: f.price.id, op: "gt", value: 3 }], ["Book"]],
      [[{ fieldId: f.state.id, op: "is_none_of", value: ["o1"] }], ["Lamp", "Pen"]],
      [[{ fieldId: f.who.id, op: "is_any_of", value: [user.id] }, { fieldId: f.price.id, op: "lte", value: 5 }], ["Lamp", "Pen"]],
      [[{ fieldId: f.who.id, op: "is_none_of", value: [user.id] }], []],
    ];
    const fields = (await prisma.baseField.findMany({ where: { tableId: w.table.id } })).map(fieldFromDb);
    const all = await prisma.baseRecord.findMany({ where: { tableId: w.table.id } });
    const names = (list: { values: unknown }[]) => list.map((r) => (r.values as Record<string, string>)[f.name.id]).sort();
    for (const [children, want] of cases) {
      const answer = await listRecords(prisma, source(), { filter: filter(...children) });
      if ("error" in answer) throw new Error(answer.message);
      expect(names(answer.data.items), JSON.stringify(children)).toEqual(want);
      expect(names(filterRecords(all.map((r) => ({ values: r.values as Record<string, unknown> })), filter(...children))), JSON.stringify(children)).toEqual(want);
    }
    const byPrice = sortRecords(all.map((r) => ({ values: r.values as Record<string, unknown> })), [{ fieldId: f.state.id, direction: "desc" }], fields);
    expect(byPrice.map((r) => r.values[f.name.id])).toEqual(["Pen", "Book", "Lamp"]);
  });

  it("come page by page without one missing or twice, whatever the order", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const answer = await listRecords(prisma, source(), { limit: 1, cursor, sort: [{ fieldId: "__createdAt", direction: "asc" }] });
      if ("error" in answer) throw new Error(answer.message);
      seen.push(...answer.data.items.map((r) => r.id));
      cursor = answer.data.nextCursor ?? undefined;
    } while (cursor && seen.length < 10);
    expect(seen).toEqual([w.rows.pen.id, w.rows.book.id, w.rows.lamp.id]);
  });

  it("limit a data API's single record by every condition, and give formulas", async () => {
    const { f, rows, table, workspace } = w;
    const endpoint = {
      tableId: table.id,
      workspaceId: workspace.id,
      exposedFieldIds: [f.name.id, f.margin.id],
      rowFilter: filter({ fieldId: f.tags.id, op: "contains_any", value: ["o1"] }, { fieldId: f.price.id, op: "gt", value: 3 }),
    } as unknown as ResolvedEndpoint;
    expect(await getExposedRecord(prisma, endpoint, rows.pen.id)).toBeNull();
    expect(await getExposedRecord(prisma, endpoint, rows.book.id)).toEqual({ id: rows.book.id, Name: "Book", Margin: 8 });
  });

  it("are all that a visitor with a shared link receives", async () => {
    const { f, user, table, workspace } = w;
    const view = await prisma.baseView.create({
      data: {
        workspaceId: workspace.id,
        sourceKind: "custom",
        sourceId: table.id,
        name: "Dear things",
        type: "table",
        createdById: user.id,
        config: {
          filter: filter({ fieldId: f.price.id, op: "gt", value: 3 }),
          sort: [{ fieldId: f.price.id, direction: "asc" }],
          groupBy: null,
          visibleFieldIds: [f.name.id, f.state.id, f.tags.id, f.who.id, f.margin.id],
          typeConfig: { type: "table" },
        },
      },
    });
    const token = key() + key();
    await prisma.baseViewShare.create({ data: { viewId: view.id, token, isEnabled: true, createdById: user.id } });

    const shown = await resolveByToken(prisma, token);
    expect(shown!.records.map((r) => Object.values(r.values))).toEqual([
      ["Lamp", null, null, ["Ada"], 4],
      ["Book", "Late", ["Late", "Done"], ["Ada"], 8],
    ]);
    const sent = JSON.stringify(shown);
    expect(sent).not.toContain(f.secret.id);
    expect(sent).not.toContain("Purchase price");
    expect(sent).not.toContain("Pen");
  });
});
