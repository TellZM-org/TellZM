/**
 * Old-shape workflow jobs get a per-job event id (ruling 6). Runs against the test
 * database. The rule is schemaVersion 2 with no steps, so a run that reaches the runner
 * is recorded as a run row, and its event id shows which job made it.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { runWorkflowRuleJob } from "../workflow-rule.worker.js";

describe("ruling 6: old-shape jobs get an event id per BullMQ job", () => {
  let world: TwoWorkspaceWorld;
  let ruleId: string;
  let workflowId: string;

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    const workflow = await prisma.workflow.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: "Legacy job workflow",
        createdById: world.b.owner.id,
        ownerId: world.b.owner.id,
      },
    });
    workflowId = workflow.id;
    const rule = await prisma.workflowRule.create({
      data: {
        workflowId,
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
    ruleId = rule.id;
  });

  function legacyJob(): Parameters<typeof runWorkflowRuleJob>[1] {
    return {
      kind: "workflow",
      ruleId,
      workflowId,
      workspaceId: world.b.workspace.id,
      actorId: world.b.owner.id,
      triggerEvent: "task.created",
      triggerPayload: {},
      depth: 0,
    };
  }

  it("two jobs for the same rule make two runs, each keyed by its job id", async () => {
    await runWorkflowRuleJob(prisma, legacyJob(), "job-a");
    await runWorkflowRuleJob(prisma, legacyJob(), "job-b");

    const runs = await prisma.workflowRun.findMany({ where: { ruleId }, orderBy: { startedAt: "asc" } });
    expect(runs.map((run) => run.eventId).sort()).toEqual([
      `legacy:${ruleId}:job-a`,
      `legacy:${ruleId}:job-b`,
    ]);
  });

  it("a retry of the same job reuses its own run, not another job's", async () => {
    const first = await runWorkflowRuleJob(prisma, legacyJob(), "job-a");
    const retry = await runWorkflowRuleJob(prisma, legacyJob(), "job-a");

    expect(first).toMatchObject({ reused: false });
    expect(retry).toMatchObject({ reused: true });
    expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(1);
  });
});
