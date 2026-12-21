/**
 * The stale sweep of the schedule tick, for runs whose rule was deleted (fix round 17b, item 8). A run
 * that has been RUNNING for a while, and whose rule no longer exists, is cancelled with the reason the
 * app writes for that case. A recent one is left to its job. Runs against the test database; the tick
 * is driven with a fixed clock and a queue that records nothing.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../routes/__tests__/authz-harness.js";
import { RULE_DELETED } from "../../services/workflow/run-reasons.js";
import type { WorkflowQueue } from "../../services/workflow/events.js";
import { runScheduleTick } from "../workflow-schedule.worker.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

const quietQueue: WorkflowQueue = { addBulk: async (batch) => batch };

/** A run of a rule of workspace B, then the rule deleted: the run keeps its row with no rule id. */
async function seedRunOfDeletedRule(startedAt: Date): Promise<string> {
  const world = await seedTwoWorkspaces();
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: `Stale ${sfx()}`,
      createdById: world.b.owner.id,
      ownerId: world.b.owner.id,
      isActive: true,
    },
  });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      trigger: { type: "task.created", config: {} },
      triggerType: "task.created",
      conditions: { match: "all", items: [] },
      schemaVersion: 2,
    },
  });
  const run = await prisma.workflowRun.create({
    data: {
      workflowId: workflow.id,
      ruleId: rule.id,
      eventId: `evt-${sfx()}`,
      eventType: "task.created",
      status: "RUNNING",
      startedAt,
    },
  });
  await prisma.workflowRule.delete({ where: { id: rule.id } });
  const after = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } });
  expect(after.ruleId).toBeNull();
  return run.id;
}

describe("stale RUNNING runs of a deleted rule (fix round 17b, item 8)", () => {
  it("a stale run whose rule was deleted is cancelled with the rule-deleted reason", async () => {
    const now = new Date();
    const runId = await seedRunOfDeletedRule(new Date(now.getTime() - 2 * HOUR_MS));

    await runScheduleTick(prisma, { now, queue: quietQueue, state: { scannedAt: new Map() } });

    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(RULE_DELETED);
    expect(row.completedAt).not.toBeNull();
  });

  it("a recent run of a deleted rule is left to its job", async () => {
    const now = new Date();
    const runId = await seedRunOfDeletedRule(new Date(now.getTime() - MINUTE_MS));

    await runScheduleTick(prisma, { now, queue: quietQueue, state: { scannedAt: new Map() } });

    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("RUNNING");
  });
});
