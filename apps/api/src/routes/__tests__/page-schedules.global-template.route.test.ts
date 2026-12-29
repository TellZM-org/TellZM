/**
 * Review-round tests for page-schedules on GLOBAL library templates (spec 078
 * page-tools family, found in a second review of the diff):
 *
 *   1. createSchedule (rightly) accepts a global template (workspaceId null),
 *      so the schedule's PATCH / trigger / DELETE must stay usable by the
 *      schedule's own members — the belongs-rule is satisfied by a global
 *      template too.
 *   2. A stranger of the workspace is still refused on every one of those.
 *   3. A schedule whose template row belongs to ANOTHER workspace (data that
 *      only direct writes can produce) stays refused for PATCH and trigger,
 *      but DELETE stays possible for the workspace's own members — deleting a
 *      bad schedule harms nobody and is how such data gets cleaned up.
 *
 * Seeding: the suite-wide beforeEach in src/__tests__/setup.ts truncates the
 * DB before every test, so the world is seeded per test via seedTwoWorkspaces,
 * exactly as page-tools.authz.route.test.ts does.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import pageSchedulesRoute from "../page-schedules.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([pageSchedulesRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

const sfx = (): string => Math.random().toString(36).slice(2, 9);

type Scoped = {
  world: TwoWorkspaceWorld;
  globalTemplateId: string;
  aScheduleId: string;
};

/** A global template + A's schedule on it, created through the API. */
async function seedGlobalSchedule(): Promise<Scoped> {
  const world = await seedTwoWorkspaces();
  const template = await prisma.pageTemplate.create({
    data: {
      workspaceId: null,
      name: "Global seeded template",
      authorId: world.a.owner.id,
      status: "published",
      currentVersion: 1,
      tags: [],
    },
  });
  await prisma.pageTemplateVersion.create({
    data: {
      templateId: template.id,
      version: 1,
      blocks: [
        { type: "paragraph", content: { text: "global body" } },
      ] as unknown as Prisma.InputJsonValue,
      variables: [] as unknown as Prisma.InputJsonValue,
      actions: [] as unknown as Prisma.InputJsonValue,
      conditions: [] as unknown as Prisma.InputJsonValue,
    },
  });
  const aWsUrl = `/workspaces/${world.a.workspace.id}/page-schedules`;
  setActingUser(world.a.owner);
  const created = await app.inject({
    method: "POST",
    url: aWsUrl,
    payload: {
      templateId: template.id,
      name: "schedule on global template",
      cronExpression: "0 6 * * *",
      timezone: "UTC",
      variableExpressions: {},
    },
  });
  expect(created.statusCode).toBe(201);
  const body = created.json() as { data: { id: string } };
  return { world, globalTemplateId: template.id, aScheduleId: body.data.id };
}

