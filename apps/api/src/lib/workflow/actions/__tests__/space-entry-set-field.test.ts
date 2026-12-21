/**
 * space_entry.set_field (spec 080, T086): sets the field of the entry that started the run, as the owner; the
 * change publishes with the run's origin; an entry of another workspace is refused; a trigger with no entry
 * fails; a dry run writes nothing. Runs against the test database.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { publishWorkflowEvents } from "../../../../services/workflow/events.js";
import { spaceEntrySetField } from "../space-entry-set-field.js";
import { contextIn, eventFor, seedRunIn, sfx, type RunIn } from "./create-actions-fixtures.js";
import { addMember } from "./action-fixtures.js";

vi.mock("../../../../services/workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../services/workflow/events.js")>();
  return {
    ...actual,
    publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
  };
});

const publish = vi.mocked(publishWorkflowEvents);

let world: TwoWorkspaceWorld;
let run: RunIn;
let fieldId: string;
let entryId: string;
let fieldInA: string;
let entryInA: string;

/** A space (its table, one text field, one entry) in a workspace, owned by `ownerId`. */
async function seedSpace(workspaceId: string, ownerId: string): Promise<{ fieldId: string; entryId: string }> {
  const table = await prisma.baseTable.create({ data: { workspaceId, name: `Space ${sfx()}`, createdById: ownerId } });
  await prisma.space.create({
    data: { workspaceId, tableId: table.id, name: `Space ${sfx()}`, slug: `sp-${sfx()}`, createdById: ownerId },
  });
  const field = await prisma.baseField.create({
    data: { tableId: table.id, name: "Status", type: "text", config: {}, position: 1 },
  });
  const entry = await prisma.baseRecord.create({
    data: { tableId: table.id, values: { [field.id]: "todo" }, createdById: ownerId },
  });
  return { fieldId: field.id, entryId: entry.id };
}

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  publish.mockClear();
  const inB = await seedSpace(world.b.workspace.id, world.b.owner.id);
  const inA = await seedSpace(world.a.workspace.id, world.a.owner.id);
  fieldId = inB.fieldId;
  entryId = inB.entryId;
  fieldInA = inA.fieldId;
  entryInA = inA.entryId;
  run = await seedRunIn(world.b.workspace.id, world.b.owner.id);
});

function ctxForEntry(config: unknown, entry: string) {
  return contextIn(run, world.b.workspace.id, world.b.owner.id, config, {
    event: eventFor(world.b.workspace.id, world.b.owner.id, { kind: "entry", id: entry }, "space_entry.updated"),
  });
}

async function statusOf(id: string): Promise<unknown> {
  const row = await prisma.baseRecord.findUniqueOrThrow({ where: { id } });
  return (row.values as Record<string, unknown>)[fieldId];
}

