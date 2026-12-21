/**
 * The workflow event publisher (spec 080, T021; contracts/events.md). Runs
 * against the test database. The queue is injected through `deps`, and the
 * queues module is mocked so no Redis connection opens.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { reportError } from "../../../lib/instrument.js";
import { workflowJobId } from "../../../lib/workflow/job-ids.js";
import {
  publishWorkflowEvents,
  fitEvent,
  MAX_EVENT_BYTES,
  RUN_JOB_NAME,
  isRunJob,
  type EventOrigin,
  type WorkflowQueue,
} from "../events.js";

vi.mock("../../../lib/queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/queues.js")>()),
  workflowRulesQueue: { addBulk: vi.fn() },
}));
vi.mock("../../../lib/instrument.js", () => ({ reportError: vi.fn() }));

type WorkflowEvent = workflowV2.WorkflowEvent;
type Jobs = Parameters<WorkflowQueue["addBulk"]>[0];

const sfx = (): string => Math.random().toString(36).slice(2, 9);

/** A fake queue that records the bulk jobs it is given. */
function fakeQueue(reject?: Error) {
  const addBulk = vi.fn(async (_jobs: Jobs): Promise<undefined> => {
    if (reject) throw reject;
    return undefined;
  });
  return { queue: { addBulk }, addBulk };
}

async function makeProject(world: TwoWorkspaceWorld, label: string): Promise<{ id: string }> {
  return prisma.project.create({
    data: { workspaceId: world.b.workspace.id, name: `Project ${label}`, slug: `wf-${label}-${sfx()}` },
  });
}

async function makeWorkflow(
  world: TwoWorkspaceWorld,
  opts: { projectId?: string | null; isActive?: boolean } = {},
): Promise<{ id: string }> {
  return prisma.workflow.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: "Workflow under test",
      createdById: world.b.owner.id,
      ownerId: world.b.owner.id,
      projectId: opts.projectId ?? null,
      isActive: opts.isActive ?? true,
    },
  });
}

type RuleOpts = {
  config?: Record<string, string | number>;
  isActive?: boolean;
  pausedReason?: string | null;
  schemaVersion?: number;
  runOnWorkflowChanges?: boolean;
};

async function makeRule(
  workflowId: string,
  triggerType: string,
  opts: RuleOpts = {},
): Promise<{ id: string }> {
  const config: Record<string, string | number> = opts.config ?? {};
  return prisma.workflowRule.create({
    data: {
      workflowId,
      trigger: { type: triggerType, config },
      triggerType,
      conditions: { match: "all", items: [] },
      steps: [],
      layout: {},
      isActive: opts.isActive ?? true,
      pausedReason: opts.pausedReason ?? null,
      schemaVersion: opts.schemaVersion ?? 2,
      runOnWorkflowChanges: opts.runOnWorkflowChanges ?? false,
    },
  });
}

/**
 * A project id for task events in the workspace-wide tests. A task event needs a project (the publisher
 * drops one without); the rules these tests use have no project scope, so any id reaches them.
 */
const ANY_PROJECT = "proj-events";

