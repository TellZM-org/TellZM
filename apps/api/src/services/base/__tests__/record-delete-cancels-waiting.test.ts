/**
 * Spec 080, M9: deleting a record, or a space entry (the spaces route deletes entries through the same function), cancels
 * the WAITING runs of that item at once, with the item-deleted reason. The delete itself is real; the runs are seeded the
 * way a wait step leaves them.
 *
 * The cancel is wrapped so one test can make it throw: the delete must still succeed.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const fail = vi.hoisted(() => ({ next: false }));

vi.mock("../../workflow/waiting-runs.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../workflow/waiting-runs.js")>();
  return {
    ...actual,
    cancelWaitingRuns: vi.fn(async (...args: Parameters<typeof actual.cancelWaitingRuns>) => {
      if (fail.next) {
        fail.next = false;
        throw new Error("database unavailable");
      }
      return actual.cancelWaitingRuns(...args);
    }),
  };
});

import { prisma } from "../../../__tests__/setup.js";
import { deleteRecord } from "../base-record.service.js";
import { cancelWaitingRuns } from "../../workflow/waiting-runs.js";
import { ITEM_DELETED } from "../../workflow/run-reasons.js";

const EMPTY = {} as Prisma.InputJsonValue;
const sfx = () => Math.random().toString(36).slice(2, 10);

type Fx = { userId: string; tableId: string; recordId: string; workflowId: string; ruleId: string };

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: { clerkId: `c_${sfx()}`, email: `r${sfx()}@local`, name: "R", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${sfx()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${sfx()}`, companyId: company.id, updatedAt: new Date() },
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "Records", createdById: user.id, updatedAt: new Date() },
  });
  const record = await prisma.baseRecord.create({
    data: { tableId: table.id, values: EMPTY, createdById: user.id },
  });
  const workflow = await prisma.workflow.create({
    data: { workspaceId: ws.id, name: `wf-${sfx()}`, createdById: user.id, ownerId: user.id, isActive: true },
  });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      trigger: { type: "task.created", config: {} },
      triggerType: "task.created",
      conditions: { match: "all", items: [] },
      steps: [],
      layout: {},
      isActive: true,
      runOnWorkflowChanges: false,
      schemaVersion: 2,
    },
  });
  return { userId: user.id, tableId: table.id, recordId: record.id, workflowId: workflow.id, ruleId: rule.id };
}

/** A run waiting on one item, as the runner leaves it at a wait step. */
async function waitingRun(fx: Fx, itemKind: string, itemId: string): Promise<string> {
  const run = await prisma.workflowRun.create({
    data: {
      workflowId: fx.workflowId,
      ruleId: fx.ruleId,
      status: "WAITING",
      eventId: `evt-${sfx()}`,
      eventType: "task.created",
      itemKind,
      itemId,
      resumeAt: new Date(Date.now() + 3_600_000),
      stepPointer: "w",
    },
  });
  return run.id;
}

describe("deleteRecord cancels waiting runs of the item (spec 080, M9)", () => {
  beforeEach(() => {
    fail.next = false;
    vi.mocked(cancelWaitingRuns).mockClear();
  });

  it("cancels a run waiting on the deleted record with the item-deleted reason", async () => {
    const fx = await seed();
    const runId = await waitingRun(fx, "record", fx.recordId);

    const result = await deleteRecord(prisma, fx.recordId);

    expect(result).toMatchObject({ data: { recordId: fx.recordId } });
    expect(cancelWaitingRuns).toHaveBeenCalledTimes(1);
    // The client is compared by identity: a deep compare of PrismaClient recurses without end.
    expect(vi.mocked(cancelWaitingRuns).mock.calls[0]?.[0]).toBe(prisma);
    expect(vi.mocked(cancelWaitingRuns).mock.calls[0]?.slice(1, 3)).toEqual([{ itemKind: { in: ["record", "entry"] }, itemId: fx.recordId }, ITEM_DELETED]);
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(ITEM_DELETED);
    expect(row.resumeAt).toBeNull();
  });

  it("cancels a run waiting on a deleted space entry, which is also a base record", async () => {
    const fx = await seed();
    const runId = await waitingRun(fx, "entry", fx.recordId);

    const result = await deleteRecord(prisma, fx.recordId);

    expect(result).toMatchObject({ data: { recordId: fx.recordId } });
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(ITEM_DELETED);
  });

  it("leaves a waiting run of another record alone", async () => {
    const fx = await seed();
    const other = await prisma.baseRecord.create({
      data: { tableId: fx.tableId, values: EMPTY, createdById: fx.userId },
    });
    const otherRunId = await waitingRun(fx, "record", other.id);

    await deleteRecord(prisma, fx.recordId);

    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: otherRunId } });
    expect(row.status).toBe("WAITING");
  });

  it("a failing cancel does not fail the delete: the record is still soft-deleted", async () => {
    const fx = await seed();
    const runId = await waitingRun(fx, "record", fx.recordId);
    fail.next = true;

    const result = await deleteRecord(prisma, fx.recordId);

    expect(result).toMatchObject({ data: { recordId: fx.recordId } });
    const record = await prisma.baseRecord.findUniqueOrThrow({ where: { id: fx.recordId } });
    expect(record.deletedAt).not.toBeNull();
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("WAITING");
  });
});
