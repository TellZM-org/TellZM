// Live-DB tests for the AppWire matching (feature 056-app-builder), now done by the workflow
// event publisher (spec 080 T078). Verifies:
//   - a wire runs for an event of its type whose source component names the event's primitive
//   - the job runs as the app's creator, under a deterministic job id
//   - disabled wires and wires of deleted apps do not run; another workspace's wires do not run
//   - a run of a single rule (onlyRuleId) runs no wire
//   - a chained change stops a wire at the depth limit
// The queue is injected through `deps`, and the queues module is mocked so no Redis connection opens.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { workflowJobId } from "../../../lib/workflow/job-ids.js";
import {
  publishWorkflowEvents,
  MAX_CHAIN_DEPTH,
  WIRE_JOB_NAME,
  type EventOrigin,
  type WorkflowQueue,
} from "../../workflow/events.js";
import { workflowV2 } from "@axon/shared-types";

vi.mock("../../../lib/queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/queues.js")>()),
  workflowRulesQueue: { addBulk: vi.fn() },
}));
vi.mock("../../../lib/instrument.js", () => ({ reportError: vi.fn() }));

type WorkflowEvent = workflowV2.WorkflowEvent;
type Jobs = Parameters<WorkflowQueue["addBulk"]>[0];

const sfx = (): string => Math.random().toString(36).slice(2, 9);

/** A fake queue that records the bulk jobs it is given. */
function fakeQueue() {
  const addBulk = vi.fn(async (_jobs: Jobs): Promise<undefined> => undefined);
  return { queue: { addBulk }, addBulk };
}

/** The wire jobs in the bulk calls, across every call. */
function wireJobs(addBulk: ReturnType<typeof fakeQueue>["addBulk"]): Jobs {
  return addBulk.mock.calls.flatMap(([jobs]) => jobs).filter((job) => job.name === WIRE_JOB_NAME);
}

async function makeApp(workspaceId: string, createdById: string, deleted = false) {
  return prisma.app.create({
    data: {
      workspaceId,
      slug: `wire-${sfx()}`,
      name: "[wire-engine-test] app",
      color: "#7C6FF7",
      createdById,
      deletedAt: deleted ? new Date() : null,
    },
  });
}

async function makeFormComponent(appId: string, primitiveId: string) {
  return prisma.appComponent.create({
    data: { appId, kind: "FORM", primitiveId, label: "test form" },
  });
}

async function makeWire(
  appId: string,
  opts: { sourceComponentId?: string | null; enabled?: boolean } = {},
) {
  return prisma.appWire.create({
    data: {
      appId,
      sourceComponentId: opts.sourceComponentId ?? null,
      sourceEvent: "form.submitted",
      targetAction: "task.set_priority",
      actionConfig: { priority: "HIGH" },
      enabled: opts.enabled ?? true,
    },
  });
}

/** A form.submitted event, as the form service publishes it, for `formId` in workspace b. */
function formEvent(world: TwoWorkspaceWorld, formId: string): WorkflowEvent {
  return {
    eventId: `ev-${sfx()}`,
    type: "form.submitted",
    workspaceId: world.b.workspace.id,
    projectId: null,
    actorId: world.b.owner.id,
    item: { kind: "submission", id: `sub-${sfx()}` },
    data: {
      formId,
      formName: "Leads",
      submissionId: "sub-1",
      resultRecordId: "rec-1",
      values: { title: "Hello" },
    },
  };
}

const origin = (over: Partial<EventOrigin> = {}): EventOrigin => ({
  workflowId: "wf-other",
  ruleId: "rule-other",
  runId: "run-1",
  chain: ["wf-other"],
  depth: 1,
  ...over,
});

