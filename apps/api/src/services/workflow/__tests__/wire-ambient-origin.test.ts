/**
 * The ambient chain origin of app wires (spec 080, M2, item 5, fix round 24c). A wire's change is published
 * under the wire's origin one level deeper than the event that started it, so a wire that feeds its own
 * trigger stops at the depth limit. Runs against the test database; the queue is a fake that records jobs.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import {
  MAX_CHAIN_DEPTH,
  WIRE_JOB_NAME,
  publishWorkflowEvents,
  runWithAmbientOrigin,
  type BulkJob,
  type WorkflowEvent,
} from "../events.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

let world: TwoWorkspaceWorld;
let projectId: string;
let taskId: string;
let wireId: string;
let added: BulkJob[];
const queue = {
  addBulk: async (jobs: BulkJob[]) => {
    added.push(...jobs);
    return jobs;
  },
};

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  added = [];
  const workspaceId = world.b.workspace.id;
  const project = await prisma.project.create({
    data: { workspaceId, name: "Loop project", slug: `loop-${sfx()}` },
  });
  projectId = project.id;
  const task = await prisma.task.create({
    data: { projectId, workspaceId, title: "Seed", status: "todo", creatorId: world.b.owner.id },
  });
  taskId = task.id;
  const app = await prisma.app.create({
    data: { workspaceId, slug: `loop-app-${sfx()}`, name: "Loop app", color: "#7C6FF7", createdById: world.b.owner.id },
  });
  // A self-feeding wire: a task created in the project makes another task there.
  const wire = await prisma.appWire.create({
    data: {
      appId: app.id,
      sourceEvent: "task.created",
      targetAction: "task.create",
      actionConfig: { projectId, title: "Child" },
    },
  });
  wireId = wire.id;
});

/** A task.created event in the project, the kind the self-feeding wire listens for. */
function taskCreated(): WorkflowEvent {
  return {
    eventId: `ev-${sfx()}`,
    type: "task.created",
    workspaceId: world.b.workspace.id,
    projectId,
    actorId: world.b.owner.id,
    item: { kind: "task", id: taskId },
    data: {},
  } as WorkflowEvent;
}

/** The depth a wire job carries, or undefined for a job that is not a wire's. */
function wireDepth(job: BulkJob): number | undefined {
  return job.name === WIRE_JOB_NAME ? job.data.depth : undefined;
}

/** Publishes one change under an ambient origin at `depth`, as a wire's executor does. */
function publishAt(depth: number) {
  return runWithAmbientOrigin(
    { workflowId: `wire:${wireId}`, ruleId: wireId, runId: `wire:${wireId}`, chain: [], depth },
    () => publishWorkflowEvents(prisma, [taskCreated()], undefined, { queue }),
  );
}

describe("M2 / item 5: a wire's change chains under the ambient origin", () => {
  it("a change made under an origin at depth 4 queues the wire one level deeper (5)", async () => {
    const result = await publishAt(4);

    expect(result.enqueued).toBe(1);
    expect(added.map(wireDepth)).toEqual([5]);
  });

  it("at the depth limit the wire is not queued, and the stop is recorded against it", async () => {
    const result = await publishAt(MAX_CHAIN_DEPTH);

    expect(result.enqueued).toBe(0);
    expect(result.chainStopped).toEqual([{ ruleId: wireId, reason: "depth" }]);
    expect(added).toEqual([]);
  });

  it("a self-feeding wire keeps queuing one more generation until the depth limit stops it", async () => {
    // Each generation's wire job carries the depth it was queued at; the next generation's change is made
    // under that job's origin. The count of queued jobs per generation must stop at the limit.
    const queuedPerGeneration: number[] = [];
    for (let depth = 0; depth <= MAX_CHAIN_DEPTH; depth++) {
      const before = added.length;
      await publishAt(depth);
      queuedPerGeneration.push(added.length - before);
    }

    expect(queuedPerGeneration).toEqual([1, 1, 1, 1, 1, 0]);
  });

  it("with no ambient origin, the change is top-level and its wire job starts at depth 0", async () => {
    await publishWorkflowEvents(prisma, [taskCreated()], undefined, { queue });

    expect(added.map(wireDepth)).toEqual([0]);
  });

  // TODO (fix round 24c, not done): the worker path. The ambient origin is read inside publishWorkflowEvents, so
  // asserting the depth of the events a wire's action publishes needs the real executor and the real queue,
  // which this file does not run; the worker test's mocks prevent it.
  it.todo("events published by a wire's executed action carry the wire's origin one level deeper");
});
