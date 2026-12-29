import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { executeAction, type ExecutorContext } from "../action-executor.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import { accessWorld } from "../../../services/project-access/__tests__/world.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";

/**
 * Spec 078 (review round, automation executors) — a workflow rule's action
 * config is written by whoever may edit workflows in workspace B. The ids in
 * it (a user, a project, a section, a workspace, another workflow, a calendar,
 * a parent page) were used as given, so a rule in B could assign, notify,
 * move and create inside workspace A.
 *
 * Each attack runs the action with B's context and an id that belongs to A,
 * and expects an error result with A's rows unchanged. Each has a control
 * with B's own id that must still succeed.
 */

const sfx = (): string => Math.random().toString(36).slice(2, 9);

type Fx = {
  world: TwoWorkspaceWorld;
  aProjectId: string;
  aSectionId: string;
  aWorkflowId: string;
  aCalendarId: string;
  aPageId: string;
  bProjectId: string;
  bOtherProjectId: string;
  bSectionId: string;
  bTaskId: string;
  bWorkflowId: string;
  bCalendarId: string;
  bPageId: string;
};

async function seed(): Promise<Fx> {
  const world = await seedTwoWorkspaces();
  const mkProject = (workspaceId: string, label: string) =>
    prisma.project.create({ data: { workspaceId, name: label, slug: `p-${label}-${sfx()}` } });
  const aProject = await mkProject(world.a.workspace.id, "a");
  const bProject = await mkProject(world.b.workspace.id, "b");
  const bOther = await mkProject(world.b.workspace.id, "b2");
  const aSection = await prisma.section.create({ data: { projectId: aProject.id, name: "A section" } });
  const bSection = await prisma.section.create({ data: { projectId: bProject.id, name: "B section" } });
  const bTask = await prisma.task.create({
    data: {
      title: "B task",
      projectId: bProject.id,
      workspaceId: world.b.workspace.id,
      creatorId: world.b.owner.id,
      status: "todo",
    },
  });
  const mkWorkflow = (workspaceId: string, createdById: string) =>
    prisma.workflow.create({ data: { workspaceId, name: "wf", createdById, ownerId: createdById } });
  const aWorkflow = await mkWorkflow(world.a.workspace.id, world.a.owner.id);
  const bWorkflow = await mkWorkflow(world.b.workspace.id, world.b.owner.id);
  const mkCalendar = (workspaceId: string, createdById: string) =>
    prisma.subCalendar.create({ data: { workspaceId, createdById, name: "cal", color: "#7C6FF7" } });
  const aCalendar = await mkCalendar(world.a.workspace.id, world.a.owner.id);
  const bCalendar = await mkCalendar(world.b.workspace.id, world.b.owner.id);
  const mkPage = (workspaceId: string, ownerId: string) =>
    prisma.page.create({ data: { workspaceId, title: "page", ownerId } });
  const aPage = await mkPage(world.a.workspace.id, world.a.owner.id);
  const bPage = await mkPage(world.b.workspace.id, world.b.owner.id);
  return {
    world,
    aProjectId: aProject.id,
    aSectionId: aSection.id,
    aWorkflowId: aWorkflow.id,
    aCalendarId: aCalendar.id,
    aPageId: aPage.id,
    bProjectId: bProject.id,
    bOtherProjectId: bOther.id,
    bSectionId: bSection.id,
    bTaskId: bTask.id,
    bWorkflowId: bWorkflow.id,
    bCalendarId: bCalendar.id,
    bPageId: bPage.id,
  };
}

const workflowRulesAdd = vi.fn(async (_name: string, _data: unknown) => ({}));
const webhooksAdd = vi.fn(async (_name: string, _data: unknown) => ({}));
const queues = {
  emails: { add: vi.fn(async () => ({})) },
  webhooks: { add: webhooksAdd },
  workflowRules: { add: workflowRulesAdd },
} as never;

