/**
 * Spec 080, M9: soft-deleting a page cancels the WAITING runs of that page at once, with the item-deleted reason,
 * descendants included (they are soft-deleted in the same write). The delete is real; the run is seeded the way a
 * wait step leaves it.
 *
 * The cancel is wrapped so one test can make it throw: the delete must still succeed.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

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
import { deletePage } from "../page.service.js";
import { cancelWaitingRuns } from "../../workflow/waiting-runs.js";
import { ITEM_DELETED } from "../../workflow/run-reasons.js";

const sfx = () => Math.random().toString(36).slice(2, 10);

type Fx = { workspaceId: string; ownerId: string; workflowId: string; ruleId: string };

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: { clerkId: `c_${sfx()}`, email: `p${sfx()}@local`, name: "P", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${sfx()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${sfx()}`, companyId: company.id, updatedAt: new Date() },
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
  return { workspaceId: ws.id, ownerId: user.id, workflowId: workflow.id, ruleId: rule.id };
}

async function pageOf(fx: Fx, parentId?: string): Promise<string> {
  const page = await prisma.page.create({
    data: { workspaceId: fx.workspaceId, ownerId: fx.ownerId, title: "Page", status: "draft", parentPageId: parentId ?? null },
  });
  return page.id;
}

/** A run waiting on one item, as the runner leaves it at a wait step. */
async function waitingRun(fx: Fx, itemKind: string, itemId: string): Promise<string> {
  const run = await prisma.workflowRun.create({
    data: {
      workflowId: fx.workflowId,
      ruleId: fx.ruleId,
      status: "WAITING",
      eventId: `evt-${sfx()}`,
      eventType: "page.updated",
      itemKind,
      itemId,
      resumeAt: new Date(Date.now() + 3_600_000),
      stepPointer: "w",
    },
  });
  return run.id;
}

describe("deletePage cancels waiting runs of the page (spec 080, M9)", () => {
  beforeEach(() => {
    fail.next = false;
    vi.mocked(cancelWaitingRuns).mockClear();
  });

  it("cancels a run waiting on the deleted page with the item-deleted reason", async () => {
    const fx = await seed();
    const pageId = await pageOf(fx);
    const runId = await waitingRun(fx, "page", pageId);

    const result = await deletePage(prisma, pageId, fx.ownerId);

    expect(result).toMatchObject({ data: { deleted: true } });
    expect(cancelWaitingRuns).toHaveBeenCalledTimes(1);
    // The client is compared by identity: a deep compare of PrismaClient recurses without end.
    expect(vi.mocked(cancelWaitingRuns).mock.calls[0]?.[0]).toBe(prisma);
    expect(vi.mocked(cancelWaitingRuns).mock.calls[0]?.slice(1, 3)).toEqual([{ itemKind: "page", itemId: { in: [pageId] } }, ITEM_DELETED]);
    const page = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
    expect(page.deletedAt).not.toBeNull();
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(ITEM_DELETED);
    expect(row.resumeAt).toBeNull();
  });

  it("a run waiting on a child page is cancelled when the parent is deleted with it", async () => {
    const fx = await seed();
    const parentId = await pageOf(fx);
    const childId = await pageOf(fx, parentId);
    const runId = await waitingRun(fx, "page", childId);

    const result = await deletePage(prisma, parentId, fx.ownerId);

    expect(result).toMatchObject({ data: { deleted: true } });
    const child = await prisma.page.findUniqueOrThrow({ where: { id: childId } });
    expect(child.deletedAt).not.toBeNull();
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(ITEM_DELETED);
  });

  it("a run waiting on another page is left waiting", async () => {
    const fx = await seed();
    const pageId = await pageOf(fx);
    const otherId = await pageOf(fx);
    const otherRunId = await waitingRun(fx, "page", otherId);

    await deletePage(prisma, pageId, fx.ownerId);

    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: otherRunId } });
    expect(row.status).toBe("WAITING");
  });

  it("a failing cancel does not fail the delete: the page is still removed", async () => {
    const fx = await seed();
    const pageId = await pageOf(fx);
    const runId = await waitingRun(fx, "page", pageId);
    fail.next = true;

    const result = await deletePage(prisma, pageId, fx.ownerId);

    expect(result).toMatchObject({ data: { deleted: true } });
    const page = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
    expect(page.deletedAt).not.toBeNull();
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("WAITING");
  });
});