describe("publishWorkflowEvents — app wire matching (T078)", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a wire whose source form differs from the event's form does not run", async () => {
    const app = await makeApp(world.b.workspace.id, world.b.owner.id);
    const component = await makeFormComponent(app.id, "form-x");
    await makeWire(app.id, { sourceComponentId: component.id });
    const { queue, addBulk } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [formEvent(world, "form-y")], undefined, { queue });

    expect(result.enqueued).toBe(0);
    expect(wireJobs(addBulk)).toHaveLength(0);
  });

  it("a matching wire enqueues a job that runs as the app's creator, under its deterministic id", async () => {
    const app = await makeApp(world.b.workspace.id, world.b.owner.id);
    const component = await makeFormComponent(app.id, "form-x");
    const wire = await makeWire(app.id, { sourceComponentId: component.id });
    const { queue, addBulk } = fakeQueue();
    const event = formEvent(world, "form-x");

    const result = await publishWorkflowEvents(prisma, [event], undefined, { queue });

    expect(result).toEqual({ enqueued: 1, chainStopped: [] });
    const [job] = wireJobs(addBulk);
    expect(job).toBeDefined();
    expect(job?.opts.jobId).toBe(workflowJobId("wire", wire.id, event.eventId));
    // A wire is not retried: its action may create a record, and a retry would create it again.
    expect(job?.opts.attempts).toBe(1);
    expect(job?.data).toMatchObject({
      kind: "app_wire",
      wireId: wire.id,
      appId: app.id,
      workspaceId: world.b.workspace.id,
      actorId: world.b.owner.id,
      triggerEvent: "form.submitted",
      depth: 0,
      chain: [],
    });
    // The payload is the legacy shape the wires were built against: the submitted values at top level.
    expect(job?.data).toHaveProperty("triggerPayload.title", "Hello");
    expect(job?.data).toHaveProperty("triggerPayload.formId", "form-x");
  });

  it("a wire with no source component runs for every event of its type in its workspace", async () => {
    const app = await makeApp(world.b.workspace.id, world.b.owner.id);
    const wire = await makeWire(app.id);
    const { queue, addBulk } = fakeQueue();

    await publishWorkflowEvents(prisma, [formEvent(world, "any-form")], undefined, { queue });

    expect(wireJobs(addBulk).map((job) => job.data)).toEqual([
      expect.objectContaining({ kind: "app_wire", wireId: wire.id }),
    ]);
  });

  it("another workspace's wire does not run", async () => {
    const otherApp = await makeApp(world.a.workspace.id, world.a.owner.id);
    const wire = await makeWire(otherApp.id);
    const { queue, addBulk } = fakeQueue();

    await publishWorkflowEvents(prisma, [formEvent(world, "form-x")], undefined, { queue });

    expect(wireJobs(addBulk).some((job) => (job.data as { wireId?: string }).wireId === wire.id)).toBe(false);
  });

  it("a disabled wire and a wire of a deleted app do not run", async () => {
    const app = await makeApp(world.b.workspace.id, world.b.owner.id);
    const disabled = await makeWire(app.id, { enabled: false });
    const deletedApp = await makeApp(world.b.workspace.id, world.b.owner.id, true);
    const orphan = await makeWire(deletedApp.id);
    const { queue, addBulk } = fakeQueue();

    await publishWorkflowEvents(prisma, [formEvent(world, "form-x")], undefined, { queue });

    const ids = wireJobs(addBulk).map((job) => (job.data as { wireId?: string }).wireId);
    expect(ids).not.toContain(disabled.id);
    expect(ids).not.toContain(orphan.id);
  });

  it("a run of one rule (onlyRuleId) runs no wire", async () => {
    const app = await makeApp(world.b.workspace.id, world.b.owner.id);
    await makeWire(app.id);
    const { queue, addBulk } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [formEvent(world, "form-x")], undefined, {
      queue,
      onlyRuleId: "some-rule",
    });

    expect(result.enqueued).toBe(0);
    expect(wireJobs(addBulk)).toHaveLength(0);
  });

  it("a wire reached through a chain at the depth limit is stopped, and one below it runs at depth + 1", async () => {
    const app = await makeApp(world.b.workspace.id, world.b.owner.id);
    const wire = await makeWire(app.id);
    const { queue, addBulk } = fakeQueue();

    const atLimit = await publishWorkflowEvents(prisma, [formEvent(world, "form-x")], origin({ depth: MAX_CHAIN_DEPTH }), { queue });
    expect(atLimit).toEqual({ enqueued: 0, chainStopped: [{ ruleId: wire.id, reason: "depth" }] });
    expect(wireJobs(addBulk)).toHaveLength(0);

    const below = origin({ depth: 1, chain: ["wf-other"] });
    await publishWorkflowEvents(prisma, [formEvent(world, "form-x")], below, { queue });
    const [job] = wireJobs(addBulk);
    expect(job?.data).toMatchObject({ depth: 2, chain: ["wf-other"] });
  });
});
