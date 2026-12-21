/**
 * record.create and record.update (spec 080, T118, R17): typed values reach createRecord and patchRecord, the owner
 * is the actor, the change publishes with the run's origin, a table or record of another workspace (or a field of
 * another table) is refused, a dry run writes nothing, and a create is made once per run step. Runs against the
 * test database.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { publishWorkflowEvents } from "../../../../services/workflow/events.js";
import { recordCreate } from "../record-create.js";
import { recordUpdate } from "../record-update.js";
import { addMember, contextFor, seedWork, sfx, type Seeded } from "./action-fixtures.js";

vi.mock("../../../../services/workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../services/workflow/events.js")>();
  return {
    ...actual,
    publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
  };
});

const publish = vi.mocked(publishWorkflowEvents);

let world: TwoWorkspaceWorld;
let seed: Seeded;

type Fields = { title: string; count: string; done: string; when: string; formula: string };
let fieldsB: Fields;
let tableB: string;
let fieldOfA: string;
let tableA: string;

/** A table with one field of each kind the record modules treat differently. */
async function seedTable(workspaceId: string, ownerId: string): Promise<{ tableId: string; fields: Fields }> {
  const table = await prisma.baseTable.create({ data: { workspaceId, name: `Table ${sfx()}`, createdById: ownerId } });
  const make = (name: string, type: string, position: number) =>
    prisma.baseField.create({ data: { tableId: table.id, name, type, config: {}, position } }).then((f) => f.id);
  const fields: Fields = {
    title: await make("Title", "text", 0),
    count: await make("Count", "number", 1),
    done: await make("Done", "checkbox", 2),
    when: await make("When", "date", 3),
    formula: await make("Total", "formula", 4),
  };
  return { tableId: table.id, fields };
}

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
  publish.mockClear();
  const b = await seedTable(seed.workspaceId, seed.ownerId);
  tableB = b.tableId;
  fieldsB = b.fields;
  const a = await seedTable(world.a.workspace.id, world.a.owner.id);
  tableA = a.tableId;
  fieldOfA = a.fields.title;
});

async function rowsIn(tableId: string): Promise<number> {
  return prisma.baseRecord.count({ where: { tableId, deletedAt: null } });
}

describe("record.create", () => {
  it("creates a record with typed values, as the owner, and the change publishes with the run's origin", async () => {
    const ctx = await contextFor(seed, {
      tableId: tableB,
      values: { [fieldsB.title]: "Hello", [fieldsB.count]: "7", [fieldsB.done]: "true" },
    });

    const result = await recordCreate.run(ctx);

    expect(result).toMatchObject({ status: "succeeded" });
    const row = await prisma.baseRecord.findFirstOrThrow({ where: { tableId: tableB } });
    expect(row.createdById).toBe(seed.ownerId);
    expect(row.values).toMatchObject({ [fieldsB.title]: "Hello", [fieldsB.count]: 7, [fieldsB.done]: true });
    expect(publish).toHaveBeenCalled();
    for (const call of publish.mock.calls) {
      expect(call[2]).toEqual(ctx.source.origin);
    }
  });

  it("writes the step's effect before it publishes, so a job lost after the publish does not repeat the create", async () => {
    let effectsSeenAtPublish = -1;
    publish.mockImplementationOnce(async () => {
      effectsSeenAtPublish = await prisma.workflowStepEffect.count({ where: { runId: seed.runId } });
      return { enqueued: 0, chainStopped: [] };
    });

    const result = await recordCreate.run(await contextFor(seed, { tableId: tableB, values: { [fieldsB.title]: "Ordered" } }));

    expect(result).toMatchObject({ status: "succeeded" });
    expect(effectsSeenAtPublish).toBe(1);
  });

  it("refuses a table of another workspace at authority and at run time, and writes nothing", async () => {
    const decision = await recordCreate.authority(
      { prisma, ownerId: seed.ownerId, workspaceId: seed.workspaceId },
      { tableId: tableA, values: { [fieldOfA]: "x" } },
    );
    const result = await recordCreate.run(await contextFor(seed, { tableId: tableA, values: { [fieldOfA]: "planted" } }));

    expect(decision).toMatchObject({ allowed: false, kind: "boundary" });
    expect(result).toMatchObject({ status: "failed", plainReason: "That table is not in this workspace or was deleted" });
    expect(await rowsIn(tableA)).toBe(0);
  });

  it("a field of another table is refused, and writes nothing", async () => {
    const result = await recordCreate.run(await contextFor(seed, { tableId: tableB, values: { [fieldOfA]: "x" } }));

    expect(result).toMatchObject({ status: "failed", plainReason: "That field is not a field of this table" });
    expect(await rowsIn(tableB)).toBe(0);
  });

  it("a formula field cannot be set by a workflow", async () => {
    const result = await recordCreate.run(await contextFor(seed, { tableId: tableB, values: { [fieldsB.formula]: "1" } }));

    expect(result).toMatchObject({ status: "failed", plainReason: "A formula field cannot be set by a workflow" });
    expect(await rowsIn(tableB)).toBe(0);
  });

  it("a number that does not read as a number fails the step, and writes nothing", async () => {
    const result = await recordCreate.run(await contextFor(seed, { tableId: tableB, values: { [fieldsB.count]: "abc" } }));

    expect(result).toMatchObject({ status: "failed", plainReason: "abc is not a number" });
    expect(await rowsIn(tableB)).toBe(0);
  });

  it("a dry run writes nothing", async () => {
    const result = await recordCreate.plan(await contextFor(seed, { tableId: tableB, values: { [fieldsB.title]: "Dry" } }));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true, tableId: tableB } });
    expect(await rowsIn(tableB)).toBe(0);
  });

  it("an owner who is a guest of the workspace is refused at authority, with the capability named", async () => {
    const guest = await addMember(seed.workspaceId);
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: seed.workspaceId, userId: guest } },
      data: { role: "GUEST" },
    });

    const decision = await recordCreate.authority(
      { prisma, ownerId: guest, workspaceId: seed.workspaceId },
      { tableId: tableB, values: { [fieldsB.title]: "x" } },
    );

    expect(decision).toMatchObject({ allowed: false, kind: "capability" });
  });

  it("a retried step makes the record once", async () => {
    const config = { tableId: tableB, values: { [fieldsB.title]: "Once" } };
    await recordCreate.run(await contextFor(seed, config));
    const retry = await recordCreate.run(await contextFor(seed, config));

    expect(retry).toMatchObject({ status: "succeeded", details: { reused: true } });
    expect(await rowsIn(tableB)).toBe(1);
  });
});

