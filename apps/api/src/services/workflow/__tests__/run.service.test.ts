/**
 * Run records (spec 080, T025, R12). Runs against the test database.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { RunStatus } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import {
  INPUT_LIMIT_BYTES,
  finishRun,
  findStaleRunningRuns,
  getRunByEvent,
  readSteps,
  recordConditionResults,
  recordStep,
  startRun,
  trimmedEventInput,
  type StoredStep,
} from "../run.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

function step(stepId: string, status: workflowV2.StepResultStatus = "succeeded"): StoredStep {
  const at = new Date().toISOString();
  return {
    stepId,
    kind: "action",
    type: "task.set_status",
    status,
    plainReason: status === "failed" ? "Refused" : null,
    details: null,
    outputs: {},
    stopOnError: false,
    attempt: 1,
    startedAt: at,
    finishedAt: at,
  };
}

describe("T025: run records", () => {
  let world: TwoWorkspaceWorld;
  let workflowId: string;
  let ruleId: string;
  const causeWorkflowId = "cause-workflow-id";

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    const workflow = await prisma.workflow.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: "Run record workflow",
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
        schemaVersion: 2,
      },
    });
    ruleId = rule.id;
  });

  function eventFor(data: Record<string, unknown> = {}): workflowV2.WorkflowEvent {
    return {
      eventId: `evt-${sfx()}`,
      type: "task.created",
      workspaceId: world.b.workspace.id,
      actorId: world.b.owner.id,
      item: { kind: "task", id: "task-1" },
      data,
    };
  }

  it("startRun writes the event, the item, the actor, the cause and the definition hash", async () => {
    const event = eventFor();
    const { run, created } = await startRun(prisma, {
      ruleId,
      workflowId,
      eventId: event.eventId,
      event,
      definitionHash: "abc123",
      causedByWorkflowId: causeWorkflowId,
      startedAt: new Date(),
    });

    expect(created).toBe(true);
    expect(run).toMatchObject({
      ruleId,
      workflowId,
      eventId: event.eventId,
      eventType: "task.created",
      itemKind: "task",
      itemId: "task-1",
      actorId: world.b.owner.id,
      causedByWorkflowId: causeWorkflowId,
      definitionHash: "abc123",
      status: "RUNNING",
    });
  });

  it("startRun for the same (rule, event) returns the run that exists", async () => {
    const event = eventFor();
    const first = await startRun(prisma, {
      ruleId, workflowId, eventId: event.eventId, event, definitionHash: "h", causedByWorkflowId: null, startedAt: new Date(),
    });
    const second = await startRun(prisma, {
      ruleId, workflowId, eventId: event.eventId, event, definitionHash: "h", causedByWorkflowId: null, startedAt: new Date(),
    });

    expect(second.created).toBe(false);
    expect(second.run.id).toBe(first.run.id);
    expect(await getRunByEvent(prisma, ruleId, event.eventId)).toMatchObject({ id: first.run.id });
  });

  it("getRunByEvent returns null for an event with no run", async () => {
    expect(await getRunByEvent(prisma, ruleId, "never-happened")).toBeNull();
  });

  it("recordStep appends a step, and replaces one recorded under the same id", async () => {
    const event = eventFor();
    const { run } = await startRun(prisma, {
      ruleId, workflowId, eventId: event.eventId, event, definitionHash: "h", causedByWorkflowId: null, startedAt: new Date(),
    });

    await recordStep(prisma, run.id, step("a"));
    await recordStep(prisma, run.id, step("b"));
    await recordStep(prisma, run.id, step("a", "failed"));

    const stored = readSteps((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).steps);
    expect(stored.map((item) => [item.stepId, item.status])).toEqual([
      ["a", "failed"],
      ["b", "succeeded"],
    ]);
  });

  it("two writers recording steps on one run at once keep both entries (point 1)", async () => {
    const event = eventFor();
    const { run } = await startRun(prisma, {
      ruleId, workflowId, eventId: event.eventId, event, definitionHash: "h", causedByWorkflowId: null, startedAt: new Date(),
    });

    await Promise.all([
      recordStep(prisma, run.id, step("left")),
      recordStep(prisma, run.id, step("right")),
    ]);

    const stored = readSteps((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).steps);
    expect(stored.map((item) => item.stepId).sort()).toEqual(["left", "right"]);
  });

  it("recordConditionResults stores the results of each condition", async () => {
    const event = eventFor();
    const { run } = await startRun(prisma, {
      ruleId, workflowId, eventId: event.eventId, event, definitionHash: "h", causedByWorkflowId: null, startedAt: new Date(),
    });

    await recordConditionResults(prisma, run.id, [
      { conditionId: "c1", field: "task.status", op: "is", expected: "done", actual: "todo", passed: false },
    ]);

    const stored = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(stored.conditionResults).toMatchObject([{ conditionId: "c1", passed: false, actual: "todo" }]);
  });

  it("finishRun writes the status once, and counts the run on the workflow once", async () => {
    const event = eventFor();
    const { run } = await startRun(prisma, {
      ruleId, workflowId, eventId: event.eventId, event, definitionHash: "h", causedByWorkflowId: null, startedAt: new Date(),
    });
    const before = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    const finishedAt = new Date();

    const firstEnd = await finishRun(prisma, run.id, { status: "SUCCESS", finishedAt, durationMs: 12 });
    const secondEnd = await finishRun(prisma, run.id, { status: "FAILED", finishedAt, durationMs: 99, error: "late" });

    expect(firstEnd).toBe(true);
    expect(secondEnd).toBe(false);
    const stored = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(stored).toMatchObject({ status: "SUCCESS", durationMs: 12, error: null });
    expect(stored.completedAt).not.toBeNull();

    const after = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    expect(after.runCount).toBe(before.runCount + 1);
    expect(after.lastRunAt?.getTime()).toBe(finishedAt.getTime());
  });

  it("finishRun does not move runCount or lastRunAt for a run that did not act (ruling 5)", async () => {
    const before = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });

    for (const status of ["NOT_MATCHED", "PAUSED_PLAN", "CANCELLED"] as const) {
      const event = eventFor();
      const { run } = await startRun(prisma, {
        ruleId, workflowId, eventId: event.eventId, event, definitionHash: "h", causedByWorkflowId: null, startedAt: new Date(),
      });
      const ended = await finishRun(prisma, run.id, { status, finishedAt: new Date(), durationMs: 3 });
      expect(ended, status).toBe(true);
      expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe(status);
    }

    const after = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    expect(after.runCount).toBe(before.runCount);
    expect(after.lastRunAt).toEqual(before.lastRunAt);
  });

  it("finishRun counts a PARTIAL or FAILED run as acted", async () => {
    const before = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    for (const status of ["PARTIAL", "FAILED"] as const) {
      const event = eventFor();
      const { run } = await startRun(prisma, {
        ruleId, workflowId, eventId: event.eventId, event, definitionHash: "h", causedByWorkflowId: null, startedAt: new Date(),
      });
      await finishRun(prisma, run.id, { status, finishedAt: new Date(), durationMs: 3 });
    }
    const after = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    expect(after.runCount).toBe(before.runCount + 2);
  });

  it("trimmedEventInput keeps a small event whole", () => {
    const event = eventFor({ title: "small" });
    expect(trimmedEventInput(event)).toMatchObject({ eventId: event.eventId, data: { title: "small" } });
  });

  it("trimmedEventInput keeps a large event within 16 KiB and marks it truncated", () => {
    const event = eventFor({ body: "x".repeat(300 * 1024) });
    const input = trimmedEventInput(event);

    expect(Buffer.byteLength(JSON.stringify(input), "utf8")).toBeLessThanOrEqual(INPUT_LIMIT_BYTES);
    expect(input).toMatchObject({ eventId: event.eventId, truncated: true });
  });

  it("the smallest trimmed input form is within 16 KiB, however large the event", () => {
    // Long field ids, a long item id and a long event id, past every fallback step.
    const event = eventFor({ body: "z".repeat(300 * 1024) });
    const huge: workflowV2.WorkflowEvent = {
      ...event,
      eventId: "e".repeat(2_000),
      item: { kind: "task", id: "i".repeat(2_000) },
      changed: Array.from({ length: 500 }, (_, index) => `field-${index}-${"n".repeat(1_000)}`),
      before: { title: "b".repeat(100 * 1024) },
      after: { title: "a".repeat(100 * 1024) },
    };

    const input = trimmedEventInput(huge);

    expect(Buffer.byteLength(JSON.stringify(input), "utf8")).toBeLessThanOrEqual(INPUT_LIMIT_BYTES);
    expect(input).toMatchObject({ truncated: true });
  });

  it("a stored large run input is within 16 KiB", async () => {
    const event = eventFor({ body: "y".repeat(200 * 1024) });
    const { run } = await startRun(prisma, {
      ruleId, workflowId, eventId: event.eventId, event, definitionHash: "h", causedByWorkflowId: null, startedAt: new Date(),
    });
    const stored = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(Buffer.byteLength(JSON.stringify(stored.input), "utf8")).toBeLessThanOrEqual(INPUT_LIMIT_BYTES);
  });

  it("readSteps drops entries that do not read as a step", () => {
    const valid = { stepId: "ok", kind: "action", type: "task.set_status", status: "succeeded", outputs: {} };
    const broken = { stepId: "bad", kind: "action", type: "task.set_status", status: "exploded" };
    expect(readSteps([valid, broken, "junk", null]).map((item) => item.stepId)).toEqual(["ok"]);
    expect(readSteps(null)).toEqual([]);
  });

  describe("findStaleRunningRuns (delta 06c point 3)", () => {
    const MINUTES = 60 * 1000;

    async function runStartedAgo(minutes: number, patch: { status?: RunStatus; resumeAt?: Date } = {}) {
      const event = eventFor();
      const now = new Date();
      const { run } = await startRun(prisma, {
        ruleId,
        workflowId,
        eventId: event.eventId,
        event,
        definitionHash: "h",
        causedByWorkflowId: null,
        startedAt: new Date(now.getTime() - minutes * MINUTES),
      });
      if (patch.status !== undefined || patch.resumeAt !== undefined) {
        await prisma.workflowRun.update({
          where: { id: run.id },
          data: {
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.resumeAt !== undefined ? { resumeAt: patch.resumeAt } : {}),
          },
        });
      }
      return { run, event };
    }

    it("returns a RUNNING run older than 15 minutes, with the data a re-enqueue needs", async () => {
      const { run, event } = await runStartedAgo(20);

      const stale = await findStaleRunningRuns(prisma);

      expect(stale).toEqual([
        {
          runId: run.id,
          ruleId,
          workflowId,
          eventId: event.eventId,
          event: expect.objectContaining({ eventId: event.eventId, type: "task.created", item: event.item }),
          origin: null,
        },
      ]);
    });

    it("leaves out a RUNNING run started less than 15 minutes ago", async () => {
      await runStartedAgo(5);

      expect(await findStaleRunningRuns(prisma)).toEqual([]);
    });

    it("leaves out an old run that has ended", async () => {
      await runStartedAgo(30, { status: "SUCCESS" });

      expect(await findStaleRunningRuns(prisma)).toEqual([]);
    });

    it("leaves out an old run that is waiting on a resume time", async () => {
      await runStartedAgo(30, { resumeAt: new Date(Date.now() + 60 * MINUTES) });

      expect(await findStaleRunningRuns(prisma)).toEqual([]);
    });
  });
});
