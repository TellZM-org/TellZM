/**
 * POST /workflows/:workflowId/test with a picked item (spec 080, fix round 17c):
 *
 * - the trigger's own filter reads the item's current state when the request has no sample `after`
 *   (task.completed on a done task matches; on an open task it does not, with the filter reason);
 * - a status change's "from" part, with no sample `before`, is left out and the answer says so;
 * - a picked webhook endpoint is visible to an admin or owner only; any other editor gets the same
 *   NOT_FOUND an item of another workspace gets.
 */
import type { Priority } from "@prisma/client";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import workflowsRoute from "../workflows.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { grantCapability, seedTwoWorkspaces, buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, workflowsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

type Envelope = { success: boolean; data?: unknown; error?: { code: string; message: string } };

const FILTER_MISMATCH = "This item does not match the trigger's settings";
const FROM_NOT_CHECKED = "The 'from' status was not checked";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

async function seedProject(workspaceId: string) {
  return prisma.project.create({ data: { workspaceId, name: "Filter", slug: `flt-${sfx()}` } });
}

async function seedTask(projectId: string, workspaceId: string, creatorId: string, status: string, priority: Priority) {
  return prisma.task.create({
    data: { projectId, workspaceId, title: "Filter task", status, priority, creatorId },
  });
}

async function seedWorkflow(world: TwoWorkspaceWorld, projectId: string | null) {
  return prisma.workflow.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: "Filter workflow",
      projectId,
      createdById: world.a.owner.id,
      ownerId: world.a.owner.id,
    },
  });
}

/** A draft with one trigger: a task.set_status step, so a would-run answer has a step to plan. */
function draftOn(trigger: { type: string; config: Record<string, unknown> }) {
  return {
    trigger,
    conditions: { match: "all", items: [] },
    steps: [{ id: "s1", kind: "action", type: "task.set_status", config: { status: "done" }, stopOnError: true }],
    layout: { s1: { x: 40, y: 40 } },
    isActive: false,
    runOnWorkflowChanges: false,
  };
}

function parse(body: string): Envelope {
  return JSON.parse(body) as Envelope;
}

type Result = { wouldRun: boolean; reason?: string };

describe("the dry run's filter on a picked item", () => {
  it("task.completed on a done task would run", async () => {
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    const task = await seedTask(project.id, world.a.workspace.id, world.a.owner.id, "done", "MEDIUM");
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: { rule: draftOn({ type: "task.completed", config: {} }), item: { kind: "task", id: task.id } },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    const data = parse(res.body).data as Result;
    expect(data.wouldRun).toBe(true);
  });

  it("task.completed on an open task does not run, and says why", async () => {
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    const task = await seedTask(project.id, world.a.workspace.id, world.a.owner.id, "todo", "MEDIUM");
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: { rule: draftOn({ type: "task.completed", config: {} }), item: { kind: "task", id: task.id } },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    const data = parse(res.body).data as Result;
    expect(data.wouldRun).toBe(false);
    expect(data.reason).toBe(FILTER_MISMATCH);
  });

  it("status changed to done with a from filter, on a done task with no sample before: runs, and notes the from part", async () => {
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    const task = await seedTask(project.id, world.a.workspace.id, world.a.owner.id, "done", "MEDIUM");
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: {
        rule: draftOn({ type: "task.status_changed", config: { fromStatus: "todo", toStatus: "done" } }),
        item: { kind: "task", id: task.id },
      },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    const data = parse(res.body).data as Result;
    expect(data.wouldRun).toBe(true);
    expect(data.reason).toContain(FROM_NOT_CHECKED);
  });

  it("status changed with a sample before is checked in full: no note", async () => {
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    const task = await seedTask(project.id, world.a.workspace.id, world.a.owner.id, "done", "MEDIUM");
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: {
        rule: draftOn({ type: "task.status_changed", config: { fromStatus: "todo", toStatus: "done" } }),
        item: { kind: "task", id: task.id },
        sample: { before: { status: "todo" } },
      },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    const data = parse(res.body).data as Result;
    expect(data.wouldRun).toBe(true);
    expect(data.reason).toBeUndefined();
  });

  it("priority changed to HIGH on a HIGH task would run", async () => {
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    const task = await seedTask(project.id, world.a.workspace.id, world.a.owner.id, "todo", "HIGH");
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: {
        rule: draftOn({ type: "task.priority_changed", config: { toPriority: "HIGH" } }),
        item: { kind: "task", id: task.id },
      },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    const data = parse(res.body).data as Result;
    expect(data.wouldRun).toBe(true);
  });
});