/** B's context: the rule lives in B, B's owner is the actor, the task is B's. */
async function bContext(fx: Fx): Promise<ExecutorContext> {
  const task = await prisma.task.findUniqueOrThrow({ where: { id: fx.bTaskId } });
  return {
    task: task as unknown as Record<string, unknown>,
    about: { workspaceId: task.workspaceId, projectId: task.projectId, taskId: task.id },
    workspace: { id: fx.world.b.workspace.id, name: "B" },
    trigger: { type: "task.created", payload: {} },
    actor: { id: fx.world.b.owner.id, name: "B owner", email: "b@local" },
    depth: 0,
  };
}

async function run(fx: Fx, type: string, config: Record<string, unknown>) {
  return executeAction(prisma, { type, config } as never, await bContext(fx), false, queues);
}

const bTask = (fx: Fx) => prisma.task.findUniqueOrThrow({ where: { id: fx.bTaskId } });

describe("workflow action executor — ids in the action config stay inside the rule's workspace", () => {
  let fx: Fx;
  beforeEach(async () => {
    fx = await seed();
    workflowRulesAdd.mockClear();
    webhooksAdd.mockClear();
  });

  describe("task.set_assignee", () => {
    it("refuses a user who is not a member of the rule's workspace", async () => {
      const r = await run(fx, "task.set_assignee", { to: fx.world.a.owner.id });
      expect(r.status).toBe("error");
      expect((await bTask(fx)).assigneeId).toBeNull();
    });

    it('"creator": refuses when the task\'s creator is not an active member here', async () => {
      // The task was created by someone who has since left (here: a user who
      // holds no membership of B at all).
      await prisma.task.update({ where: { id: fx.bTaskId }, data: { creatorId: fx.world.a.member.id } });
      const r = await run(fx, "task.set_assignee", { to: "creator" });
      expect(r.status).toBe("error");
      expect((await bTask(fx)).assigneeId).toBeNull();
    });

    it('control: "creator" assigns the task\'s creator when they are a member', async () => {
      const r = await run(fx, "task.set_assignee", { to: "creator" });
      expect(r.status).toBe("executed");
      expect((await bTask(fx)).assigneeId).toBe(fx.world.b.owner.id);
    });

    it("control: an empty target clears the assignee", async () => {
      await prisma.task.update({ where: { id: fx.bTaskId }, data: { assigneeId: fx.world.b.owner.id } });
      const r = await run(fx, "task.set_assignee", { to: null });
      expect(r.status).toBe("executed");
      expect((await bTask(fx)).assigneeId).toBeNull();
    });

    it("a target that is not a string is an error, not a crash", async () => {
      const r = await run(fx, "task.set_assignee", { to: { not: "" } });
      expect(r.status).toBe("error");
    });

    it("control: assigns a member of the rule's workspace", async () => {
      const r = await run(fx, "task.set_assignee", { to: fx.world.b.owner.id });
      expect(r.status).toBe("executed");
      expect((await bTask(fx)).assigneeId).toBe(fx.world.b.owner.id);
    });
  });

  describe("notification.send", () => {
    it("notifies members only; a user of another workspace gets nothing", async () => {
      const r = await run(fx, "notification.send", {
        to: [fx.world.a.owner.id, fx.world.b.owner.id],
        message: "hello",
      });
      expect(r.status).toBe("executed");
      expect(await prisma.notification.count({ where: { userId: fx.world.a.owner.id } })).toBe(0);
      expect(await prisma.notification.count({ where: { userId: fx.world.b.owner.id } })).toBe(1);
    });

    it("a single foreign recipient: no notification is created", async () => {
      await run(fx, "notification.send", { to: fx.world.a.member.id, message: "hello" });
      expect(await prisma.notification.count({ where: { userId: fx.world.a.member.id } })).toBe(0);
    });
  });

  describe("task.move_section", () => {
    it("refuses a section of another workspace", async () => {
      const r = await run(fx, "task.move_section", { sectionId: fx.aSectionId });
      expect(r.status).toBe("error");
      expect((await bTask(fx)).sectionId).toBeNull();
    });

    it("control: moves to a section of the task's own project", async () => {
      const r = await run(fx, "task.move_section", { sectionId: fx.bSectionId });
      expect(r.status).toBe("executed");
      expect((await bTask(fx)).sectionId).toBe(fx.bSectionId);
    });
  });

  describe("task.move_project", () => {
    it("refuses a project of another workspace", async () => {
      const r = await run(fx, "task.move_project", {
        projectId: fx.aProjectId,
        workspaceId: fx.world.a.workspace.id,
      });
      expect(r.status).toBe("error");
      const t = await bTask(fx);
      expect(t.projectId).toBe(fx.bProjectId);
      expect(t.workspaceId).toBe(fx.world.b.workspace.id);
    });

    it("refuses a foreign workspace id even with a project of its own", async () => {
      const r = await run(fx, "task.move_project", {
        projectId: fx.bOtherProjectId,
        workspaceId: fx.world.a.workspace.id,
      });
      expect(r.status).toBe("error");
      expect((await bTask(fx)).workspaceId).toBe(fx.world.b.workspace.id);
    });

    it("control: moves to another project of the rule's workspace", async () => {
      const r = await run(fx, "task.move_project", { projectId: fx.bOtherProjectId });
      expect(r.status).toBe("executed");
      const t = await bTask(fx);
      expect(t.projectId).toBe(fx.bOtherProjectId);
      expect(t.workspaceId).toBe(fx.world.b.workspace.id);
    });
  });

  describe("task.create", () => {
    it("refuses to create a task in another workspace's project", async () => {
      const r = await run(fx, "task.create", {
        title: "planted",
        projectId: fx.aProjectId,
        workspaceId: fx.world.a.workspace.id,
      });
      expect(r.status).toBe("error");
      expect(await prisma.task.count({ where: { workspaceId: fx.world.a.workspace.id } })).toBe(0);
      expect(await prisma.task.count({ where: { projectId: fx.aProjectId } })).toBe(0);
    });

    it("refuses a foreign project id on its own", async () => {
      const r = await run(fx, "task.create", { title: "planted", projectId: fx.aProjectId });
      expect(r.status).toBe("error");
      expect(await prisma.task.count({ where: { projectId: fx.aProjectId } })).toBe(0);
    });

    it("refuses a section of another workspace", async () => {
      const r = await run(fx, "task.create", { title: "planted", sectionId: fx.aSectionId });
      expect(r.status).toBe("error");
      expect(await prisma.task.count({ where: { sectionId: fx.aSectionId } })).toBe(0);
    });

    it("control: creates in the triggering task's project", async () => {
      const r = await run(fx, "task.create", { title: "follow-up" });
      expect(r.status).toBe("executed");
      const created = await prisma.task.findFirstOrThrow({ where: { title: "follow-up" } });
      expect(created.workspaceId).toBe(fx.world.b.workspace.id);
      expect(created.projectId).toBe(fx.bProjectId);
    });
  });

  describe("a task of another workspace in the context", () => {
    it("task actions refuse when the task does not belong to the rule's workspace", async () => {
      const aTask = await prisma.task.create({
        data: {
          title: "A task",
          projectId: fx.aProjectId,
          workspaceId: fx.world.a.workspace.id,
          creatorId: fx.world.a.owner.id,
          status: "todo",
        },
      });
      const ctx = await bContext(fx);
      const foreign: ExecutorContext = { ...ctx, task: aTask as unknown as Record<string, unknown> };
      const r = await executeAction(
        prisma,
        { type: "task.set_status", config: { status: "done" } } as never,
        foreign,
        false,
        queues,
      );
      expect(r.status).toBe("error");
      expect((await prisma.task.findUniqueOrThrow({ where: { id: aTask.id } })).status).not.toBe("done");
    });
  });

  describe("workflow.run", () => {
    it("refuses a workflow of another workspace; nothing is queued", async () => {
      const r = await run(fx, "workflow.run", { workflowId: fx.aWorkflowId });
      expect(r.status).toBe("error");
      expect(workflowRulesAdd).not.toHaveBeenCalled();
    });

    it("control: queues the chained workflow's active rules (one runnable job per rule)", async () => {
      // T226 — the rule worker needs a ruleId per job, so the executor queues
      // one job per ACTIVE rule of the chained workflow.
      const rule = await prisma.workflowRule.create({
        data: {
          workflowId: fx.bWorkflowId,
          trigger: { type: "task.created", config: {} } as never,
          conditions: [],
          isActive: true,
          schemaVersion: 2,
        },
      });
      const r = await run(fx, "workflow.run", { workflowId: fx.bWorkflowId });
      expect(r.status).toBe("executed");
      expect(workflowRulesAdd).toHaveBeenCalledTimes(1);
      expect(workflowRulesAdd.mock.calls[0]?.[1]).toMatchObject({
        kind: "workflow",
        ruleId: rule.id,
        workflowId: fx.bWorkflowId,
        workspaceId: fx.world.b.workspace.id,
        depth: 1,
      });
    });
  });

  describe("calendar.create_event", () => {
    it("refuses a calendar of another workspace", async () => {
      const r = await run(fx, "calendar.create_event", { subCalendarId: fx.aCalendarId, title: "planted" });
      expect(r.status).toBe("error");
      expect(await prisma.calendarEvent.count({ where: { subCalendarId: fx.aCalendarId } })).toBe(0);
    });

    it("control: creates the event on a calendar of the rule's workspace", async () => {
      const r = await run(fx, "calendar.create_event", { subCalendarId: fx.bCalendarId, title: "ok" });
      expect(r.status).toBe("executed");
      expect(await prisma.calendarEvent.count({ where: { subCalendarId: fx.bCalendarId } })).toBe(1);
    });
  });

  describe("page.create", () => {
    it("refuses a parent page of another workspace", async () => {
      const r = await run(fx, "page.create", { title: "planted", parentPageId: fx.aPageId });
      expect(r.status).toBe("error");
      expect(await prisma.page.count({ where: { parentPageId: fx.aPageId } })).toBe(0);
    });

    it("refuses a project of another workspace", async () => {
      const r = await run(fx, "page.create", { title: "planted", projectId: fx.aProjectId });
      expect(r.status).toBe("error");
      expect(await prisma.page.count({ where: { projectId: fx.aProjectId } })).toBe(0);
    });

    it("control: creates under a parent page of the rule's workspace", async () => {
      const r = await run(fx, "page.create", { title: "child", parentPageId: fx.bPageId, projectId: fx.bProjectId });
      expect(r.status).toBe("executed");
      expect(await prisma.page.count({ where: { parentPageId: fx.bPageId } })).toBe(1);
    });
  });

  describe("webhook.deliver", () => {
    const mkEndpoint = (workspaceId: string) =>
      prisma.webhookEndpoint.create({
        data: {
          workspaceId,
          name: "out",
          secret: "wbk_test",
          url: "https://hooks.example.net/in",
          events: [],
          isInbound: false,
        },
      });

    it("refuses an endpoint of another workspace; nothing is queued", async () => {
      const foreign = await mkEndpoint(fx.world.a.workspace.id);
      const r = await run(fx, "webhook.deliver", { endpointId: foreign.id, event: "invoice.paid", payload: { x: 1 } });
      expect(r.status).toBe("error");
      expect(webhooksAdd).not.toHaveBeenCalled();
    });

    it("refuses a missing endpoint id", async () => {
      const r = await run(fx, "webhook.deliver", { event: "x" });
      expect(r.status).toBe("error");
      expect(webhooksAdd).not.toHaveBeenCalled();
    });

    it("an inbound endpoint, or one switched off after failures, is never a target", async () => {
      const inbound = await mkEndpoint(fx.world.b.workspace.id);
      await prisma.webhookEndpoint.update({ where: { id: inbound.id }, data: { isInbound: true } });
      const disabled = await mkEndpoint(fx.world.b.workspace.id);
      await prisma.webhookEndpoint.update({ where: { id: disabled.id }, data: { disabledAt: new Date() } });
      for (const ep of [inbound, disabled]) {
        const r = await run(fx, "webhook.deliver", { endpointId: ep.id, event: "x", payload: {} });
        expect(r.status).toBe("skipped");
      }
      expect(webhooksAdd).not.toHaveBeenCalled();
    });

    it("control: queues an endpoint of the rule's workspace, and the job names that workspace", async () => {
      const own = await mkEndpoint(fx.world.b.workspace.id);
      const r = await run(fx, "webhook.deliver", { endpointId: own.id, event: "x", payload: {} });
      expect(r.status).toBe("executed");
      expect(webhooksAdd).toHaveBeenCalledTimes(1);
      expect(webhooksAdd.mock.calls[0]?.[1]).toMatchObject({
        endpointId: own.id,
        workspaceId: fx.world.b.workspace.id,
      });
    });
  });

  describe("form_process.start", () => {
    const mkRecord = async (workspaceId: string, createdById: string) => {
      const table = await prisma.baseTable.create({ data: { workspaceId, name: "master", createdById } });
      return prisma.baseRecord.create({ data: { tableId: table.id, createdById, values: {} } });
    };

    it("refuses a master record of another workspace", async () => {
      const foreign = await mkRecord(fx.world.a.workspace.id, fx.world.a.owner.id);
      const r = await run(fx, "form_process.start", { templateId: "tpl_missing", masterRecordId: foreign.id });
      expect(r.status).toBe("error");
      expect(r.details).toMatchObject({ code: "NOT_IN_WORKSPACE" });
      expect(await prisma.formProcessInstance.count({ where: { masterRecordId: foreign.id } })).toBe(0);
    });

    it("a master record id that is not a string is an error, not a crash", async () => {
      const r = await run(fx, "form_process.start", { templateId: "tpl_missing", masterRecordId: { not: "" } });
      expect(r.status).toBe("error");
    });

    it("refuses a soft-deleted master record", async () => {
      const own = await mkRecord(fx.world.b.workspace.id, fx.world.b.owner.id);
      await prisma.baseRecord.update({ where: { id: own.id }, data: { deletedAt: new Date() } });
      const r = await run(fx, "form_process.start", { templateId: "tpl_missing", masterRecordId: own.id });
      expect(r.details).toMatchObject({ code: "NOT_IN_WORKSPACE" });
    });

    it("control: a master record of the rule's workspace passes the record check", async () => {
      const own = await mkRecord(fx.world.b.workspace.id, fx.world.b.owner.id);
      const r = await run(fx, "form_process.start", { templateId: "tpl_missing", masterRecordId: own.id });
      // The template does not exist, so the action still ends in an error —
      // but for that reason, not because of the record.
      expect(r.status).toBe("error");
      expect((r.details as Record<string, unknown>)["code"]).toBeUndefined();
    });
  });
});

