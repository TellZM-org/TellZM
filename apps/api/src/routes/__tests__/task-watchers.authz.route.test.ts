/**
 * T120 (spec 080, research R17 D1) — the task watcher routes.
 *
 *   GET    /tasks/:taskId/watchers
 *   POST   /tasks/:taskId/watchers          { userId? }
 *   DELETE /tasks/:taskId/watchers/:userId
 *
 * The access rule (contracts/api.md "Task watchers"):
 *   - a task another workspace owns, a demo sandbox stranger and a missing id answer the standard 404;
 *   - the owner and a plain member can list, and watch or unwatch for themselves and for others;
 *   - a GUEST can list and watch for itself, but adding or removing someone else is a 403 (no edit access);
 *   - a person who cannot see the task cannot be added (422 CANNOT_SEE_TASK).
 */
import { describe, it, expect, afterAll } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import tasksRoute from "../tasks.route.js";
import {
  buildAuthzApp,
  expectForbidden,
  expectRefused,
  runControls,
  seedTwoWorkspaces,
  setActingUser,
  teardownAuthzHarness,
  type HarnessResponse,
  type TwoWorkspaceWorld,
} from "./authz-harness.js";

afterAll(async () => {
  await teardownAuthzHarness();
});

/** A live task in A's workspace, created by A's owner, in a project to which A's guest was added. */
async function seedTask(world: TwoWorkspaceWorld): Promise<string> {
  const s = Math.random().toString(36).slice(2, 9);
  const project = await prisma.project.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: `Watch ${s}`,
      slug: `watch-${s}`,
      members: { create: { userId: world.a.guest.id } },
    },
  });
  const task = await prisma.task.create({
    data: {
      projectId: project.id,
      workspaceId: world.a.workspace.id,
      title: "Watched",
      status: "todo",
      creatorId: world.a.owner.id,
    },
  });
  return task.id;
}

/** The `data` of a success envelope, read without a cast. */
function dataOf(res: HarnessResponse): unknown {
  const body = res.json();
  return typeof body === "object" && body !== null && "data" in body ? body.data : undefined;
}

