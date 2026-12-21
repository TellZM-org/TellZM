import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { WorkflowEvent } from "../../workflow/events.js";

// Mocked before the service is imported, so the publisher resolves to the spy.
vi.mock("../../workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

import { prisma } from "../../../__tests__/setup.js";
import { publishWorkflowEvents } from "../../workflow/events.js";
import { createRecord, patchRecord, bulkOperate } from "../base-record.service.js";

const EMPTY = {} as Prisma.InputJsonValue;

type Fx = {
  tableId: string;
  plainTableId: string;
  plainFieldId: string;
  titleId: string;
  statusId: string;
  spaceId: string;
  userId: string;
  editorId: string;
};

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: {
      clerkId: `c_${Math.random().toString(36).slice(2)}`,
      email: `t${Math.random().toString(36).slice(2, 8)}@local`,
      name: "T",
      updatedAt: new Date(),
    },
  });
  // A second person, who edits entries that someone else created.
  const editor = await prisma.user.create({
    data: {
      clerkId: `c_${Math.random().toString(36).slice(2)}`,
      email: `e${Math.random().toString(36).slice(2, 8)}@local`,
      name: "E",
      updatedAt: new Date(),
    },
  });
  const company = await prisma.company.create({
    data: { name: "Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
  });
  const ws = await prisma.workspace.create({
    data: {
      name: "WS",
      slug: `ws-${Math.random().toString(36).slice(2, 10)}`,
      companyId: company.id,
      updatedAt: new Date(),
    },
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "space-tbl", createdById: user.id, updatedAt: new Date() },
  });
  const title = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: EMPTY, position: 0, isPrimary: true },
  });
  const status = await prisma.baseField.create({
    data: {
      tableId: table.id,
      name: "Status",
      type: "select",
      config: {
        type: "select",
        options: [
          { id: "backlog", label: "Backlog" },
          { id: "shipped", label: "Shipped" },
        ],
      } as Prisma.InputJsonValue,
      position: 1,
      isPrimary: false,
    },
  });
  const space = await prisma.space.create({
    data: {
      workspaceId: ws.id,
      tableId: table.id,
      name: "Space",
      slug: `sp-${Math.random().toString(36).slice(2, 10)}`,
      createdById: user.id,
      updatedAt: new Date(),
    },
  });

  // A table belonging to no space at all.
  const plain = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "plain", createdById: user.id, updatedAt: new Date() },
  });
  const plainField = await prisma.baseField.create({
    data: { tableId: plain.id, name: "Anything", type: "text", config: EMPTY, position: 0, isPrimary: true },
  });

  return {
    tableId: table.id,
    plainTableId: plain.id,
    plainFieldId: plainField.id,
    titleId: title.id,
    statusId: status.id,
    spaceId: space.id,
    userId: user.id,
    editorId: editor.id,
  };
}

/** Every event handed to the publisher, flattened across calls, filtered by type. */
function eventsOf(type: string): WorkflowEvent[] {
  return vi
    .mocked(publishWorkflowEvents)
    .mock.calls.flatMap((call) => call[1] as WorkflowEvent[])
    .filter((event) => event.type === type);
}

function publishCalls(): number {
  return vi.mocked(publishWorkflowEvents).mock.calls.length;
}

