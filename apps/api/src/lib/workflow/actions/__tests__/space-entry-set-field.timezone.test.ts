/**
 * space_entry.set_field, relative dates (spec 080, M3, fix round 24c): a date expression is read in the
 * workspace's time zone, with the same parser the task due-date steps use; an expression that does not read
 * fails the step with a plain reason and writes nothing. Runs against the test database.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { publishWorkflowEvents } from "../../../../services/workflow/events.js";
import { spaceEntrySetField } from "../space-entry-set-field.js";
import { parseDueDate } from "../task-set-due-date.js";
import { contextIn, eventFor, seedRunIn, sfx, type RunIn } from "./create-actions-fixtures.js";

vi.mock("../../../../services/workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../services/workflow/events.js")>();
  return {
    ...actual,
    publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
  };
});

// 22:30 UTC on 18 December is 01:30 on 19 December in Riyadh (UTC+3): the two zones name different days.
const NEAR_MIDNIGHT_UTC = new Date("2026-12-18T22:30:00Z");
const RIYADH = "Asia/Riyadh";

let world: TwoWorkspaceWorld;
let run: RunIn;
let entryId: string;
let dateFieldId: string;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  vi.mocked(publishWorkflowEvents).mockClear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NEAR_MIDNIGHT_UTC);

  const workspaceId = world.b.workspace.id;
  const ownerId = world.b.owner.id;
  const table = await prisma.baseTable.create({ data: { workspaceId, name: `Space ${sfx()}`, createdById: ownerId } });
  await prisma.space.create({
    data: { workspaceId, tableId: table.id, name: `Space ${sfx()}`, slug: `sp-${sfx()}`, createdById: ownerId },
  });
  const field = await prisma.baseField.create({
    data: { tableId: table.id, name: "Due", type: "date", config: {}, position: 1 },
  });
  const entry = await prisma.baseRecord.create({
    data: { tableId: table.id, values: { [field.id]: "2026-01-01" }, createdById: ownerId },
  });
  dateFieldId = field.id;
  entryId = entry.id;
  run = await seedRunIn(workspaceId, ownerId);
});

afterEach(() => {
  vi.useRealTimers();
});

/** The context of a run in workspace B, with the workspace's time zone set. */
function ctxIn(config: unknown, timeZone: string) {
  const ctx = contextIn(run, world.b.workspace.id, world.b.owner.id, config, {
    event: eventFor(world.b.workspace.id, world.b.owner.id, { kind: "entry", id: entryId }, "space_entry.updated"),
  });
  return { ...ctx, context: { ...ctx.context, timeZone } };
}

async function storedDate(): Promise<unknown> {
  const row = await prisma.baseRecord.findUniqueOrThrow({ where: { id: entryId } });
  return (row.values as Record<string, unknown>)[dateFieldId];
}

describe("space_entry.set_field: relative dates use the workspace time zone (M3)", () => {
  it("'today' in Riyadh gives the Riyadh day, not the UTC day, at midnight UTC", async () => {
    const riyadhDay = parseDueDate("today", NEAR_MIDNIGHT_UTC, RIYADH);
    const utcDay = parseDueDate("today", NEAR_MIDNIGHT_UTC, "UTC");
    // The sanity check of the fixture: the two zones really do disagree at this instant.
    expect(riyadhDay).not.toBeNull();
    expect(utcDay).not.toBeNull();
    expect(riyadhDay?.toISOString()).not.toBe(utcDay?.toISOString());

    const result = await spaceEntrySetField.run(ctxIn({ fieldId: dateFieldId, value: "today" }, RIYADH));

    expect(result).toMatchObject({ status: "succeeded" });
    expect(await storedDate()).toBe(riyadhDay?.toISOString());
    expect(await storedDate()).not.toBe(utcDay?.toISOString());
  });

  it("the same expression in UTC gives the UTC day (the zone is what decides it)", async () => {
    const utcDay = parseDueDate("today", NEAR_MIDNIGHT_UTC, "UTC");

    const result = await spaceEntrySetField.run(ctxIn({ fieldId: dateFieldId, value: "today" }, "UTC"));

    expect(result).toMatchObject({ status: "succeeded" });
    expect(await storedDate()).toBe(utcDay?.toISOString());
  });

  it("a bad date expression fails the step with a plain reason and writes nothing", async () => {
    const before = await storedDate();

    const result = await spaceEntrySetField.run(ctxIn({ fieldId: dateFieldId, value: "next blursday" }, RIYADH));

    expect(result).toMatchObject({ status: "failed", plainReason: "next blursday is not a date" });
    expect(await storedDate()).toBe(before);
    expect(vi.mocked(publishWorkflowEvents)).not.toHaveBeenCalled();
  });

  it("an absolute ISO date is kept as written, whatever the zone", async () => {
    const result = await spaceEntrySetField.run(ctxIn({ fieldId: dateFieldId, value: "2027-03-04" }, RIYADH));

    expect(result).toMatchObject({ status: "succeeded" });
    expect(await storedDate()).toBe("2027-03-04");
  });
});
