/**
 * A run that finds its owner gone pauses the rule and tells the workspace (spec 080, T103; fix round 30c, M8).
 * Runs against the test database.
 *
 * - The rule is paused with owner_left, the workspace's owners and admins get one `workflow.owner_left` notice each,
 *   and `workflow:updated` is published for the workflow once.
 * - A second attempt finds the rule paused and tells no one again.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import {
  getActionModule,
  registerActionModule,
  unregisterActionModule,
  type ActionModule,
} from "../actions/registry.js";
import { runRule, type RunRuleJob } from "../runner.js";
import type { RunLease } from "../run-lease.js";

const { publish } = vi.hoisted(() => ({ publish: vi.fn() }));

vi.mock("../../../services/workflow/socket-emit.js", () => ({ publishWorkflowUpdated: publish }));

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const ACTION_TYPE = "task.set_status";

function fakeModule(): ActionModule {
  return {
    type: ACTION_TYPE,
    authority: async () => ({ allowed: true }),
    plan: async () => ({ status: "skipped" }),
    run: async () => ({ status: "succeeded" }),
  };
}

let displacedAction: ActionModule | undefined;

/** An in-memory lease with the runner's contract: one holder per run. */
function memoryLease(): RunLease {
  const holders = new Map<string, string>();
  return {
    async acquire(runId, token) {
      if (holders.has(runId)) return "busy";
      holders.set(runId, token);
      return "acquired";
    },
    async renew(runId, token) {
      return holders.get(runId) === token;
    },
    async release(runId, token) {
      if (holders.get(runId) !== token) return false;
      holders.delete(runId);
      return true;
    },
  };
}

describe("fix round 30c (M8): the run-time owner-left pause tells the workspace", () => {
  let world: TwoWorkspaceWorld;
  let workspaceId: string;
  let adminId: string;
  let departedId: string;
  let workflowId: string;
  let ruleId: string;

  beforeEach(async () => {
    publish.mockClear();
    // The real dispatcher delivers only on channels that exist as rows; the test database has none.
    await prisma.communicationChannel.upsert({
      where: { key: "in_app" },
      create: { key: "in_app", name: "In-app", isEnabled: true },
      update: { isEnabled: true },
    });
    world = await seedTwoWorkspaces();
    workspaceId = world.a.workspace.id;
    adminId = world.a.owner.id;
    displacedAction = getActionModule(ACTION_TYPE);
    unregisterActionModule(ACTION_TYPE);
    registerActionModule(fakeModule());

    // The workflow belongs to someone who is not a member of the workspace any more.
    const departed = await prisma.user.create({
      data: { clerkId: `c_${sfx()}`, email: `departed-${sfx()}@local`, name: "Departed" },
    });
    departedId = departed.id;
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: `Hand-over ${sfx()}`, createdById: adminId, ownerId: departedId, isActive: true },
    });
    workflowId = workflow.id;
    const steps: Prisma.InputJsonObject[] = [
      { id: "s1", kind: "action", type: ACTION_TYPE, config: { status: "done" }, stopOnError: false },
    ];
    const rule = await prisma.workflowRule.create({
      data: {
        workflowId,
        trigger: { type: "task.created", config: {} },
        triggerType: "task.created",
        conditions: { match: "all", items: [] },
        steps,
        layout: {},
        isActive: true,
        runOnWorkflowChanges: false,
        schemaVersion: 2,
      },
    });
    ruleId = rule.id;
  });

  afterEach(() => {
    unregisterActionModule(ACTION_TYPE);
    if (displacedAction !== undefined) registerActionModule(displacedAction);
    displacedAction = undefined;
  });

  function jobFor(eventId: string): RunRuleJob {
    return {
      ruleId,
      eventId,
      event: {
        eventId,
        type: "task.created",
        workspaceId,
        projectId: null,
        actorId: adminId,
        item: { kind: "task", id: "no-such-task" },
        data: {},
      },
    };
  }

  it("pauses the rule with owner_left, notifies the owners and admins once, and publishes workflow:updated once", async () => {
    const result = await runRule(prisma, jobFor(`evt-${sfx()}`), { lease: memoryLease(), now: () => new Date() });

    expect(result).toEqual({ skipped: "owner left" });
    expect((await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } })).pausedReason).toBe("owner_left");

    const notified = await prisma.notification.findMany({
      where: { type: "workflow.owner_left", userId: { in: [adminId, departedId] } },
      select: { userId: true },
    });
    expect(notified.map((row) => row.userId)).toEqual([adminId]);

    const publishedForWorkflow = publish.mock.calls.filter((call) => call[1] === workflowId);
    expect(publishedForWorkflow).toEqual([[workspaceId, workflowId]]);
  });

  it("a second attempt finds the rule paused and tells no one again", async () => {
    await runRule(prisma, jobFor(`evt-${sfx()}`), { lease: memoryLease(), now: () => new Date() });
    const before = await prisma.notification.count({ where: { type: "workflow.owner_left", userId: adminId } });

    const again = await runRule(prisma, jobFor(`evt-${sfx()}`), { lease: memoryLease(), now: () => new Date() });

    expect(again).toEqual({ skipped: "the rule is paused" });
    expect(await prisma.notification.count({ where: { type: "workflow.owner_left", userId: adminId } })).toBe(before);
    expect(publish.mock.calls.filter((call) => call[1] === workflowId)).toHaveLength(1);
  });
});