/** A status change of task t1 from todo to `to`, in `projectId`. */
function statusEvent(
  world: TwoWorkspaceWorld,
  projectId: string | null,
  to = "done",
  over: Partial<WorkflowEvent> = {},
): WorkflowEvent {
  return {
    eventId: `ev-${sfx()}`,
    type: "task.status_changed",
    workspaceId: world.b.workspace.id,
    projectId,
    actorId: world.b.owner.id,
    item: { kind: "task", id: "t1" },
    before: { status: "todo" },
    after: { status: to },
    changed: ["status"],
    data: {},
    ...over,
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

describe("publishWorkflowEvents", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    vi.mocked(reportError).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a workspace with no matching rules makes one query and no enqueue", async () => {
    const wf = await makeWorkflow(world);
    await makeRule(wf.id, "task.created"); // another type: not a candidate
    const findMany = vi.spyOn(prisma.workflowRule, "findMany");
    const { queue, addBulk } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [statusEvent(world, ANY_PROJECT)], undefined, { queue });

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(addBulk).not.toHaveBeenCalled();
    expect(result).toEqual({ enqueued: 0, chainStopped: [] });
  });

  it("enqueues a matching rule under the job id rule_<hash of ruleId and eventId>", async () => {
    const wf = await makeWorkflow(world);
    const rule = await makeRule(wf.id, "task.status_changed", { config: { toStatus: "done" } });
    const { queue, addBulk } = fakeQueue();
    const event = statusEvent(world, ANY_PROJECT, "done", { eventId: "evt-1" });

    const result = await publishWorkflowEvents(prisma, [event], undefined, { queue });

    expect(result).toEqual({ enqueued: 1, chainStopped: [] });
    const jobs = addBulk.mock.calls[0]?.[0] ?? [];
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.name).toBe(RUN_JOB_NAME);
    if (!jobs[0] || !isRunJob(jobs[0])) throw new Error("expected a rule run job");
    expect(jobs[0]?.opts.jobId).toBe(workflowJobId("rule", rule.id, "evt-1"));
    expect(jobs[0]?.data.ruleId).toBe(rule.id);
    expect(jobs[0]?.data.eventId).toBe("evt-1");
    expect(jobs[0]?.data.origin).toBeNull();
    expect(jobs[0]?.data.event.trimmed).toBeUndefined();
  });

  it("a duplicate event id enqueues once", async () => {
    const wf = await makeWorkflow(world);
    await makeRule(wf.id, "task.status_changed");
    const { queue, addBulk } = fakeQueue();
    const event = statusEvent(world, ANY_PROJECT, "done", { eventId: "dup-1" });

    const result = await publishWorkflowEvents(prisma, [event, { ...event }], undefined, { queue });

    expect(result.enqueued).toBe(1);
    expect(addBulk.mock.calls[0]?.[0]).toHaveLength(1);
  });

  it("a project-A workflow ignores a project-B event", async () => {
    const projectA = await makeProject(world, "a");
    const projectB = await makeProject(world, "b");
    const wf = await makeWorkflow(world, { projectId: projectA.id });
    await makeRule(wf.id, "task.status_changed");
    const { queue } = fakeQueue();

    const fromB = await publishWorkflowEvents(prisma, [statusEvent(world, projectB.id)], undefined, { queue });
    const fromA = await publishWorkflowEvents(prisma, [statusEvent(world, projectA.id)], undefined, { queue });

    expect(fromB.enqueued).toBe(0);
    expect(fromA.enqueued).toBe(1);
  });

  it("a rule without a chaining opt-in ignores an event that carries an origin", async () => {
    const wf = await makeWorkflow(world);
    await makeRule(wf.id, "task.status_changed", { runOnWorkflowChanges: false });
    const { queue, addBulk } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [statusEvent(world, ANY_PROJECT)], origin(), { queue });

    expect(result).toEqual({ enqueued: 0, chainStopped: [] });
    expect(addBulk).not.toHaveBeenCalled();
  });

  it("a rule that opted in runs for an origin event, and the job carries the origin", async () => {
    const wf = await makeWorkflow(world);
    const rule = await makeRule(wf.id, "task.status_changed", { runOnWorkflowChanges: true });
    const { queue, addBulk } = fakeQueue();
    const o = origin({ depth: 2 });

    const result = await publishWorkflowEvents(prisma, [statusEvent(world, ANY_PROJECT)], o, { queue });

    expect(result).toEqual({ enqueued: 1, chainStopped: [] });
    expect(addBulk.mock.calls[0]?.[0][0]?.data).toMatchObject({ ruleId: rule.id, origin: o });
  });

  it("depth 5 stops a chained run, and the stop is reported with the rule", async () => {
    const wf = await makeWorkflow(world);
    const rule = await makeRule(wf.id, "task.status_changed", { runOnWorkflowChanges: true });
    const { queue, addBulk } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [statusEvent(world, ANY_PROJECT)], origin({ depth: 5 }), { queue });

    expect(result).toEqual({ enqueued: 0, chainStopped: [{ ruleId: rule.id, reason: "depth" }] });
    expect(addBulk).not.toHaveBeenCalled();
  });

  it("depth 4 still runs, one below the limit", async () => {
    const wf = await makeWorkflow(world);
    await makeRule(wf.id, "task.status_changed", { runOnWorkflowChanges: true });
    const { queue } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [statusEvent(world, ANY_PROJECT)], origin({ depth: 4 }), { queue });

    expect(result.enqueued).toBe(1);
  });

  it("a rule whose workflow is already in the chain is stopped as a loop", async () => {
    const wf = await makeWorkflow(world);
    const rule = await makeRule(wf.id, "task.status_changed", { runOnWorkflowChanges: true });
    const { queue } = fakeQueue();

    const result = await publishWorkflowEvents(
      prisma,
      [statusEvent(world, ANY_PROJECT)],
      origin({ workflowId: wf.id, chain: [wf.id], depth: 1 }),
      { queue },
    );

    expect(result).toEqual({ enqueued: 0, chainStopped: [{ ruleId: rule.id, reason: "loop" }] });
  });

  it("a filter mismatch (toStatus) is not enqueued", async () => {
    const wf = await makeWorkflow(world);
    await makeRule(wf.id, "task.status_changed", { config: { toStatus: "in_review" } });
    const { queue, addBulk } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [statusEvent(world, ANY_PROJECT, "done")], undefined, { queue });

    expect(result.enqueued).toBe(0);
    expect(addBulk).not.toHaveBeenCalled();
  });

  it("a rule whose stored config does not parse is skipped", async () => {
    const wf = await makeWorkflow(world);
    await makeRule(wf.id, "task.status_changed", { config: { toStatus: 5 } });
    const { queue } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [statusEvent(world, ANY_PROJECT)], undefined, { queue });

    expect(result.enqueued).toBe(0);
  });

  it("a paused rule, a schemaVersion-1 rule and an inactive workflow are skipped; a normal rule still runs", async () => {
    const live = await makeWorkflow(world);
    const inactive = await makeWorkflow(world, { isActive: false });
    await makeRule(live.id, "task.status_changed", { pausedReason: "failures" });
    await makeRule(live.id, "task.status_changed", { schemaVersion: 1 });
    await makeRule(inactive.id, "task.status_changed");
    const normal = await makeRule(live.id, "task.status_changed");
    const { queue, addBulk } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [statusEvent(world, ANY_PROJECT, "done", { eventId: "only" })], undefined, { queue });

    expect(result.enqueued).toBe(1);
    expect(addBulk.mock.calls[0]?.[0][0]?.opts.jobId).toBe(workflowJobId("rule", normal.id, "only"));
  });

  it("a thrown enqueue error is reported with the batch and not rethrown", async () => {
    const wf = await makeWorkflow(world);
    await makeRule(wf.id, "task.status_changed");
    const { queue } = fakeQueue(new Error("redis down"));
    const event = statusEvent(world, ANY_PROJECT);

    const result = await publishWorkflowEvents(prisma, [event], undefined, { queue });

    expect(result).toEqual({ enqueued: 0, chainStopped: [], error: true });
    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toMatchObject({
      tags: { area: "workflow-publish" },
      extra: { workspaceId: world.b.workspace.id, types: ["task.status_changed"], count: 1 },
    });
  });

  it("a rule with an unparseable config is skipped and reported once per lookup", async () => {
    const wf = await makeWorkflow(world);
    await makeRule(wf.id, "task.status_changed", { config: { toStatus: 5 } });
    const { queue, addBulk } = fakeQueue();

    const result = await publishWorkflowEvents(
      prisma,
      [statusEvent(world, ANY_PROJECT, "done", { eventId: "u-1" }), statusEvent(world, ANY_PROJECT, "done", { eventId: "u-2" })],
      undefined,
      { queue },
    );

    expect(result).toEqual({ enqueued: 0, chainStopped: [] });
    expect(addBulk).not.toHaveBeenCalled();
    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toMatchObject({
      tags: { area: "workflow-publish", reason: "unparseable-config" },
    });
  });

  it("parses a rule's config once for a batch of 5 events, then matches each event without parsing", async () => {
    const wf = await makeWorkflow(world);
    const rule = await makeRule(wf.id, "task.status_changed", { config: { toStatus: "done" } });
    const schema = workflowV2.TRIGGERS["task.status_changed"].configSchema;
    const parse = vi.spyOn(schema, "safeParse");
    const { queue, addBulk } = fakeQueue();
    const events = [1, 2, 3, 4, 5].map((n) => statusEvent(world, ANY_PROJECT, "done", { eventId: `five-${n}` }));

    const result = await publishWorkflowEvents(prisma, events, undefined, { queue });

    expect(parse).toHaveBeenCalledTimes(1);
    expect(result.enqueued).toBe(5);
    const jobIds = (addBulk.mock.calls[0]?.[0] ?? []).map((job) => job.opts.jobId);
    expect(jobIds).toEqual(events.map((e) => workflowJobId("rule", rule.id, e.eventId)));
  });

  it("a rule whose filter throws is reported alone; another rule in the batch still enqueues", async () => {
    const wf = await makeWorkflow(world);
    const broken = await makeRule(wf.id, "task.status_changed", { config: { toStatus: "done" } });
    const good = await makeRule(wf.id, "task.priority_changed");
    const filterThrows = vi
      .spyOn(workflowV2.TRIGGERS["task.status_changed"], "matchesParsed")
      .mockImplementation(() => {
        throw new Error("filter broke");
      });
    const { queue, addBulk } = fakeQueue();
    const statusEvt = statusEvent(world, ANY_PROJECT, "done", { eventId: "iso-status" });
    const priorityEvt: WorkflowEvent = {
      eventId: "iso-priority",
      type: "task.priority_changed",
      workspaceId: world.b.workspace.id,
      projectId: ANY_PROJECT,
      actorId: null,
      item: { kind: "task", id: "t1" },
      after: { priority: "HIGH" },
      data: {},
    };

    const result = await publishWorkflowEvents(prisma, [statusEvt, priorityEvt], undefined, { queue });

    expect(filterThrows).toHaveBeenCalled();
    // A rule whose filter threw is an error for the caller, even though the other rule enqueued.
    expect(result).toEqual({ enqueued: 1, chainStopped: [], error: true });
    const jobs = addBulk.mock.calls[0]?.[0] ?? [];
    expect(jobs.map((j) => j.opts.jobId)).toEqual([workflowJobId("rule", good.id, "iso-priority")]);
    expect(jobs.some((j) => j.opts.jobId.includes(broken.id))).toBe(false);
    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toMatchObject({
      tags: { area: "workflow-publish", reason: "rule-match" },
      extra: { ruleId: broken.id, eventId: "iso-status" },
    });
  });

  it("a task or project event with no project is not published, and is reported once for the call", async () => {
    const wf = await makeWorkflow(world);
    await makeRule(wf.id, "task.status_changed", { config: { toStatus: "done" } });
    const { queue, addBulk } = fakeQueue();
    const noProject = statusEvent(world, null, "done", { eventId: "no-project-1" });
    const noProjectToo = statusEvent(world, null, "done", { eventId: "no-project-2" });

    const result = await publishWorkflowEvents(prisma, [noProject, noProjectToo], undefined, { queue });

    // Nothing reaches the rule, so a missing project can never widen reach to the workspace's rules.
    expect(result).toEqual({ enqueued: 0, chainStopped: [] });
    expect(addBulk).not.toHaveBeenCalled();
    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toMatchObject({
      tags: { area: "workflow-publish", reason: "missing-project" },
      extra: { eventIds: ["no-project-1", "no-project-2"] },
    });
  });

  it("an empty batch returns at once, with no query", async () => {
    const findMany = vi.spyOn(prisma.workflowRule, "findMany");
    const { queue, addBulk } = fakeQueue();

    const result = await publishWorkflowEvents(prisma, [], undefined, { queue });

    expect(result).toEqual({ enqueued: 0, chainStopped: [] });
    expect(findMany).not.toHaveBeenCalled();
    expect(addBulk).not.toHaveBeenCalled();
  });
});

