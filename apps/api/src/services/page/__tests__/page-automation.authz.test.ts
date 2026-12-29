import { describe, it, expect, beforeEach, vi } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { executePageAutomations } from "../page-automation.service.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { publishTaskChange } from "../../task-events.js";

// Spec 080 T036: a created task is published once. The sinks run for real; the spy records the call.
vi.mock("../../task-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../task-events.js")>();
  return { ...actual, publishTaskChange: vi.fn(actual.publishTaskChange) };
});

/**
 * Spec 078 (review round, automation executors) — a page automation's action
 * config is written by whoever may edit the page in workspace B. `create_task`
 * took its workspace and project from that config and `send_notification` its
 * recipients, so an automation on B's page could plant a task in workspace A
 * and notify A's people.
 */

const sfx = (): string => Math.random().toString(36).slice(2, 9);

type Fx = { world: TwoWorkspaceWorld; aProjectId: string; bProjectId: string; bPageId: string };

async function seed(): Promise<Fx> {
  const world = await seedTwoWorkspaces();
  const aProject = await prisma.project.create({
    data: { workspaceId: world.a.workspace.id, name: "a", slug: `p-a-${sfx()}` },
  });
  const bProject = await prisma.project.create({
    data: { workspaceId: world.b.workspace.id, name: "b", slug: `p-b-${sfx()}` },
  });
  const bPage = await prisma.page.create({
    data: { workspaceId: world.b.workspace.id, title: "B page", ownerId: world.b.owner.id },
  });
  return { world, aProjectId: aProject.id, bProjectId: bProject.id, bPageId: bPage.id };
}

async function runWith(fx: Fx, actions: { type: string; config: Record<string, unknown>; order: number }[], actorId = fx.world.b.owner.id) {
  await prisma.pageAutomation.create({
    data: {
      pageId: fx.bPageId,
      name: "auto",
      triggerType: "page.updated",
      actions: actions as object[],
      createdById: fx.world.b.owner.id,
    },
  });
  await executePageAutomations(prisma, fx.bPageId, "page.updated", { pageId: fx.bPageId }, actorId);
  const log = await prisma.pageAutomationLog.findFirstOrThrow({ orderBy: { executedAt: "desc" } });
  return log.results as { type: string; status: string; error?: string }[];
}

describe("page automation executor — ids in the action config stay inside the page's workspace", () => {
  let fx: Fx;
  beforeEach(async () => {
    fx = await seed();
  });

  it("create_task: refuses another workspace's project and workspace", async () => {
    const results = await runWith(fx, [
      {
        type: "create_task",
        order: 0,
        config: { title: "planted", projectId: fx.aProjectId, workspaceId: fx.world.a.workspace.id },
      },
    ]);
    expect(results[0]?.status).toBe("error");
    expect(await prisma.task.count({ where: { workspaceId: fx.world.a.workspace.id } })).toBe(0);
    expect(await prisma.task.count({ where: { projectId: fx.aProjectId } })).toBe(0);
  });

  it("create_task: a foreign workspace id with the page's own project is ignored, the task lands in the page's workspace", async () => {
    const results = await runWith(fx, [
      {
        type: "create_task",
        order: 0,
        config: { title: "mine", projectId: fx.bProjectId, workspaceId: fx.world.a.workspace.id },
      },
    ]);
    expect(results[0]?.status).toBe("success");
    const task = await prisma.task.findFirstOrThrow({ where: { title: "mine" } });
    expect(task.workspaceId).toBe(fx.world.b.workspace.id);
    expect(task.projectId).toBe(fx.bProjectId);
  });

  it("control: create_task in the page's own workspace and project", async () => {
    vi.mocked(publishTaskChange).mockClear();
    const results = await runWith(fx, [
      {
        type: "create_task",
        order: 0,
        config: { title: "ok", projectId: fx.bProjectId, workspaceId: fx.world.b.workspace.id },
      },
    ]);
    expect(results[0]?.status).toBe("success");
    expect(await prisma.task.count({ where: { projectId: fx.bProjectId, title: "ok" } })).toBe(1);
    expect(publishTaskChange).toHaveBeenCalledTimes(1);
    expect(vi.mocked(publishTaskChange).mock.calls[0]?.[1].kind).toBe("created");
  });

  it("create_task: needs the right to create tasks", async () => {
    const workspaceId = fx.world.b.workspace.id;
    const capabilities = { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, create_tasks: false };
    const role = await prisma.workspaceRole.create({ data: { workspaceId, name: "Reader", capabilities } });
    const reader = await prisma.user.create({ data: { clerkId: `c_${sfx()}`, email: `reader-${sfx()}@example.test`, name: "Rita" } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: reader.id, role: "MEMBER", roleId: role.id } });
    const results = await runWith(fx, [{ type: "create_task", order: 0, config: { title: "no right", projectId: fx.bProjectId } }], reader.id);
    expect(results).toMatchObject([{ status: "error", error: "Your role does not include adding tasks." }]);
    expect(await prisma.task.count({ where: { workspaceId } })).toBe(0);
  });

  it("create_task: a refused project publishes nothing", async () => {
    vi.mocked(publishTaskChange).mockClear();
    await runWith(fx, [
      { type: "create_task", order: 0, config: { title: "planted", projectId: fx.aProjectId } },
    ]);
    expect(publishTaskChange).not.toHaveBeenCalled();
  });

  it("send_notification: members of the page's workspace only", async () => {
    const results = await runWith(fx, [
      {
        type: "send_notification",
        order: 0,
        config: { userIds: [fx.world.a.owner.id, fx.world.b.owner.id], title: "hi" },
      },
    ]);
    expect(results[0]?.status).toBe("success");
    expect(await prisma.notification.count({ where: { userId: fx.world.a.owner.id } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: fx.world.b.owner.id } })).toBe(1);
  });
});