describe("a picked webhook endpoint is visible to an admin or owner only", () => {
  async function seedEndpoint(world: TwoWorkspaceWorld): Promise<string> {
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `Endpoint ${sfx()}`,
        secret: `dry-run-secret-${sfx()}-0123456789`,
        events: ["inbound"],
        isInbound: true,
        isActive: true,
        requireSignature: true,
      },
    });
    return endpoint.id;
  }

  it("a non-admin editor is refused with the not-found answer, and an owner passes the check", async () => {
    const world = await seedTwoWorkspaces();
    const endpointId = await seedEndpoint(world);
    const workflow = await seedWorkflow(world, null);
    const rule = draftOn({ type: "webhook.received", config: { endpointId } });
    const payload = { rule, item: { kind: "webhook", id: endpointId } };

    // A non-admin editor: a member who may manage workflows (the default Member role may not).
    await grantCapability(world.a.workspace.id, world.a.member.id, "manage_workflows");
    setActingUser(world.a.member);
    const refused = await app.inject({ method: "POST", url: `/workflows/${workflow.id}/test`, payload });
    expect(refused.statusCode).toBe(404);
    expect(parse(refused.body).error?.message).toBe("The item was not found in this workspace");

    setActingUser(world.a.owner);
    const allowed = await app.inject({ method: "POST", url: `/workflows/${workflow.id}/test`, payload });
    expect(allowed.statusCode).toBe(200);
  });
});

/** A space with its table, a primary field and one entry, as the space routes make them. */
async function seedSpace(workspaceId: string, createdById: string) {
  const table = await prisma.baseTable.create({ data: { workspaceId, name: `Space ${sfx()}`, createdById } });
  const field = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: {}, position: 0, isPrimary: true },
  });
  const space = await prisma.space.create({
    data: { workspaceId, tableId: table.id, name: `Space ${sfx()}`, slug: `sp-${sfx()}`, createdById },
  });
  const entry = await prisma.baseRecord.create({ data: { tableId: table.id, values: {}, createdById } });
  return { spaceId: space.id, entryId: entry.id, fieldId: field.id };
}

/** A form on its own table, with one submission of it. */
async function seedFormSubmission(workspaceId: string, createdById: string) {
  const table = await prisma.baseTable.create({ data: { workspaceId, name: `Form ${sfx()}`, createdById } });
  const form = await prisma.form.create({
    data: {
      workspaceId,
      slug: `f-${sfx()}`,
      name: "Intake",
      status: "published",
      tableId: table.id,
      fields: [],
      fieldMappings: [],
      createdById,
    },
  });
  const submission = await prisma.formSubmission.create({
    data: { formId: form.id, values: {}, targetType: "record", targetId: `t-${sfx()}` },
  });
  return { formId: form.id, submissionId: submission.id };
}

describe("a picked item's event carries the keys its producer publishes (fix round 17d)", () => {
  it("a picked entry of space S matches a status rule on S", async () => {
    const world = await seedTwoWorkspaces();
    const workflow = await seedWorkflow(world, null);
    const space = await seedSpace(world.a.workspace.id, world.a.owner.id);
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: {
        rule: { ...draftOn({ type: "space_entry.status_changed", config: { spaceId: space.spaceId } }), steps: [] },
        item: { kind: "entry", id: space.entryId },
      },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    expect((parse(res.body).data as Result).wouldRun).toBe(true);
  });

  it("a picked entry of another space does not match a rule on S, and says why", async () => {
    const world = await seedTwoWorkspaces();
    const workflow = await seedWorkflow(world, null);
    const spaceS = await seedSpace(world.a.workspace.id, world.a.owner.id);
    const spaceOther = await seedSpace(world.a.workspace.id, world.a.owner.id);
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: {
        rule: { ...draftOn({ type: "space_entry.status_changed", config: { spaceId: spaceS.spaceId } }), steps: [] },
        item: { kind: "entry", id: spaceOther.entryId },
      },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    const data = parse(res.body).data as Result;
    expect(data.wouldRun).toBe(false);
    expect(data.reason).toBe(FILTER_MISMATCH);
  });

  it("a picked submission matches form.submitted on its form", async () => {
    const world = await seedTwoWorkspaces();
    const workflow = await seedWorkflow(world, null);
    const form = await seedFormSubmission(world.a.workspace.id, world.a.owner.id);
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: {
        rule: { ...draftOn({ type: "form.submitted", config: { formId: form.formId } }), steps: [] },
        item: { kind: "submission", id: form.submissionId },
      },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    expect((parse(res.body).data as Result).wouldRun).toBe(true);
  });

  it("a picked submission does not match form.submitted on another form", async () => {
    const world = await seedTwoWorkspaces();
    const workflow = await seedWorkflow(world, null);
    const mine = await seedFormSubmission(world.a.workspace.id, world.a.owner.id);
    const other = await seedFormSubmission(world.a.workspace.id, world.a.owner.id);
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: {
        rule: { ...draftOn({ type: "form.submitted", config: { formId: other.formId } }), steps: [] },
        item: { kind: "submission", id: mine.submissionId },
      },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    const data = parse(res.body).data as Result;
    expect(data.wouldRun).toBe(false);
    expect(data.reason).toBe(FILTER_MISMATCH);
  });
});
