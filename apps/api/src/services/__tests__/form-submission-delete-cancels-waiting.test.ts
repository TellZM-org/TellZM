/**
 * Spec 080, M9: deleting a form submission cancels the WAITING runs of that submission at once, with the item-deleted
 * reason. The delete is real; the run is seeded the way a wait step leaves it.
 *
 * The cancel is wrapped so one test can make it throw: the delete must still succeed.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const fail = vi.hoisted(() => ({ next: false }));

vi.mock("../workflow/waiting-runs.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../workflow/waiting-runs.js")>();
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

import { prisma } from "../../__tests__/setup.js";
import { deleteSubmission } from "../form.service.js";
import { cancelWaitingRuns } from "../workflow/waiting-runs.js";
import { ITEM_DELETED } from "../workflow/run-reasons.js";

const EMPTY = {} as Prisma.InputJsonValue;
const sfx = () => Math.random().toString(36).slice(2, 10);

type Fx = { formId: string; workflowId: string; ruleId: string; userId: string };

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: { clerkId: `c_${sfx()}`, email: `s${sfx()}@local`, name: "S", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${sfx()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${sfx()}`, companyId: company.id, updatedAt: new Date() },
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "submissions", createdById: user.id, updatedAt: new Date() },
  });
  const publicToken = `tok-${sfx()}`;
  const form = await prisma.form.create({
    data: {
      workspaceId: ws.id,
      slug: `form-${sfx()}`,
      name: "Intake",
      status: "published",
      tableId: table.id,
      fields: [] as Prisma.InputJsonValue,
      fieldMappings: [] as Prisma.InputJsonValue,
      publicToken,
      publicEnabled: true,
      createdById: user.id,
    },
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
  return { formId: form.id, workflowId: workflow.id, ruleId: rule.id, userId: user.id };
}

async function submissionOf(fx: Fx): Promise<string> {
  const sub = await prisma.formSubmission.create({
    data: { formId: fx.formId, values: EMPTY, targetType: "form", targetId: fx.formId, status: "pending" },
  });
  return sub.id;
}

/** A run waiting on one item, as the runner leaves it at a wait step. */
async function waitingRun(fx: Fx, itemKind: string, itemId: string): Promise<string> {
  const run = await prisma.workflowRun.create({
    data: {
      workflowId: fx.workflowId,
      ruleId: fx.ruleId,
      status: "WAITING",
      eventId: `evt-${sfx()}`,
      eventType: "form.submitted",
      itemKind,
      itemId,
      resumeAt: new Date(Date.now() + 3_600_000),
      stepPointer: "w",
    },
  });
  return run.id;
}

describe("deleteSubmission cancels waiting runs of the submission (spec 080, M9)", () => {
  beforeEach(() => {
    fail.next = false;
    vi.mocked(cancelWaitingRuns).mockClear();
  });

  it("cancels a run waiting on the deleted submission with the item-deleted reason", async () => {
    const fx = await seed();
    const submissionId = await submissionOf(fx);
    const runId = await waitingRun(fx, "submission", submissionId);

    const result = await deleteSubmission(prisma, fx.formId, submissionId);

    expect(result).toMatchObject({ data: { deleted: true } });
    expect(cancelWaitingRuns).toHaveBeenCalledTimes(1);
    // The client is compared by identity: a deep compare of PrismaClient recurses without end.
    expect(vi.mocked(cancelWaitingRuns).mock.calls[0]?.[0]).toBe(prisma);
    expect(vi.mocked(cancelWaitingRuns).mock.calls[0]?.slice(1, 3)).toEqual([{ itemKind: "submission", itemId: submissionId }, ITEM_DELETED]);
    const gone = await prisma.formSubmission.findUnique({ where: { id: submissionId } });
    expect(gone).toBeNull();
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(ITEM_DELETED);
    expect(row.resumeAt).toBeNull();
  });

  it("a failing cancel does not fail the delete: the submission is still removed", async () => {
    const fx = await seed();
    const submissionId = await submissionOf(fx);
    const runId = await waitingRun(fx, "submission", submissionId);
    fail.next = true;

    const result = await deleteSubmission(prisma, fx.formId, submissionId);

    expect(result).toMatchObject({ data: { deleted: true } });
    const gone = await prisma.formSubmission.findUnique({ where: { id: submissionId } });
    expect(gone).toBeNull();
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("WAITING");
  });
});