describe("the action runs with the actor's access to projects (spec 086)", () => {
  it("a closed task and a closed target are refused like foreign ones; an assigned task is changed but not moved", async () => {
    const w = await accessWorld();
    const lena = await w.person("Lena", { view: "own", rights: { edit_tasks: "workspace", create_tasks: true } });
    const open = await w.project([lena]);
    const closed = await w.project();
    const act = async (taskId: string, type: string, config: Record<string, unknown>) =>
      executeAction(
        prisma,
        { type, config } as never,
        {
          task: (await prisma.task.findUniqueOrThrow({ where: { id: taskId } })) as unknown as Record<string, unknown>,
          about: { workspaceId: w.workspaceId, taskId },
          workspace: { id: w.workspaceId, name: "W" },
          trigger: { type: "task.created", payload: {} },
          actor: { id: lena, name: "Lena", email: "lena@test.local" },
          depth: 0,
        },
        false,
        queues,
      );
    const closedTask = await w.task(closed);
    const assigned = await w.task(closed, { assigneeId: lena });
    const openTask = await w.task(open);

    expect(await act(closedTask, "task.set_status", { status: "done" })).toMatchObject({ details: { error: "The task is not in this workspace" } });
    expect(await act(assigned, "task.move_project", { projectId: open })).toMatchObject({ details: { error: "The task is not in this workspace" } });
    expect(await act(openTask, "task.move_project", { projectId: closed })).toMatchObject({ details: { error: "The project is not in this workspace" } });
    expect(await act(openTask, "page.create", { projectId: closed, title: "Copy" })).toMatchObject({ details: { error: "The project is not in this workspace" } });
    expect(await act(assigned, "task.set_status", { status: "done" })).toMatchObject({ status: "executed" });
    expect(await act(openTask, "task.set_status", { status: "done" })).toMatchObject({ status: "executed" });
    expect((await prisma.task.findUniqueOrThrow({ where: { id: closedTask } })).status).toBe("todo");
  });
});
