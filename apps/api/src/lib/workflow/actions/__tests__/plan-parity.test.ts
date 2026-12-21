/**
 * Every action module's `plan` (spec 080, T066, R16): a dry run writes nothing, and for a refusal it
 * gives the same status and reason as `run`. One case per module type, so no module is left out.
 * The cases are refusals, so `run` writes nothing either and the comparison is exact.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import "../index.js";
import { getActionModule } from "../registry.js";
import { contextFor, seedWork, sfx, type ContextOptions, type Seeded } from "./action-fixtures.js";

type Case = {
  label: string;
  type: string;
  config: unknown;
  options: ContextOptions;
  /** Rows to add before the check (a mandatory checklist item, for example). */
  prepare?: (seed: Seeded) => Promise<void>;
};

/** One refusal case per module type, built on a fresh world (the test database is reset before each test). */
async function buildCases(world: TwoWorkspaceWorld, seed: Seeded): Promise<Case[]> {
  const outsider = await prisma.user.create({
    data: { clerkId: `out_${sfx()}`, email: `out-${sfx()}@local`, name: "Outsider" },
  });
  const foreignProject = await prisma.project.create({
    data: { workspaceId: world.a.workspace.id, name: "Foreign", slug: `foreign-${sfx()}` },
  });
  const otherWorkflow = await prisma.workflow.create({
    data: { workspaceId: world.b.workspace.id, name: "Someone else's", createdById: outsider.id, ownerId: outsider.id },
  });
  return [
    {
      label: "task.set_status: a mandatory checklist item is open",
      type: "task.set_status",
      config: { status: "done" },
      options: {},
      prepare: async (s) => {
        await prisma.checklistItem.create({ data: { taskId: s.taskId, title: "Sign off", mandatory: true } });
      },
    },
    { label: "task.set_status: a status the project does not have", type: "task.set_status", config: { status: "nope" }, options: {} },
    {
      label: "task.set_assignee: a person who is not a member",
      type: "task.set_assignee",
      config: { to: { kind: "user", userId: outsider.id } },
      options: {},
    },
    { label: "task.set_priority: no item task", type: "task.set_priority", config: { priority: "HIGH" }, options: { task: null } },
    { label: "task.set_due_date: no item task", type: "task.set_due_date", config: { date: "2030-01-01" }, options: { task: null } },
    {
      label: "task.move_section: no item task",
      type: "task.move_section",
      config: { projectId: seed.projectId, sectionId: "section-missing" },
      options: { task: null },
    },
    {
      label: "task.move_project: no item task",
      type: "task.move_project",
      config: { projectId: seed.projectId },
      options: { task: null },
    },
    {
      label: "task.create: a project the owner is not in",
      type: "task.create",
      config: { projectId: foreignProject.id, title: "New task" },
      options: {},
    },
    { label: "task.create_subtask: no item task", type: "task.create_subtask", config: { title: "Sub" }, options: { task: null } },
    {
      label: "email.send: no recipient is a member",
      type: "email.send",
      config: { recipients: [{ kind: "user", userId: outsider.id }], subject: "Hello", body: "Body" },
      options: {},
    },
    { label: "webhook.deliver: an endpoint not in this workspace", type: "webhook.deliver", config: { endpointId: "endpoint-missing" }, options: {} },
    {
      label: "workflow.run: another owner's workflow",
      type: "workflow.run",
      config: { workflowId: otherWorkflow.id },
      options: {},
    },
  ];
}

/** The row counts a dry run must not change: tasks, activity, step effects, notices, runs and projects. */
async function countsOf(): Promise<Record<string, number>> {
  const [tasks, activity, effects, notifications, runs, projects] = await Promise.all([
    prisma.task.count(),
    prisma.activityLog.count(),
    prisma.workflowStepEffect.count(),
    prisma.notification.count(),
    prisma.workflowRun.count(),
    prisma.project.count(),
  ]);
  return { tasks, activity, effects, notifications, runs, projects };
}

const LABELS: readonly string[] = [
  "task.set_status: a mandatory checklist item is open",
  "task.set_status: a status the project does not have",
  "task.set_assignee: a person who is not a member",
  "task.set_priority: no item task",
  "task.set_due_date: no item task",
  "task.move_section: no item task",
  "task.move_project: no item task",
  "task.create: a project the owner is not in",
  "task.create_subtask: no item task",
  "email.send: no recipient is a member",
  "webhook.deliver: an endpoint not in this workspace",
  "workflow.run: another owner's workflow",
];

describe("T066: every action module's plan agrees with run on refusal and writes nothing", () => {
  for (const [index, label] of LABELS.entries()) {
    it(label, async () => {
      const world = await seedTwoWorkspaces();
      const seed = await seedWork(world);
      const cases = await buildCases(world, seed);
      const c = cases[index];
      if (c === undefined) throw new Error(`no case ${index}`);
      if (c.prepare !== undefined) await c.prepare(seed);
      const module = getActionModule(c.type);
      if (module === undefined) throw new Error(`no module registered for ${c.type}`);

      const ctx = await contextFor(seed, c.config, c.options);
      const before = await countsOf();
      const planned = await module.plan(ctx);
      expect(await countsOf(), "plan must write nothing").toEqual(before);

      const ran = await module.run(ctx);
      expect(await countsOf(), "a refused run writes nothing").toEqual(before);

      expect(planned.status, "this case is a refusal").not.toBe("succeeded");
      expect({ status: planned.status, plainReason: planned.plainReason }).toEqual({
        status: ran.status,
        plainReason: ran.plainReason,
      });
    });
  }

  it("notification.send: a dry run to a member writes no notice", async () => {
    const world = await seedTwoWorkspaces();
    const seed = await seedWork(world);
    const ctx = await contextFor(seed, { recipients: [{ kind: "user", userId: seed.ownerId }], title: "Hi" }, {});
    const module = getActionModule("notification.send");
    if (module === undefined) throw new Error("no module registered for notification.send");
    const before = await countsOf();
    await module.plan(ctx);
    expect(await countsOf()).toEqual(before);
  });
});