describe("space_entry.set_field", () => {
  it("sets the field of the entry that started the run, and publishes the change with the run's origin", async () => {
    const ctx = ctxForEntry({ fieldId, value: "shipped" }, entryId);

    const result = await spaceEntrySetField.run(ctx);

    expect(result).toMatchObject({ status: "succeeded" });
    expect(await statusOf(entryId)).toBe("shipped");
    expect(publish).toHaveBeenCalled();
    for (const call of publish.mock.calls) {
      expect(call[2]).toEqual(ctx.source.origin);
    }
  });

  it("refuses an entry of another workspace, and leaves it as it was", async () => {
    const result = await spaceEntrySetField.run(ctxForEntry({ fieldId, value: "planted" }, entryInA));

    expect(result).toMatchObject({ status: "failed" });
    const row = await prisma.baseRecord.findUniqueOrThrow({ where: { id: entryInA } });
    expect((row.values as Record<string, unknown>)[fieldInA]).toBe("todo");
    expect(publish).not.toHaveBeenCalled();
  });

  it("a trigger with no entry fails with a plain reason, and writes nothing", async () => {
    const ctx = contextIn(run, world.b.workspace.id, world.b.owner.id, { fieldId, value: "shipped" }, {
      event: eventFor(world.b.workspace.id, world.b.owner.id, { kind: "none", id: null }),
    });

    const result = await spaceEntrySetField.run(ctx);

    expect(result).toMatchObject({ status: "failed", plainReason: "This step acts on a space entry, and the trigger has none" });
    expect(await statusOf(entryId)).toBe("todo");
  });

  it("a dry run reports the value it would set and writes nothing", async () => {
    const result = await spaceEntrySetField.plan(ctxForEntry({ fieldId, value: "shipped" }, entryId));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true, entryId, fieldId, value: "shipped" } });
    expect(await statusOf(entryId)).toBe("todo");
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("space_entry.set_field authority and approved authority (T088, R6)", () => {
  const approval = { kind: "approved-workflow" as const, approvalId: "approval-1" };

  /** The space of workspace B, and the space trigger that watches it. */
  async function spaceOfB(): Promise<string> {
    const space = await prisma.space.findFirstOrThrow({ where: { workspaceId: world.b.workspace.id } });
    return space.id;
  }
  const trigger = (spaceId: string) => ({ type: "space_entry.updated" as const, config: { spaceId } });

  it("authority refuses a plain member of the space's workspace, and allows the space's creator", async () => {
    const spaceId = await spaceOfB();
    const memberId = await addMember(world.b.workspace.id);

    const refused = await spaceEntrySetField.authority(
      { prisma, ownerId: memberId, workspaceId: world.b.workspace.id, trigger: trigger(spaceId) },
      { fieldId, value: "shipped" },
    );
    const allowed = await spaceEntrySetField.authority(
      { prisma, ownerId: world.b.owner.id, workspaceId: world.b.workspace.id, trigger: trigger(spaceId) },
      { fieldId, value: "shipped" },
    );

    expect(refused).toMatchObject({ allowed: false, requirement: "space contributor" });
    expect(allowed).toEqual({ allowed: true });
  });

  it("authority refuses a trigger that watches another workspace's space", async () => {
    const spaceInA = await prisma.space.findFirstOrThrow({ where: { workspaceId: world.a.workspace.id } });

    const decision = await spaceEntrySetField.authority(
      { prisma, ownerId: world.b.owner.id, workspaceId: world.b.workspace.id, trigger: trigger(spaceInA.id) },
      { fieldId, value: "shipped" },
    );

    expect(decision).toMatchObject({ allowed: false });
  });

  it("a trigger that names no space leaves the check to the run (authority allows)", async () => {
    const memberId = await addMember(world.b.workspace.id);

    const decision = await spaceEntrySetField.authority(
      { prisma, ownerId: memberId, workspaceId: world.b.workspace.id },
      { fieldId, value: "shipped" },
    );

    expect(decision).toEqual({ allowed: true });
  });

  it("without an approval, the member's run is refused by the space role and the entry is unchanged", async () => {
    const memberId = await memberInB();

    const result = await spaceEntrySetField.run(
      contextIn(run, world.b.workspace.id, memberId, { fieldId, value: "planted" }, {
        event: eventFor(world.b.workspace.id, memberId, { kind: "entry", id: entryId }, "space_entry.updated"),
      }),
    );

    expect(result).toMatchObject({ status: "failed" });
    expect((await prisma.baseRecord.findUniqueOrThrow({ where: { id: entryId } })).values).toMatchObject({ [fieldId]: "todo" });
  });

  it("with an approval, the member sets the field of an entry in the workflow's workspace", async () => {
    const memberId = await memberInB();

    const result = await spaceEntrySetField.run(
      contextIn(run, world.b.workspace.id, memberId, { fieldId, value: "shipped" }, {
        event: eventFor(world.b.workspace.id, memberId, { kind: "entry", id: entryId }, "space_entry.updated"),
        approvedAuthority: approval,
      }),
    );

    expect(result).toMatchObject({ status: "succeeded" });
    expect((await prisma.baseRecord.findUniqueOrThrow({ where: { id: entryId } })).values).toMatchObject({ [fieldId]: "shipped" });
  });

  it("with an approval, an entry of another workspace is still refused and left as it was", async () => {
    const memberId = await memberInB();

    const result = await spaceEntrySetField.run(
      contextIn(run, world.b.workspace.id, memberId, { fieldId, value: "planted" }, {
        event: eventFor(world.b.workspace.id, memberId, { kind: "entry", id: entryInA }, "space_entry.updated"),
        approvedAuthority: approval,
      }),
    );

    expect(result).toMatchObject({ status: "failed" });
    expect((await prisma.baseRecord.findUniqueOrThrow({ where: { id: entryInA } })).values).toMatchObject({ [fieldInA]: "todo" });
  });

  /** A plain MEMBER of workspace B: no space role on B's space. */
  async function memberInB(): Promise<string> {
    return addMember(world.b.workspace.id);
  }
});