describe("fitEvent", () => {
  const base: WorkflowEvent = {
    eventId: "big-1",
    type: "webhook.received",
    workspaceId: "ws",
    actorId: null,
    item: { kind: "webhook", id: "ep1" },
    data: {},
  };

  it("returns a small event unchanged, without the trimmed flag", () => {
    const event: WorkflowEvent = { ...base, data: { small: "x" } };
    expect(fitEvent(event)).toBe(event);
  });

  it("drops the largest data key first and marks the event trimmed", () => {
    const event: WorkflowEvent = { ...base, data: { big: "x".repeat(MAX_EVENT_BYTES + 1000), small: "y" } };

    const fitted = fitEvent(event);

    expect(fitted.trimmed).toBe(true);
    expect(Object.keys(fitted.data)).toEqual(["small"]);
    expect(Buffer.byteLength(JSON.stringify(fitted), "utf8")).toBeLessThanOrEqual(MAX_EVENT_BYTES);
  });

  it("drops the before and after states when the data alone cannot make it fit", () => {
    const event: WorkflowEvent = {
      ...base,
      before: { body: "x".repeat(MAX_EVENT_BYTES) },
      after: { body: "y".repeat(MAX_EVENT_BYTES) },
      data: {},
    };

    const fitted = fitEvent(event);

    expect(fitted.trimmed).toBe(true);
    expect(fitted.before).toBeUndefined();
    expect(fitted.after).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(fitted), "utf8")).toBeLessThanOrEqual(MAX_EVENT_BYTES);
  });
});
