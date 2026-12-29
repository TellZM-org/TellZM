/**
 * POST /workflows/:workflowId/test (spec 080, T065, R16): the dry run of an unsaved rule.
 *
 * - a draft that would complete a checklist-blocked task answers would_fail with the reason, and
 *   nothing in the database changes (no task edit, no run row, no activity entry);
 * - an item of another workspace is NOT_FOUND, with no leak;
 * - a draft the save would refuse is a 400 VALIDATION_ERROR naming its rule (the save's shape);
 * - a member without manage_workflows is refused with 403.
 */
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import workflowsRoute from "../workflows.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, workflowsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

type Envelope = { success: boolean; data?: unknown; error?: { code: string; message: string; details?: unknown } };

function parse(body: string): Envelope {
  return JSON.parse(body) as Envelope;
}

const sfx = (): string => Math.random().toString(36).slice(2, 9);

/** A project of `workspaceId`: the workflows here are scoped to it, so a status step has a project to check against. */
async function seedProject(workspaceId: string) {
  return prisma.project.create({ data: { workspaceId, name: "Dry run", slug: `dry-${sfx()}` } });
}

/** A task in `projectId` (of `workspaceId`), created by `creatorId`; with an open mandatory checklist item when asked. */
async function seedTask(
  projectId: string,
  workspaceId: string,
  creatorId: string,
  status: string,
  checklist: boolean,
) {
  const task = await prisma.task.create({
    data: { projectId, workspaceId, title: "Dry run task", status, priority: "MEDIUM", creatorId },
  });
  if (checklist) {
    await prisma.checklistItem.create({ data: { taskId: task.id, title: "Sign off", mandatory: true, isCompleted: false } });
  }
  return task;
}

/** A draft that sets the status of a task to done when a task is created. */
const draft = () => ({
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps: [{ id: "s1", kind: "action", type: "task.set_status", config: { status: "done" }, stopOnError: true }],
  layout: { s1: { x: 40, y: 40 } },
  isActive: false,
  runOnWorkflowChanges: false,
});

/** A workflow of workspace A, scoped to `projectId`. */
async function seedWorkflow(world: TwoWorkspaceWorld, projectId: string) {
  return prisma.workflow.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: "Dry run workflow",
      projectId,
      createdById: world.a.owner.id,
      ownerId: world.a.owner.id,
    },
  });
}

function taskQueries(taskId: string, workflowId: string) {
  return {
    task: () => prisma.task.findUniqueOrThrow({ where: { id: taskId } }),
    checklist: () => prisma.checklistItem.findMany({ where: { taskId }, orderBy: { id: "asc" } }),
    activity: () => prisma.activityLog.count({ where: { taskId } }),
    runs: () => prisma.workflowRun.count({ where: { workflowId } }),
  };
}