describe("record.update", () => {
  async function seedRecord(tableId: string, values: Record<string, unknown>): Promise<string> {
    const row = await prisma.baseRecord.create({ data: { tableId, values: values as object, createdById: seed.ownerId } });
    return row.id;
  }

  it("patches the record's typed values, keeps the others, and publishes with the run's origin", async () => {
    const recordId = await seedRecord(tableB, { [fieldsB.title]: "Old", [fieldsB.count]: 1 });
    const ctx = await contextFor(seed, { tableId: tableB, recordId, values: { [fieldsB.count]: "9" } });

    const result = await recordUpdate.run(ctx);

    expect(result).toMatchObject({ status: "succeeded", details: { recordId } });
    const row = await prisma.baseRecord.findUniqueOrThrow({ where: { id: recordId } });
    expect(row.values).toMatchObject({ [fieldsB.title]: "Old", [fieldsB.count]: 9 });
    for (const call of publish.mock.calls) {
      expect(call[2]).toEqual(ctx.source.origin);
    }
  });

  it("a record of another table is refused, and not changed", async () => {
    const recordId = await seedRecord(tableA, { [fieldOfA]: "Keep" });

    const result = await recordUpdate.run(await contextFor(seed, { tableId: tableB, recordId, values: { [fieldsB.title]: "x" } }));

    expect(result).toMatchObject({ status: "failed", plainReason: "That record is not a record of this table, or was deleted" });
    const row = await prisma.baseRecord.findUniqueOrThrow({ where: { id: recordId } });
    expect(row.values).toMatchObject({ [fieldOfA]: "Keep" });
  });

  it("a table of another workspace is refused at authority", async () => {
    const decision = await recordUpdate.authority(
      { prisma, ownerId: seed.ownerId, workspaceId: seed.workspaceId },
      { tableId: tableA, recordId: "r", values: { [fieldOfA]: "x" } },
    );

    expect(decision).toMatchObject({ allowed: false, kind: "boundary" });
  });

  it("a dry run changes nothing", async () => {
    const recordId = await seedRecord(tableB, { [fieldsB.title]: "Before" });

    const result = await recordUpdate.plan(await contextFor(seed, { tableId: tableB, recordId, values: { [fieldsB.title]: "After" } }));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true } });
    const row = await prisma.baseRecord.findUniqueOrThrow({ where: { id: recordId } });
    expect(row.values).toMatchObject({ [fieldsB.title]: "Before" });
  });
});