describe("GET /tasks/:taskId/watchers (spec 080 T120)", () => {
  it("answers the standard 404 to a stranger from another workspace and to a demo attacker", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    const app = await buildAuthzApp([tasksRoute]);
    try {
      for (const attacker of [world.b.owner, world.demo.user]) {
        setActingUser(attacker);
        expectRefused(await app.inject({ method: "GET", url: `/tasks/${taskId}/watchers` }));
      }
    } finally {
      await app.close();
    }
  });

  it("lists the watchers for the owner and a plain member", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    await prisma.taskWatcher.create({ data: { taskId, userId: world.a.member.id } });
    const app = await buildAuthzApp([tasksRoute]);
    try {
      const fire = () => app.inject({ method: "GET", url: `/tasks/${taskId}/watchers` });
      const { owner, member } = await runControls("task watchers", world, () => fire());
      for (const res of [owner, member]) {
        expect(dataOf(res)).toEqual([expect.objectContaining({ userId: world.a.member.id })]);
      }
    } finally {
      await app.close();
    }
  });

  it("lets a GUEST see the list of a task whose project it is granted", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    const app = await buildAuthzApp([tasksRoute]);
    try {
      setActingUser(world.a.guest);
      const res = await app.inject({ method: "GET", url: `/tasks/${taskId}/watchers` });
      expect(res.statusCode, `GUEST should keep task view, got ${res.statusCode}`).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe("POST /tasks/:taskId/watchers (spec 080 T120)", () => {
  it("answers the standard 404 to a stranger from another workspace and to a demo attacker", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    const app = await buildAuthzApp([tasksRoute]);
    try {
      for (const attacker of [world.b.owner, world.demo.user]) {
        setActingUser(attacker);
        expectRefused(await app.inject({ method: "POST", url: `/tasks/${taskId}/watchers`, payload: {} }));
      }
      expect(await prisma.taskWatcher.count({ where: { taskId } })).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("lets the owner and a plain member watch for themselves (201), and the owner watch for someone else", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    const app = await buildAuthzApp([tasksRoute]);
    try {
      setActingUser(world.a.member);
      const own = await app.inject({ method: "POST", url: `/tasks/${taskId}/watchers`, payload: {} });
      expect(own.statusCode).toBe(201);

      // The guest, not the member: the member already watches (above), and a repeat watch is a no-op.
      setActingUser(world.a.owner);
      const other = await app.inject({
        method: "POST",
        url: `/tasks/${taskId}/watchers`,
        payload: { userId: world.a.guest.id },
      });
      expect(other.statusCode).toBe(201);
      expect(await prisma.taskWatcher.count({ where: { taskId } })).toBe(2);
      expect(await prisma.taskWatcher.count({ where: { taskId, userId: world.a.guest.id } })).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("lets a GUEST watch for itself, but refuses (403) to add another person", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    const app = await buildAuthzApp([tasksRoute]);
    try {
      setActingUser(world.a.guest);
      const self = await app.inject({ method: "POST", url: `/tasks/${taskId}/watchers`, payload: {} });
      expect(self.statusCode, `GUEST watching itself should be 201, got ${self.statusCode}`).toBe(201);

      const other = await app.inject({
        method: "POST",
        url: `/tasks/${taskId}/watchers`,
        payload: { userId: world.a.member.id },
      });
      expectForbidden(other);
      expect(await prisma.taskWatcher.count({ where: { taskId, userId: world.a.member.id } })).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("refuses (422) to add someone who is not a member of the task's workspace", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    const app = await buildAuthzApp([tasksRoute]);
    try {
      setActingUser(world.a.owner);
      const res = await app.inject({
        method: "POST",
        url: `/tasks/${taskId}/watchers`,
        payload: { userId: world.b.owner.id },
      });
      expect(res.statusCode).toBe(422);
      expect(await prisma.taskWatcher.count({ where: { taskId, userId: world.b.owner.id } })).toBe(0);
    } finally {
      await app.close();
    }
  });
});

describe("DELETE /tasks/:taskId/watchers/:userId (spec 080 T120)", () => {
  it("answers the standard 404 to a stranger from another workspace", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    await prisma.taskWatcher.create({ data: { taskId, userId: world.a.member.id } });
    const app = await buildAuthzApp([tasksRoute]);
    try {
      setActingUser(world.b.owner);
      expectRefused(await app.inject({ method: "DELETE", url: `/tasks/${taskId}/watchers/${world.a.member.id}` }));
      expect(await prisma.taskWatcher.count({ where: { taskId } })).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("lets a GUEST remove itself, but refuses (403) to remove another watcher", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    await prisma.taskWatcher.create({ data: { taskId, userId: world.a.guest.id } });
    await prisma.taskWatcher.create({ data: { taskId, userId: world.a.member.id } });
    const app = await buildAuthzApp([tasksRoute]);
    try {
      setActingUser(world.a.guest);
      expectForbidden(await app.inject({ method: "DELETE", url: `/tasks/${taskId}/watchers/${world.a.member.id}` }));

      const self = await app.inject({ method: "DELETE", url: `/tasks/${taskId}/watchers/${world.a.guest.id}` });
      expect(self.statusCode, `GUEST removing itself should be 200, got ${self.statusCode}`).toBe(200);
      expect(dataOf(self)).toEqual({ deleted: true });
    } finally {
      await app.close();
    }
  });

  it("lets the owner remove another watcher", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedTask(world);
    await prisma.taskWatcher.create({ data: { taskId, userId: world.a.member.id } });
    const app = await buildAuthzApp([tasksRoute]);
    try {
      setActingUser(world.a.owner);
      const res = await app.inject({ method: "DELETE", url: `/tasks/${taskId}/watchers/${world.a.member.id}` });
      expect(res.statusCode).toBe(200);
      expect(await prisma.taskWatcher.count({ where: { taskId } })).toBe(0);
    } finally {
      await app.close();
    }
  });
});
