import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { WIRE_NAME_OUTSIDE_WORKSPACE, wireAuthority, wireCapabilityRefusal } from "../../services/workflow/authority.service.js";
import { closedProjectsWorld, type ClosedProjectsWorld } from "../../services/workflow/__tests__/closed-projects-world.js";
import { handleAppWireJob } from "../workflow-rule.worker.js";

// A wire of an app acts with the access of the app's creator (spec 086, R16).

let w: ClosedProjectsWorld;
beforeEach(async () => {
  w = await closedProjectsWorld();
});

async function runWire(creatorId: string, taskId: string, projectId: string, targetAction: string, actionConfig: Prisma.InputJsonObject) {
  const app = await prisma.app.create({
    data: { workspaceId: w.workspaceId, slug: `app-${Math.random().toString(36).slice(2)}`, name: "App", color: "#7C6FF7", createdById: creatorId },
  });
  const wire = await prisma.appWire.create({
    data: { appId: app.id, sourceEvent: "task.created", targetAction, actionConfig, isPrimaryActionWire: true },
  });
  const { event } = w.job("wire", { projectId, item: { kind: "task", id: taskId } });
  const result = await handleAppWireJob(
    prisma,
    {
      kind: "app_wire",
      wireId: wire.id,
      appId: app.id,
      workspaceId: w.workspaceId,
      taskId,
      actorId: w.owner,
      triggerEvent: "task.created",
      triggerPayload: {},
      depth: 0,
      event,
    },
    Date.now(),
  );
  return { result, records: await prisma.appInstanceRecord.count({ where: { appId: app.id } }) };
}

const taskRow = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });

describe("the event is about a task", () => {
  it("of a project closed to the app's creator: the wire is skipped and writes nothing", async () => {
    const task = await w.task(w.closed);
    const { result, records } = await runWire(w.lena, task, w.closed, "task.set_status", { status: "done" });
    expect(result).toMatchObject({ status: "skipped", details: { reason: "creator_cannot_open_item" } });
    expect((await taskRow(task)).status).toBe("todo");
    expect(records).toBe(0);
  });

  it("that is open to the creator, or assigned to them: the wire runs", async () => {
    for (const [task, project] of [
      [await w.task(w.open), w.open],
      [await w.task(w.closed, { assigneeId: w.lena }), w.closed],
    ] as const) {
      const { result } = await runWire(w.lena, task, project, "task.set_status", { status: "done" });
      expect(result.status).toBe("executed");
      expect((await taskRow(task)).status).toBe("done");
    }
  });
});

describe("the settings name a project or a page", () => {
  it("closed to the creator: refused like a name outside the workspace, and nothing is made there", async () => {
    const task = await w.task(w.open);
    const page = await prisma.page.create({ data: { workspaceId: w.workspaceId, projectId: w.closed, ownerId: w.owner, title: "ZZCLOSED page" } });
    for (const [action, config] of [
      ["task.create", { projectId: w.closed, title: "Copy" }],
      ["task.move_project", { projectId: w.closed }],
      ["page.create", { projectId: w.closed, title: "Copy" }],
      ["page.create", { parentPageId: page.id, title: "Copy" }],
    ] as const) {
      const { result } = await runWire(w.lena, task, w.open, action, config);
      expect(result, action).toMatchObject({ status: "error", details: { reason: "not_allowed", message: WIRE_NAME_OUTSIDE_WORKSPACE } });
    }
    expect((await taskRow(task)).projectId).toBe(w.open);
    expect(await prisma.task.count({ where: { title: "Copy" } })).toBe(0);
    expect(await prisma.page.count({ where: { title: "Copy" } })).toBe(0);
  });

  it("the person who saves the wire must be able to open it too, whoever created the app", async () => {
    const lena = { prisma, ownerId: w.lena, workspaceId: w.workspaceId };
    expect(await wireCapabilityRefusal(lena, "task.create", { projectId: w.closed })).toBe(WIRE_NAME_OUTSIDE_WORKSPACE);
    expect(await wireCapabilityRefusal(lena, "task.create", { projectId: w.open })).toBeNull();
    const olaf = { ...lena, ownerId: w.owner };
    expect(await wireAuthority(olaf, { targetAction: "task.create", actionConfig: { projectId: w.closed } }, undefined)).toBeNull();
  });
});
