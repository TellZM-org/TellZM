/** The radar changes routines and presets of other people only as far as "Manage Routines" reaches (spec 088). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import radarRoute from "../radar.route.js";
import { buildAuthzApp, expectForbidden, expectUnchanged, seedTwoWorkspaces, setActingUser, snapshotRows, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow } from "./authz-harness.js";

let app: FastifyInstance;
let world: TwoWorkspaceWorld;

beforeAll(async () => {
  app = await buildAuthzApp([radarRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  world = await seedTwoWorkspaces();
});

const url = (path: string) => `/workspaces/${world.a.workspace.id}/radar${path}`;

describe("presets", () => {
  const presetOf = (maker: UserRow) =>
    prisma.radarFilterPreset.create({ data: { workspaceId: world.a.workspace.id, name: `Preset of ${maker.name}`, config: {}, createdById: maker.id } });

  it("a member changes and deletes their own, not a colleague's", async () => {
    const [mine, theirs] = [await presetOf(world.a.member), await presetOf(world.a.limited)];
    setActingUser(world.a.member);

    const before = await snapshotRows({ preset: () => prisma.radarFilterPreset.findUniqueOrThrow({ where: { id: theirs.id } }) });
    expectForbidden(await app.inject({ method: "PATCH", url: url(`/presets/${theirs.id}`), payload: { name: "Changed" } }));
    expectForbidden(await app.inject({ method: "DELETE", url: url(`/presets/${theirs.id}`) }));
    await expectUnchanged(before);

    expect((await app.inject({ method: "PATCH", url: url(`/presets/${mine.id}`), payload: { name: "Changed" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: url(`/presets/${mine.id}`) })).statusCode).toBe(200);
    setActingUser(world.a.owner);
    expect((await app.inject({ method: "DELETE", url: url(`/presets/${theirs.id}`) })).statusCode).toBe(200);
  });
});

describe("ticking off a day", () => {
  const routineOf = (creatorId: string, more: { deletedAt?: Date; assigneeId?: string; participantId?: string } = {}) =>
    prisma.routine.create({
      data: {
        workspaceId: world.a.workspace.id, name: "Routine", frequency: "DAILY", startDate: new Date(), creatorId, deletedAt: more.deletedAt ?? null,
        tasks: { create: { title: "Step", assigneeId: more.assigneeId ?? null } },
        ...(more.participantId ? { participants: { create: { userId: more.participantId } } } : {}),
      },
    });
  const tick = (routineId: string) =>
    app.inject({ method: "POST", url: url("/toggle"), payload: { routineId, date: new Date().toISOString().slice(0, 10), completed: true } });

  it("a member ticks their own routine and those they take part in or have a step of", async () => {
    const { member, limited } = world.a;
    setActingUser(member);
    for (const routine of [
      await routineOf(member.id),
      await routineOf(limited.id, { participantId: member.id }),
      await routineOf(limited.id, { assigneeId: member.id }),
    ]) {
      const res = await tick(routine.id);
      expect(res.statusCode, res.body).toBe(200);
    }
  });

  it("not a routine that is only a colleague's, and nobody a deleted one", async () => {
    const theirs = await routineOf(world.a.limited.id);
    const gone = await routineOf(world.a.member.id, { deletedAt: new Date() });
    setActingUser(world.a.member);
    const refused = await tick(theirs.id);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.body).toContain("only for your own routines");
    expect((await tick(gone.id)).statusCode).toBe(404);
    expect(await prisma.routineRun.count()).toBe(0);
    setActingUser(world.a.owner);
    expect((await tick(theirs.id)).statusCode).toBe(200);
  });

  it("the radar says who holds the step, so that the screen offers what the server allows", async () => {
    const held = await routineOf(world.a.limited.id, { assigneeId: world.a.member.id });
    const free = await routineOf(world.a.limited.id);
    setActingUser(world.a.member);
    const res = await app.inject({ method: "GET", url: url("") });
    expect(res.statusCode, res.body).toBe(200);
    const holders = Object.fromEntries((res.json().data.daily as { routine: { id: string; stepHolderId: string | null } }[]).map((i) => [i.routine.id, i.routine.stepHolderId]));
    expect(holders).toEqual({ [held.id]: world.a.member.id, [free.id]: null });
  });
});