describe("page-schedules.route.ts — schedules on global library templates", () => {
  it("case 1: A's owner manages the schedule end to end (create, PATCH, trigger creates a page in A, DELETE)", async () => {
    const { world, aScheduleId } = await seedGlobalSchedule();
    const aWsId = world.a.workspace.id;
    const aWsUrl = `/workspaces/${aWsId}/page-schedules`;
    const pagesBefore = await prisma.page.count({ where: { workspaceId: aWsId } });
    setActingUser(world.a.owner);

    const patched = await app.inject({
      method: "PATCH",
      url: `/page-schedules/${aScheduleId}`,
      payload: { name: "renamed global schedule" },
    });
    expect(patched.statusCode).toBe(200);

    const triggered = await app.inject({
      method: "POST",
      url: `/page-schedules/${aScheduleId}/trigger`,
    });
    expect(triggered.statusCode).toBe(200);
    expect(await prisma.page.count({ where: { workspaceId: aWsId } })).toBe(pagesBefore + 1);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/page-schedules/${aScheduleId}`,
    });
    expect(deleted.statusCode).toBe(200);
    expect(await prisma.pageSchedule.count({ where: { id: aScheduleId } })).toBe(0);
  });

  it("another member cannot change, stop or delete it, but may run it now", async () => {
    const { world, aScheduleId } = await seedGlobalSchedule();
    const url = `/page-schedules/${aScheduleId}`;
    const refused = "Only the person who made this schedule, an owner or an admin can change it.";
    setActingUser(world.a.member);
    for (const payload of [{ isActive: false }, { takeOver: true }, { acceptVersionId: "x" }]) {
      const res = await app.inject({ method: "PATCH", url, payload });
      expect([res.statusCode, res.json<{ error: { message: string } }>().error.message]).toEqual([403, refused]);
    }
    expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(403);
    expect(await prisma.pageSchedule.findUnique({ where: { id: aScheduleId } })).toMatchObject({ isActive: true, createdById: world.a.owner.id });
    expect((await app.inject({ method: "POST", url: `${url}/trigger` })).statusCode).toBe(200);

    setActingUser(world.a.owner);
    expect((await app.inject({ method: "PATCH", url, payload: { takeOver: true } })).statusCode).toBe(409);
    expect((await app.inject({ method: "PATCH", url, payload: { cronExpression: "weekly" } })).statusCode).toBe(400);
  });

  it("case 2: B's owner is refused PATCH, trigger and DELETE; nothing changes", async () => {
    const { world, aScheduleId } = await seedGlobalSchedule();
    const aWsId = world.a.workspace.id;
    const pagesBefore = await prisma.page.count({ where: { workspaceId: aWsId } });
    const scheduleBefore = await prisma.pageSchedule.findUniqueOrThrow({ where: { id: aScheduleId } });
    setActingUser(world.b.owner);

    for (const request of [
      { method: "PATCH" as const, url: `/page-schedules/${aScheduleId}`, payload: { name: "defaced" } },
      { method: "POST" as const, url: `/page-schedules/${aScheduleId}/trigger` },
      { method: "DELETE" as const, url: `/page-schedules/${aScheduleId}` },
    ]) {
      const res = await app.inject(request);
      expect(res.statusCode, `${request.method} expected 404, got ${res.statusCode}`).toBe(404);
    }

    expect(await prisma.page.count({ where: { workspaceId: aWsId } })).toBe(pagesBefore);
    const scheduleAfter = await prisma.pageSchedule.findUniqueOrThrow({ where: { id: aScheduleId } });
    expect(scheduleAfter).toEqual(scheduleBefore);
  });

  it("case 3: a schedule whose template belongs to B — PATCH and trigger 404 for A's owner, DELETE succeeds", async () => {
    const world = await seedTwoWorkspaces();
    const aWsId = world.a.workspace.id;
    const bTemplate = await prisma.pageTemplate.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: "B template",
        authorId: world.b.owner.id,
        status: "published",
        currentVersion: 1,
        tags: [],
      },
    });
    const schedule = await prisma.pageSchedule.create({
      data: {
        workspaceId: aWsId,
        templateId: bTemplate.id,
        name: "poisoned schedule",
        cronExpression: "0 6 * * *",
        timezone: "UTC",
        variableExpressions: {},
        createdById: world.a.owner.id,
      },
    });
    const pagesBefore = await prisma.page.count({ where: { workspaceId: aWsId } });
    setActingUser(world.a.owner);

    const patched = await app.inject({
      method: "PATCH",
      url: `/page-schedules/${schedule.id}`,
      payload: { name: "renamed" },
    });
    expect(patched.statusCode).toBe(404);

    const triggered = await app.inject({
      method: "POST",
      url: `/page-schedules/${schedule.id}/trigger`,
    });
    expect(triggered.statusCode).toBe(404);
    expect(await prisma.page.count({ where: { workspaceId: aWsId } })).toBe(pagesBefore);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/page-schedules/${schedule.id}`,
    });
    expect(deleted.statusCode).toBe(200);
    expect(await prisma.pageSchedule.count({ where: { id: schedule.id } })).toBe(0);
  });
});
