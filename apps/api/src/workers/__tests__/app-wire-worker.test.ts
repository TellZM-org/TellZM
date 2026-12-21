/**
 * The app wire job (spec 080 T078): the wire's condition, the creator's membership and the task
 * context, before the action runs. Runs against the test database. The action is `task.set_priority`,
 * so a run shows as the task's priority changing.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { reportError } from "../../lib/instrument.js";
import type { WorkflowJobEvent } from "../../services/workflow/events.js";
import { handleAppWireJob } from "../workflow-rule.worker.js";
import { addMember } from "../../lib/workflow/actions/__tests__/action-fixtures.js";

vi.mock("../../lib/instrument.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/instrument.js")>()),
  reportError: vi.fn(),
}));

type WireJob = Parameters<typeof handleAppWireJob>[1];

const sfx = (): string => Math.random().toString(36).slice(2, 9);

describe("handleAppWireJob — condition, creator and task context (T078)", () => {
  let world: TwoWorkspaceWorld;
  let projectId: string;
  let taskId: string;
  let appId: string;
  let wireId: string;

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    vi.mocked(reportError).mockClear();
    world = await seedTwoWorkspaces();
    const project = await prisma.project.create({
      data: { workspaceId: world.b.workspace.id, name: "Wire project", slug: `wire-${sfx()}` },
    });
    projectId = project.id;
    const task = await prisma.task.create({
      data: {
        projectId,
        workspaceId: world.b.workspace.id,
        title: "Wire task",
        status: "todo",
        creatorId: world.b.owner.id,
      },
    });
    taskId = task.id;
    const app = await prisma.app.create({
      data: {
        workspaceId: world.b.workspace.id,
        slug: `wire-app-${sfx()}`,
        name: "Wire app",
        color: "#7C6FF7",
        createdById: world.b.owner.id,
      },
    });
    appId = app.id;
    const wire = await prisma.appWire.create({
      data: {
        appId,
        sourceEvent: "task.created",
        targetAction: "task.set_priority",
        actionConfig: { priority: "HIGH" },
      },
    });
    wireId = wire.id;
  });

  function eventFor(): WorkflowJobEvent {
    return {
      eventId: `ev-${sfx()}`,
      type: "task.created",
      workspaceId: world.b.workspace.id,
      projectId,
      actorId: world.b.owner.id,
      item: { kind: "task", id: taskId },
      data: {},
    };
  }

  function jobFor(over: Partial<WireJob> = {}): WireJob {
    return {
      kind: "app_wire",
      wireId,
      appId,
      workspaceId: world.b.workspace.id,
      taskId,
      actorId: world.b.owner.id,
      triggerEvent: "task.created",
      triggerPayload: {},
      depth: 0,
      event: eventFor(),
      ...over,
    };
  }

  async function setCondition(condition: Prisma.InputJsonValue): Promise<void> {
    await prisma.appWire.update({ where: { id: wireId }, data: { condition } });
  }

  async function priorityOf(): Promise<string> {
    const row = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
    return row.priority;
  }

  it("with no condition, runs the action on the task the event names", async () => {
    const result = await handleAppWireJob(prisma, jobFor(), Date.now());

    expect(result.status).toBe("executed");
    expect(await priorityOf()).toBe("HIGH");
  });

  it("a condition that holds runs the action", async () => {
    await setCondition({ match: "all", items: [{ id: "c1", field: "task.title", op: "equals", value: "Wire task" }] });

    const result = await handleAppWireJob(prisma, jobFor(), Date.now());

    expect(result.status).toBe("executed");
    expect(await priorityOf()).toBe("HIGH");
  });

  it("a condition that is false does not run the action", async () => {
    await setCondition({ match: "all", items: [{ id: "c1", field: "task.title", op: "equals", value: "Another task" }] });

    const result = await handleAppWireJob(prisma, jobFor(), Date.now());

    expect(result).toEqual({ status: "skipped", details: { reason: "condition_not_met" } });
    expect(await priorityOf()).toBe("MEDIUM");
  });

  it("a condition that does not parse never runs, and is reported", async () => {
    await setCondition({ match: "sometimes", items: [] });

    const result = await handleAppWireJob(prisma, jobFor(), Date.now());

    expect(result).toEqual({ status: "skipped", details: { reason: "invalid_condition" } });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(await priorityOf()).toBe("MEDIUM");
  });

  it("a creator who is no longer a member of the workspace does not run the action", async () => {
    // The creator is read from the app at run time (fix round 21a), so the creator must actually leave.
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: world.b.workspace.id, userId: world.b.owner.id } },
      data: { isActive: false },
    });
    const result = await handleAppWireJob(prisma, jobFor(), Date.now());

    expect(result).toEqual({ status: "skipped", details: { reason: "creator_not_member" } });
    expect(await priorityOf()).toBe("MEDIUM");
  });

  it("a job without its event is not run", async () => {
    const result = await handleAppWireJob(prisma, jobFor({ event: undefined }), Date.now());

    expect(result).toEqual({ status: "skipped", details: { reason: "missing_event" } });
    expect(await priorityOf()).toBe("MEDIUM");
  });

  it("a stored empty object is no condition: the wire runs", async () => {
    await setCondition({});

    const result = await handleAppWireJob(prisma, jobFor(), Date.now());

    expect(result.status).toBe("executed");
    expect(await priorityOf()).toBe("HIGH");
  });

  it("is-triggering-person compares against the person who made the change, not the creator", async () => {
    // The owner created the task. A different member made this change, so the condition does not hold.
    await setCondition({ match: "all", items: [{ id: "c1", field: "task.creatorId", op: "is_triggering_person" }] });
    const memberId = await addMember(world.b.workspace.id);

    const byMember = await handleAppWireJob(prisma, jobFor({ event: { ...eventFor(), actorId: memberId } }), Date.now());
    expect(byMember).toEqual({ status: "skipped", details: { reason: "condition_not_met" } });

    // The owner made it: the creator and the person who made the change are the same, so it runs.
    const byOwner = await handleAppWireJob(prisma, jobFor(), Date.now());
    expect(byOwner.status).toBe("executed");
  });

  it("the creator the app has now acts, not the one the job was queued with", async () => {
    // Queued by the owner; the app's creator has since changed to someone who is not in this workspace.
    await prisma.app.update({ where: { id: appId }, data: { createdById: world.a.owner.id } });

    const result = await handleAppWireJob(prisma, jobFor({ actorId: world.b.owner.id }), Date.now());

    expect(result).toEqual({ status: "skipped", details: { reason: "creator_not_member" } });
    expect(await priorityOf()).toBe("MEDIUM");
  });

  it("a job carrying a non-member still runs for the creator the app has now", async () => {
    const newCreator = await addMember(world.b.workspace.id);
    // The wire acts with its creator's rights (T088), so the new creator gets the owner's role.
    const ownerMembership = await prisma.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: world.b.workspace.id, userId: world.b.owner.id } },
      select: { roleId: true },
    });
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: world.b.workspace.id, userId: newCreator } },
      data: { roleId: ownerMembership.roleId },
    });
    await prisma.app.update({ where: { id: appId }, data: { createdById: newCreator } });

    const result = await handleAppWireJob(prisma, jobFor({ actorId: world.a.owner.id }), Date.now());

    expect(result.status).toBe("executed");
    expect(await priorityOf()).toBe("HIGH");
  });

  it("a refused run creates no instance record, and a run that acts creates exactly one", async () => {
    // A primary wire creates an instance record before its action; a refused run must not leave one behind.
    await prisma.appWire.update({ where: { id: wireId }, data: { isPrimaryActionWire: true } });
    await prisma.app.update({ where: { id: appId }, data: { createdById: world.a.owner.id } });
    await handleAppWireJob(prisma, jobFor(), Date.now());
    expect(await prisma.appInstanceRecord.count({ where: { appId } })).toBe(0);

    await prisma.app.update({ where: { id: appId }, data: { createdById: world.b.owner.id } });
    const result = await handleAppWireJob(prisma, jobFor(), Date.now());
    expect(result.status).toBe("executed");
    expect(await prisma.appInstanceRecord.count({ where: { appId } })).toBe(1);
  });
});