describe("POST /workflows/:workflowId/test", () => {
  it("would_fail with the checklist reason for a task the draft would complete, and writes nothing", async () => {
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    const task = await seedTask(project.id, world.a.workspace.id, world.a.owner.id, "in_progress", true);
    setActingUser(world.a.owner);
    const snap = await snapshotRows(taskQueries(task.id, workflow.id));

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: { rule: draft(), item: { kind: "task", id: task.id } },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    const data = parse(res.body).data as {
      wouldRun: boolean;
      steps: { stepId: string; status: string; plainReason?: string }[];
    };
    if (!data.wouldRun) throw new Error("an empty condition list matches, so the rule would run");
    const step = data.steps[0];
    if (step?.status !== "would_fail") throw new Error(`expected would_fail, got ${JSON.stringify(data.steps)}`);
    if (step.plainReason !== "Required checklist items are not done") {
      throw new Error(`expected the checklist reason, got ${step.plainReason}`);
    }
    await expectUnchanged(snap);
  });

  it("answers 404 with no leak for an item of another workspace, and writes nothing", async () => {
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    const foreignProject = await seedProject(world.b.workspace.id);
    const foreign = await seedTask(foreignProject.id, world.b.workspace.id, world.b.owner.id, "todo", false);
    setActingUser(world.a.owner);
    const snap = await snapshotRows(taskQueries(foreign.id, workflow.id));

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: { rule: draft(), item: { kind: "task", id: foreign.id } },
    });

    expectRefused(res);
    expectNoLeak(res, world.secret, [foreign.id]);
    await expectUnchanged(snap);
  });

  it("a form answer outside the reach of the right is NOT_FOUND, one within it is tested (spec 088)", async () => {
    const world = await seedTwoWorkspaces();
    const workspaceId = world.a.workspace.id;
    const workflow = await seedWorkflow(world, (await seedProject(workspaceId)).id);
    const table = await prisma.baseTable.create({ data: { workspaceId, name: "Answers", createdById: world.a.owner.id } });
    const { member } = world.a;
    const role = await prisma.workspaceRole.create({
      data: { workspaceId, name: `Own ${sfx()}`, capabilities: { view_projects: "workspace", manage_workflows: true, manage_form_submissions: "own" } },
    });
    await prisma.workspaceMember.updateMany({ where: { workspaceId, userId: member.id }, data: { roleId: role.id } });
    const answerTo = async (createdById: string) => {
      const form = await prisma.form.create({
        data: { workspaceId, name: "Form", slug: `form-${sfx()}`, tableId: table.id, fields: [], fieldMappings: {}, createdById },
      });
      const answer = await prisma.formSubmission.create({ data: { formId: form.id, values: {}, targetType: "none", targetId: "" } });
      setActingUser(member);
      const rule = { ...draft(), trigger: { type: "form.submitted", config: { formId: form.id } }, steps: [] };
      return app.inject({
        method: "POST",
        url: `/workflows/${workflow.id}/test`,
        payload: { rule, item: { kind: "submission", id: answer.id } },
      });
    };
    const [foreign, own] = [await answerTo(world.a.owner.id), await answerTo(member.id)];
    expect(foreign.statusCode, foreign.body).toBe(404);
    expect(own.statusCode, own.body).not.toBe(404);
  });

  it("answers 400 VALIDATION_ERROR naming the rule when the draft is one the save would refuse", async () => {
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: { rule: { ...draft(), trigger: { type: "no.such.trigger", config: {} } } },
    });

    if (res.statusCode !== 400) throw new Error(`expected 400, got ${res.statusCode} ${res.body}`);
    const body = parse(res.body);
    if (body.error?.code !== "VALIDATION_ERROR") throw new Error(`expected VALIDATION_ERROR, got ${JSON.stringify(body.error)}`);
    const details = body.error.details as { ruleIndex?: number; field?: string } | undefined;
    if (details?.ruleIndex !== 0) throw new Error(`expected the rule named, got ${JSON.stringify(details)}`);
  });

  it("a member without manage_workflows is refused with 403", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    setActingUser(world.a.limited);
    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: { rule: draft() },
    });
    expectForbidden(res);
  });

  it("answers 400 when a trigger that needs an item is tested without one", async () => {
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    setActingUser(world.a.owner);
    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: { rule: draft() },
    });
    if (res.statusCode !== 400) throw new Error(`expected 400, got ${res.statusCode} ${res.body}`);
  });

  it("a task.deleted test with a sample for another workspace's task is NOT_FOUND, with no leak", async () => {
    // The loader falls back to a sample's `after` for a deleted task, so the item check must stop it first.
    const world = await seedTwoWorkspaces();
    const project = await seedProject(world.a.workspace.id);
    const workflow = await seedWorkflow(world, project.id);
    const foreignProject = await seedProject(world.b.workspace.id);
    const foreign = await seedTask(foreignProject.id, world.b.workspace.id, world.b.owner.id, "todo", false);
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/test`,
      payload: {
        rule: { ...draft(), trigger: { type: "task.deleted", config: {} } },
        item: { kind: "task", id: foreign.id },
        sample: { after: { id: foreign.id, title: "Sampled", status: "todo" } },
      },
    });

    expectRefused(res);
    expectNoLeak(res, world.secret, [foreign.id]);
  });
});
