/**
 * Spec 080, T077: an import's table writes go through the record service, and a bulk caller gets their
 * workflow events back in one list (contracts/events.md rule 2), so the sync publishes once per batch.
 *
 * The publisher is mocked. applyMapping is called directly, the way the sync worker calls it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { WorkflowEvent } from "../../../services/workflow/events.js";

vi.mock("../../../services/workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

import { prisma } from "../../../__tests__/setup.js";
import { publishWorkflowEvents } from "../../../services/workflow/events.js";
import { getProjectAccess } from "../../../services/project-access/index.js";
import { applyMapping } from "../field-mapper.js";

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;
const rand = () => Math.random().toString(36).slice(2, 9);

type World = { userId: string; workspaceId: string; tableId: string; nameId: string; codeId: string };

let w: World;

const by = async () => ({ userId: w.userId, access: await getProjectAccess(prisma, w.userId, w.workspaceId) });

beforeEach(async () => {
  vi.mocked(publishWorkflowEvents).mockClear();
  const s = rand();
  const user = await prisma.user.create({ data: { clerkId: `fmb_${s}`, email: `fmb-${s}@local`, name: "Importer" } });
  const company = await prisma.company.create({ data: { name: `Co ${s}`, slug: `fmb-${s}` } });
  const ws = await prisma.workspace.create({ data: { name: "WS", slug: `fmb-ws-${s}`, companyId: company.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER", isActive: true } });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: `import-${s}`, createdById: user.id },
  });
  const name = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: json({}), position: 0, isPrimary: true },
  });
  const code = await prisma.baseField.create({
    data: { tableId: table.id, name: "Code", type: "text", config: json({}), position: 1, isPrimary: false },
  });
  w = { userId: user.id, workspaceId: ws.id, tableId: table.id, nameId: name.id, codeId: code.id };
});

/** A mapping that writes each external record's `name` and `code` into the table's fields. */
function mappingFor(action: "insert" | "update" | "upsert", keyFieldId?: string) {
  return {
    filterConditions: null,
    transformRules: null,
    fieldMap: { name: w.nameId, code: w.codeId },
    targetEntity: "base_table",
    config: { baseTableId: w.tableId, action, ...(keyFieldId ? { keyFieldId } : {}) },
  };
}

function record(id: string, name: string) {
  return { id, entity: "row", fields: { name }, rawPayload: null };
}

function eventsOf(type: string): WorkflowEvent[] {
  return vi
    .mocked(publishWorkflowEvents)
    .mock.calls.flatMap((call) => call[1] as WorkflowEvent[])
    .filter((event) => event.type === type);
}

describe("import writes publish in batches (T077)", () => {
  it("a bulk caller gets every write's events in its list, and nothing is published per write", async () => {
    const collect: WorkflowEvent[] = [];
    for (const [i, name] of ["one", "two", "three"].entries()) {
      await applyMapping(record(`ext-${i}`, name), mappingFor("insert"), prisma, w.workspaceId, await by(), collect);
    }

    expect(publishWorkflowEvents).not.toHaveBeenCalled();
    // The rows are written as before: plain inserts, the importer as creator, no table validation.
    const rows = await prisma.baseRecord.findMany({ where: { tableId: w.tableId } });
    expect(rows.map((row) => row.createdById)).toEqual([w.userId, w.userId, w.userId]);
    const fieldChanged = collect.filter((event) => event.type === "record.field_changed");
    expect(fieldChanged).toHaveLength(3);
    // The importer is the actor: the sync runs for the person who triggered it.
    expect(fieldChanged.every((event) => event.actorId === w.userId)).toBe(true);
  });

  it("without a collector, each write publishes its own events", async () => {
    await applyMapping(record("ext-a", "solo"), mappingFor("insert"), prisma, w.workspaceId, await by());
    await applyMapping(record("ext-b", "solo too"), mappingFor("insert"), prisma, w.workspaceId, await by());

    expect(publishWorkflowEvents).toHaveBeenCalledTimes(2);
    expect(eventsOf("record.field_changed")).toHaveLength(2);
  });

  it("an update in a batch publishes the before and after of the field it changed", async () => {
    const existing = await prisma.baseRecord.create({
      data: { tableId: w.tableId, createdById: w.userId, values: json({ [w.nameId]: "old name", [w.codeId]: "k1" }) },
    });
    const collect: WorkflowEvent[] = [];
    const result = await applyMapping(
      { id: "ext-1", entity: "row", fields: { name: "new name", code: "k1" }, rawPayload: null },
      mappingFor("upsert", w.codeId),
      prisma,
      w.workspaceId,
      await by(),
      collect,
    );
    expect(result).toMatchObject({ action: "updated", recordId: existing.id });

    const changed = collect.filter((event) => event.type === "record.field_changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]!.before).toEqual({ [w.nameId]: "old name" });
    expect(changed[0]!.after).toEqual({ [w.nameId]: "new name" });
  });
});
