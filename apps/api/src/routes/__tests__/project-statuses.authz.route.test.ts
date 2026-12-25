/**
 * T047 (spec 080, R14) — GET /projects/:projectId/statuses.
 *
 * The statuses a workflow step may use on a project: the standard ones plus
 * any other value its live tasks carry, each with a task count. The route is
 * a read of the project's own tasks, so the access rule is the project's
 * (requirePermission PROJECT VIEW on the URL project):
 *
 *   - a project in another workspace, a demo sandbox stranger and a missing id
 *     all answer the standard 404 — nothing about the project is confirmed;
 *   - the workspace's OWNER, a plain MEMBER and a GUEST (whose role default
 *     grants PROJECT VIEW) keep access;
 *   - the body lists the standard statuses and the non-standard value, with
 *     counts that leave out soft-deleted tasks.
 */
import { describe, it, expect, afterAll } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import projectsRoute from "../projects.route.js";
import {
  buildAuthzApp,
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

/** A project in A with tasks in a standard status, a non-standard one and one soft-deleted task. */
async function seedProject(world: TwoWorkspaceWorld): Promise<string> {
  const s = Math.random().toString(36).slice(2, 9);
  const project = await prisma.project.create({
    data: { workspaceId: world.a.workspace.id, name: `Statuses ${s}`, slug: `statuses-${s}` },
  });
  await prisma.projectMember.create({
    data: { projectId: project.id, userId: world.a.owner.id, role: "OWNER" },
  });
  const base = { projectId: project.id, workspaceId: world.a.workspace.id, creatorId: world.a.owner.id };
  await prisma.task.create({ data: { ...base, title: "first", status: "todo" } });
  await prisma.task.create({ data: { ...base, title: "second", status: "todo" } });
  await prisma.task.create({ data: { ...base, title: "stuck", status: "blocked" } });
  await prisma.task.create({ data: { ...base, title: "removed", status: "done", deletedAt: new Date() } });
  return project.id;
}

/** The `data` of a success envelope, read without a cast. */
function dataOf(res: HarnessResponse): unknown {
  const body = res.json();
  return typeof body === "object" && body !== null && "data" in body ? body.data : undefined;
}

describe("GET /projects/:projectId/statuses (spec 080 T047)", () => {
  it("answers the standard 404 to a stranger from another workspace, to a demo attacker and for a missing project", async () => {
    const world = await seedTwoWorkspaces();
    const projectId = await seedProject(world);
    const app = await buildAuthzApp([permissionPlugin, projectsRoute]);
    try {
      const url = `/projects/${projectId}/statuses`;
      for (const attacker of [world.b.owner, world.demo.user]) {
        setActingUser(attacker);
        expectRefused(await app.inject({ method: "GET", url }));
      }
      setActingUser(world.a.owner);
      expectRefused(await app.inject({ method: "GET", url: "/projects/does-not-exist/statuses" }));
    } finally {
      await app.close();
    }
  });

  it("keeps access for the owner and a plain member, listing standard statuses and the other values with counts", async () => {
    const world = await seedTwoWorkspaces();
    const projectId = await seedProject(world);
    const app = await buildAuthzApp([permissionPlugin, projectsRoute]);
    try {
      const fire = () => app.inject({ method: "GET", url: `/projects/${projectId}/statuses` });
      const { owner, member } = await runControls("project statuses", world, () => fire());
      for (const res of [owner, member]) {
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ value: "todo", standard: true, taskCount: 2 }),
            expect.objectContaining({ value: "in_progress", standard: true, taskCount: 0 }),
            expect.objectContaining({ value: "done", standard: true, taskCount: 0 }),
            expect.objectContaining({ value: "blocked", standard: false, taskCount: 1 }),
          ]),
        );
      }
    } finally {
      await app.close();
    }
  });

  it("answers a GUEST who was added to the project, and 404 to one who was not (spec 086)", async () => {
    const world = await seedTwoWorkspaces();
    const projectId = await seedProject(world);
    const app = await buildAuthzApp([permissionPlugin, projectsRoute]);
    try {
      setActingUser(world.a.guest);
      const fire = () => app.inject({ method: "GET", url: `/projects/${projectId}/statuses` });
      expect((await fire()).statusCode).toBe(404);
      await prisma.projectMember.create({ data: { projectId, userId: world.a.guest.id } });
      expect((await fire()).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
