// The column on the other side of a relation is made by the server only (spec 088): a request that names one could delete or
// fill any column of any table.
import { beforeEach, describe, expect, it } from "vitest";
import type { FieldTypeConfig } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { spaceIn, type SpaceWorld } from "../../space/__tests__/space-world.js";
import { createField, deleteField, updateField } from "../base-field.service.js";
import { createRecord, patchRecord } from "../base-record.service.js";

let w: AccessWorld;
let s: SpaceWorld;
let rita: string;
let mine: string;
let price: string;

beforeEach(async () => {
  w = await accessWorld();
  s = await spaceIn(w);
  rita = await w.person("Rita", { view: "workspace" });
  mine = (await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Mine", createdById: rita } })).id;
  price = (await prisma.baseField.create({ data: { tableId: s.tableId, name: "Price", type: "text", config: { type: "text" }, position: 1 } })).id;
});

const relation = (targetTableId: string, inverseFieldId?: string): FieldTypeConfig => ({ type: "relation", targetTableId, cardinality: "multi", ...(inverseFieldId ? { inverseFieldId } : {}) });
async function add(config: FieldTypeConfig, userId = rita) {
  const made = await createField(prisma, mine, { name: "Links", type: "relation", config }, userId);
  if ("error" in made) throw new Error(made.message);
  return made.data;
}
const inverseIn = (config: FieldTypeConfig) => (config.type === "relation" ? config.inverseFieldId ?? null : null);
const alive = async (id: string) => (await prisma.baseField.findUniqueOrThrow({ where: { id } })).deletedAt === null;
const columnsOfSpace = () => prisma.baseField.count({ where: { tableId: s.tableId, deletedAt: null } });

describe("a column that a request names as the other side", () => {
  it("is not taken, when the relation is made or changed, and stays when the relation is deleted", async () => {
    const other = await accessWorld();
    const foreignTable = await prisma.baseTable.create({ data: { workspaceId: other.workspaceId, name: "Foreign", createdById: other.owner } });
    const foreign = (await prisma.baseField.create({ data: { tableId: foreignTable.id, name: "Name", type: "text", config: { type: "text" }, position: 0 } })).id;

    const field = await add(relation(mine, foreign));
    expect(inverseIn(field.config)).toBeNull();
    const changed = await updateField(prisma, field.id, { config: relation(mine, foreign), confirm: true });
    expect("data" in changed && !changed.data.dryRun && inverseIn(changed.data.field.config)).toBeNull();
    expect(await deleteField(prisma, field.id)).toHaveProperty("data");
    expect(await alive(foreign)).toBe(true);
  });

  it("stays as it is when it stands in the database from before", async () => {
    const field = await prisma.baseField.create({ data: { tableId: mine, name: "Old", type: "relation", config: relation(s.tableId, price) as object, position: 3 } });
    const entry = await prisma.baseRecord.create({ data: { tableId: s.tableId, createdById: w.owner, values: { [price]: "100" } } });
    const made = await createRecord(prisma, { tableId: mine, values: { [field.id]: [entry.id] }, createdById: rita });
    if ("error" in made) throw new Error(made.message);
    await patchRecord(prisma, made.data.id, { [field.id]: [] });
    expect((await prisma.baseRecord.findUniqueOrThrow({ where: { id: entry.id } })).values).toEqual({ [price]: "100" });
    await deleteField(prisma, field.id);
    expect(await alive(price)).toBe(true);
  });
});

describe("a relation to the table of a space", () => {
  it("adds a column there only for somebody who manages the space; for others it goes one way", async () => {
    const before = await columnsOfSpace();
    expect(inverseIn((await add(relation(s.tableId))).config)).toBeNull();
    expect(await columnsOfSpace()).toBe(before);
  });

  it("made by a manager, both sides stay together", async () => {
    const before = await columnsOfSpace();
    await s.give(rita, "manager");
    const field = await add(relation(s.tableId));
    const inverse = inverseIn(field.config)!;
    expect(await columnsOfSpace()).toBe(before + 1);

    // A change of its settings keeps the other side, also when the request leaves it out.
    const changed = await updateField(prisma, field.id, { config: relation(s.tableId), confirm: true });
    expect("data" in changed && !changed.data.dryRun && inverseIn(changed.data.field.config)).toBe(inverse);

    const entry = await s.entry(w.owner);
    const made = await createRecord(prisma, { tableId: mine, values: { [field.id]: [entry] }, createdById: rita });
    if ("error" in made) throw new Error(made.message);
    expect((await prisma.baseRecord.findUniqueOrThrow({ where: { id: entry } })).values).toMatchObject({ [inverse]: [made.data.id] });
    await deleteField(prisma, field.id);
    expect(await alive(inverse)).toBe(false);
  });
});