describe("record workflow events", () => {
  let fx: Fx;

  beforeEach(async () => {
    fx = await seed();
    vi.mocked(publishWorkflowEvents).mockClear();
  });

  it("space_entry.created carries the space, the entry and the actor", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { [fx.titleId]: "x" },
    });
    expect("error" in r).toBe(false);

    const events = eventsOf("space_entry.created");
    expect(events).toHaveLength(1);
    expect(events[0]!.data["spaceId"]).toBe(fx.spaceId);
    expect(events[0]!.data["tableId"]).toBe(fx.tableId);
    expect(events[0]!.item).toEqual({ kind: "entry", id: (r as { data: { id: string } }).data.id });
    expect(events[0]!.actorId).toBe(fx.userId);
  });

  it("space_entry.status_changed carries from and to on before.status and after.status", async () => {
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { [fx.titleId]: "x", [fx.statusId]: "backlog" } as Prisma.InputJsonValue,
      },
    });
    vi.mocked(publishWorkflowEvents).mockClear();

    const r = await patchRecord(prisma, created.id, { [fx.statusId]: "shipped" });
    expect("error" in r).toBe(false);

    const events = eventsOf("space_entry.status_changed");
    expect(events).toHaveLength(1);
    expect(events[0]!.before?.["status"]).toBe("backlog");
    expect(events[0]!.after?.["status"]).toBe("shipped");
    expect(events[0]!.data["statusFieldId"]).toBe(fx.statusId);
    expect(events[0]!.data["from"]).toBe("backlog");
    expect(events[0]!.data["to"]).toBe("shipped");
  });

  it("space_entry.updated carries the before and after values and the changed field ids", async () => {
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { [fx.titleId]: "old", [fx.statusId]: "backlog" } as Prisma.InputJsonValue,
      },
    });
    vi.mocked(publishWorkflowEvents).mockClear();

    await patchRecord(prisma, created.id, { [fx.titleId]: "renamed" });

    const events = eventsOf("space_entry.updated");
    expect(events).toHaveLength(1);
    expect(events[0]!.changed).toEqual([fx.titleId]);
    expect(events[0]!.before).toEqual({ [fx.titleId]: "old" });
    expect(events[0]!.after).toEqual({ [fx.titleId]: "renamed" });
    expect(eventsOf("space_entry.status_changed")).toHaveLength(0);
  });

  it("a patch that changes nothing publishes nothing for the entry", async () => {
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { [fx.titleId]: "x", [fx.statusId]: "backlog" } as Prisma.InputJsonValue,
      },
    });
    vi.mocked(publishWorkflowEvents).mockClear();

    await patchRecord(prisma, created.id, { [fx.statusId]: "backlog" });
    expect(eventsOf("space_entry.status_changed")).toHaveLength(0);
    expect(eventsOf("space_entry.updated")).toHaveLength(0);
    expect(eventsOf("record.field_changed")).toHaveLength(0);
  });

  it("the actor of a patch is the editor, not the record's creator", async () => {
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { [fx.titleId]: "x" } as Prisma.InputJsonValue,
      },
    });
    vi.mocked(publishWorkflowEvents).mockClear();

    await patchRecord(prisma, created.id, { [fx.titleId]: "y" }, { actorId: fx.editorId });

    const events = eventsOf("space_entry.updated");
    expect(events).toHaveLength(1);
    expect(events[0]!.actorId).toBe(fx.editorId);
  });

  it("a patch with no actor publishes a null actor, never the creator", async () => {
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { [fx.titleId]: "x" } as Prisma.InputJsonValue,
      },
    });
    vi.mocked(publishWorkflowEvents).mockClear();

    await patchRecord(prisma, created.id, { [fx.titleId]: "y" });
    expect(eventsOf("space_entry.updated")[0]!.actorId).toBeNull();
  });

  it("record.field_changed fires for a table that belongs to no space, with field ids and values", async () => {
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.plainTableId,
        createdById: fx.userId,
        values: { [fx.plainFieldId]: "before" } as Prisma.InputJsonValue,
      },
    });
    vi.mocked(publishWorkflowEvents).mockClear();

    await patchRecord(prisma, created.id, { [fx.plainFieldId]: "after" }, { actorId: fx.editorId });

    const events = eventsOf("record.field_changed");
    expect(events).toHaveLength(1);
    expect(events[0]!.data["tableId"]).toBe(fx.plainTableId);
    expect(events[0]!.changed).toEqual([fx.plainFieldId]);
    expect(events[0]!.before).toEqual({ [fx.plainFieldId]: "before" });
    expect(events[0]!.after).toEqual({ [fx.plainFieldId]: "after" });
    expect(events[0]!.actorId).toBe(fx.editorId);
    // A plain table has no space events.
    expect(eventsOf("space_entry.updated")).toHaveLength(0);
  });

  it("emits no space_entry events for a table that belongs to no space", async () => {
    await createRecord(prisma, {
      tableId: fx.plainTableId,
      createdById: fx.userId,
      values: { [fx.plainFieldId]: "x" },
    });
    expect(eventsOf("space_entry.created")).toHaveLength(0);
    expect(eventsOf("record.field_changed")).toHaveLength(1);
  });

  it("the publish is not awaited by the write: a slow publisher does not hold the save", async () => {
    let released = false;
    vi.mocked(publishWorkflowEvents).mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => { released = true; resolve({ enqueued: 0, chainStopped: [] }); }, 300)),
    );
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { [fx.titleId]: "x" },
    });
    expect("error" in r).toBe(false);
    expect(released).toBe(false);
  });

  it("a rejected publish does not fail the write", async () => {
    vi.mocked(publishWorkflowEvents).mockRejectedValueOnce(new Error("queue down"));
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { [fx.titleId]: "x" },
    });
    expect("error" in r).toBe(false);
  });

  it("emitEvents:false suppresses every event of the write: the automation loop breaker", async () => {
    // A rule whose action patches the entry that triggered it would otherwise publish
    // space_entry.updated, match its own trigger, and patch again.
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { [fx.titleId]: "x", [fx.statusId]: "backlog" } as Prisma.InputJsonValue,
      },
    });
    vi.mocked(publishWorkflowEvents).mockClear();

    const r = await patchRecord(prisma, created.id, { [fx.statusId]: "shipped" }, { emitEvents: false });
    expect("error" in r).toBe(false);

    const after = await prisma.baseRecord.findUnique({ where: { id: created.id } });
    expect((after!.values as Record<string, unknown>)[fx.statusId]).toBe("shipped");
    expect(publishCalls()).toBe(0);
  });

  it("a bulk batch publishes once, with the events of every write in it", async () => {
    const existing = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { [fx.titleId]: "x" } as Prisma.InputJsonValue,
      },
    });
    vi.mocked(publishWorkflowEvents).mockClear();

    const result = await bulkOperate(prisma, fx.tableId, fx.editorId, [
      { op: "create", values: { [fx.titleId]: "one" } },
      { op: "create", values: { [fx.titleId]: "two" } },
      { op: "update", id: existing.id, values: { [fx.titleId]: "three" } },
    ]);
    expect("error" in result).toBe(false);

    expect(publishCalls()).toBe(1);
    expect(eventsOf("space_entry.created")).toHaveLength(2);
    const updated = eventsOf("space_entry.updated");
    expect(updated).toHaveLength(1);
    expect(updated[0]!.actorId).toBe(fx.editorId);
  });
});
