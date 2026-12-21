// Filter-dispatch integration test for the event bus. Uses a hand-rolled
// Prisma mock + stubbed BullMQ queue so we don't need Redis at test time.
// Validates that emitEvent only enqueues for subscriptions whose filter
// tree matches the event payload.

import { describe, expect, it, vi, beforeEach } from "vitest";

const addedJobs: Array<{ endpointId: string; payload: { event: string; data: unknown } }> = [];

vi.mock("../../../lib/queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/queues.js")>()),
  outboundEventsQueue: {
    add: vi.fn(async (_name: string, jobData: { endpointId: string; payload: { event: string; data: unknown } }) => {
      addedJobs.push({ endpointId: jobData.endpointId, payload: jobData.payload });
    }),
  },
}));

import { emitEvent } from "../event-bus.js";

beforeEach(() => {
  addedJobs.length = 0;
});

function fakePrisma(
  endpoints: Array<{ id: string; subscriptionFilters: unknown; createdById?: string }>,
  activeMembers: string[] = [],
) {
  return {
    workspaceMember: {
      findMany: vi.fn(async ({ where }: { where: { userId: { in: string[] } } }) =>
        activeMembers.filter((id) => where.userId.in.includes(id)).map((userId) => ({ userId })),
      ),
    },
    webhookEndpoint: {
      findMany: vi.fn(async () => endpoints),
    },
    // The T067 demo-sandbox guard reads the workspace; "not a sandbox" here.
    workspace: {
      findUnique: vi.fn(async () => null),
    },
  } as never;
}

describe("emitEvent dispatch", () => {
  it("delivers when no filter is set", async () => {
    const prisma = fakePrisma([{ id: "ep1", subscriptionFilters: null }]);
    await emitEvent(prisma, "ws-1", "task.created", { id: "t-1" });
    expect(addedJobs).toHaveLength(1);
    expect(addedJobs[0]!.endpointId).toBe("ep1");
  });

  it("does not deliver for somebody who is no active member any more", async () => {
    const prisma = fakePrisma(
      [
        { id: "of a member", subscriptionFilters: null, createdById: "u-here" },
        { id: "of somebody removed", subscriptionFilters: null, createdById: "u-gone" },
      ],
      ["u-here"],
    );
    await emitEvent(prisma, "ws-1", "task.created", { id: "t-1" });
    expect(addedJobs.map(({ endpointId }) => endpointId)).toEqual(["of a member"]);
  });

  it("delivers only to subscriptions whose filter matches", async () => {
    const prisma = fakePrisma([
      { id: "ep1", subscriptionFilters: { field: "projectId", op: "=", value: "p-1" } },
      { id: "ep2", subscriptionFilters: { field: "projectId", op: "=", value: "p-999" } },
    ]);
    await emitEvent(prisma, "ws-1", "task.created", { id: "t-1", projectId: "p-1" });
    expect(addedJobs).toHaveLength(1);
    expect(addedJobs[0]!.endpointId).toBe("ep1");
  });

  it("delivers to all matching subscriptions", async () => {
    const prisma = fakePrisma([
      { id: "ep1", subscriptionFilters: null },
      { id: "ep2", subscriptionFilters: { field: "projectId", op: "=", value: "p-1" } },
    ]);
    await emitEvent(prisma, "ws-1", "task.created", { id: "t-1", projectId: "p-1" });
    expect(addedJobs).toHaveLength(2);
  });

  it("skips when nested AND/OR fails", async () => {
    const prisma = fakePrisma([
      {
        id: "ep1",
        subscriptionFilters: {
          combinator: "AND",
          conditions: [
            { field: "projectId", op: "in", value: ["p-1", "p-2"] },
            { field: "status", op: "=", value: "done" },
          ],
        },
      },
    ]);
    await emitEvent(prisma, "ws-1", "task.updated", { id: "t-1", projectId: "p-1", status: "todo" });
    expect(addedJobs).toHaveLength(0);
  });

  it("returns silently and does not throw on internal errors", async () => {
    const prisma = {
      webhookEndpoint: {
        findMany: vi.fn(async () => {
          throw new Error("db boom");
        }),
      },
    } as never;
    await expect(emitEvent(prisma, "ws-1", "task.created", {})).resolves.toBeUndefined();
  });
});
