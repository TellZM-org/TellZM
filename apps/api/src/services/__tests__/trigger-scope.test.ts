import { describe, it, expect, beforeEach, vi } from "vitest";
import { workflowV2 } from "@axon/shared-types";

// The queue is the observable effect — a matched rule is an enqueued job.
vi.mock("../../lib/queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/queues.js")>()),
  workflowRulesQueue: { addBulk: vi.fn() },
}));

import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { publishWorkflowEvents, type WorkflowQueue } from "../workflow/events.js";

/**
 * A space_entry rule names a spaceId (the trigger's config requires one). The publisher fires it
 * only for an event of that space. Without this scope the id was stored and ignored, and every
 * scoped rule fired for every space in the workspace — the opposite of what naming a space means.
 */

type WorkflowEvent = workflowV2.WorkflowEvent;
type Jobs = Parameters<WorkflowQueue["addBulk"]>[0];

const sfx = (): string => Math.random().toString(36).slice(2, 9);

/** A fake queue that records the bulk jobs it is given. */
function fakeQueue() {
  const addBulk = vi.fn(async (_jobs: Jobs): Promise<undefined> => undefined);
  return { queue: { addBulk }, addBulk };
}

async function seedRule(world: TwoWorkspaceWorld, spaceId: string): Promise<void> {
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: "WF",
      isActive: true,
      createdById: world.b.owner.id,
      ownerId: world.b.owner.id,
    },
  });
  await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      trigger: { type: "space_entry.created", config: { spaceId } },
      triggerType: "space_entry.created",
      conditions: { match: "all", items: [] },
      steps: [],
      layout: {},
      isActive: true,
      runOnWorkflowChanges: false,
      schemaVersion: 2,
    },
  });
}

function entryEvent(world: TwoWorkspaceWorld, type: "space_entry.created" | "space_entry.status_changed", spaceId: string): WorkflowEvent {
  return {
    eventId: `ev-${sfx()}`,
    type,
    workspaceId: world.b.workspace.id,
    projectId: null,
    actorId: world.b.owner.id,
    item: { kind: "entry", id: `entry-${sfx()}` },
    data: { spaceId },
  };
}

describe("space trigger scoping", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("a rule scoped to a space fires for that space", async () => {
    await seedRule(world, "space_a");
    const { queue, addBulk } = fakeQueue();
    const result = await publishWorkflowEvents(prisma, [entryEvent(world, "space_entry.created", "space_a")], undefined, { queue });
    expect(result.enqueued).toBe(1);
    expect(addBulk).toHaveBeenCalledTimes(1);
  });

  it("a rule scoped to a space does NOT fire for a different space", async () => {
    await seedRule(world, "space_a");
    const { queue, addBulk } = fakeQueue();
    const result = await publishWorkflowEvents(prisma, [entryEvent(world, "space_entry.created", "space_b")], undefined, { queue });
    expect(result.enqueued).toBe(0);
    expect(addBulk).not.toHaveBeenCalled();
  });

  it("a rule for a different event does not fire", async () => {
    await seedRule(world, "space_a");
    const { queue, addBulk } = fakeQueue();
    const result = await publishWorkflowEvents(prisma, [entryEvent(world, "space_entry.status_changed", "space_a")], undefined, { queue });
    expect(result.enqueued).toBe(0);
    expect(addBulk).not.toHaveBeenCalled();
  });
});
