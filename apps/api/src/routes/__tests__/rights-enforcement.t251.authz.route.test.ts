/**
 * Spec 078 T251 — GET /me/form-process-instances must show a caller the
 * process instances where they are assigned a step, even in workspaces where
 * their role lacks `view_processes` (a guest can still be assigned a step).
 *
 * Since the T223 access rules, this route filtered to workspaces where the
 * caller holds view_processes, so a step assignee with a guest role saw
 * nothing. Required behaviour (owner decision 2026-12-13):
 *   • a workspace where the caller lacks view_processes contributes exactly
 *     the instances where the caller is assigned a step (activeAssigneeIds),
 *   • a workspace where the caller holds view_processes is unchanged,
 *   • a removed or deactivated member still sees nothing,
 *   • search / pagination / total stay scoped to the visible rows.
 */
import { describe, it, expect, afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import formProcessRoutes from "../form-process.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectNoLeak,
  teardownAuthzHarness,
} from "./authz-harness.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

afterAll(async () => {
  await teardownAuthzHarness();
});

type Fixture = {
  tableId: string;
  formId: string;
  masterRecordId: string;
  ownerId: string;
};

async function seedFixture(wsId: string, ownerId: string): Promise<Fixture> {
  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: `T-${sfx()}`, createdById: ownerId },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: wsId,
      slug: `f-${sfx()}`,
      name: "Trigger",
      tableId: table.id,
      fields: json([]),
      fieldMappings: json({}),
      createdById: ownerId,
    },
  });
  const masterRecord = await prisma.baseRecord.create({
    data: { tableId: table.id, values: json({}), createdById: ownerId },
  });
  return { tableId: table.id, formId: form.id, masterRecordId: masterRecord.id, ownerId };
}

/** One instance whose template name + searchBlob carry `marker`. */
async function seedInstance(
  fixture: Fixture,
  wsId: string,
  marker: string,
  assigneeIds: string[],
): Promise<{ id: string }> {
  const tpl = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: wsId,
      name: `Proc ${marker}`,
      status: "PUBLISHED",
      triggerFormId: fixture.formId,
      triggerFormRef: "trigger",
      masterTableId: fixture.tableId,
      nodes: json([]),
      edges: json([]),
      createdById: fixture.ownerId,
    },
  });
  const inst = await prisma.formProcessInstance.create({
    data: {
      workspaceId: wsId,
      templateId: tpl.id,
      masterRecordId: fixture.masterRecordId,
      status: "IN_PROGRESS",
      triggeredById: fixture.ownerId,
      activeAssigneeIds: assigneeIds,
      // The engine rebuilds searchBlob from the template/master names on every
      // submission; seed it directly so the ?search= control matches.
      searchBlob: marker,
    },
  });
  return { id: inst.id };
}

type MeResponse = { data: { items: Array<{ id: string }>; total: number } };

describe("T251 — GET /me/form-process-instances shows a step assignee without view_processes", () => {
  it("a guest sees exactly the instances where they are assigned a step, and nothing else", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "view_processes" });
    const wsId = world.a.workspace.id;
    const fixture = await seedFixture(wsId, world.a.owner.id);
    const assigned = await seedInstance(fixture, wsId, world.secret, [world.a.guest.id]);
    const other = await seedInstance(fixture, wsId, `${world.secret}-other`, [world.a.owner.id]);

    const app = await buildAuthzApp([formProcessRoutes]);
    try {
      setActingUser(world.a.guest);
      const res = await app.inject({ method: "GET", url: "/me/form-process-instances" });
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as MeResponse;
      expect(body.data.items.map((i) => i.id)).toEqual([assigned.id]);
      expect(body.data.total).toBe(1);
      expect(res.body).toContain(world.secret);
      expectNoLeak(res, `${world.secret}-other`, [other.id]);

      // The `limited` member also lacks view_processes and is assigned nothing.
      setActingUser(world.a.limited);
      const none = await app.inject({ method: "GET", url: "/me/form-process-instances" });
      expect(none.statusCode, none.body).toBe(200);
      const noneBody = none.json() as MeResponse;
      expect(noneBody.data.items).toHaveLength(0);
      expect(noneBody.data.total).toBe(0);
      expectNoLeak(none, world.secret, [assigned.id, other.id]);
    } finally {
      await app.close();
    }
  });

  it("a deactivated member sees nothing from the workspace even when assigned a step", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "view_processes" });
    const wsId = world.a.workspace.id;
    const fixture = await seedFixture(wsId, world.a.owner.id);

    const s = sfx();
    const deactivated = await prisma.user.create({
      data: { clerkId: `de_${s}`, email: `de-${s}@local`, name: "Deactivated" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: wsId, userId: deactivated.id, role: "GUEST", isActive: false },
    });
    await seedInstance(fixture, wsId, world.secret, [deactivated.id]);

    const app = await buildAuthzApp([formProcessRoutes]);
    try {
      setActingUser(deactivated);
      const res = await app.inject({ method: "GET", url: "/me/form-process-instances" });
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as MeResponse;
      expect(body.data.items).toHaveLength(0);
      expect(body.data.total).toBe(0);
      expectNoLeak(res, world.secret);
    } finally {
      await app.close();
    }
  });

  it("search, pagination and total count stay scoped to the visible rows", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "view_processes" });
    const wsId = world.a.workspace.id;
    const fixture = await seedFixture(wsId, world.a.owner.id);
    const mine1 = await seedInstance(fixture, wsId, `${world.secret}-one`, [world.a.guest.id]);
    const mine2 = await seedInstance(fixture, wsId, `${world.secret}-two`, [world.a.guest.id]);
    await seedInstance(fixture, wsId, `${world.secret}-other`, [world.a.owner.id]);

    const app = await buildAuthzApp([formProcessRoutes]);
    try {
      setActingUser(world.a.guest);

      // Search matching all three blobs returns only the two assigned rows —
      // the hidden one is absent from items AND from total.
      const searched = await app.inject({
        method: "GET",
        url: `/me/form-process-instances?search=${encodeURIComponent(world.secret)}`,
      });
      expect(searched.statusCode, searched.body).toBe(200);
      const searchedBody = searched.json() as MeResponse;
      expect(searchedBody.data.items.map((i) => i.id).sort()).toEqual([mine1.id, mine2.id].sort());
      expect(searchedBody.data.total).toBe(2);
      expectNoLeak(searched, `${world.secret}-other`);

      // limit=1 pages the visible rows; total never counts hidden instances.
      const paged = await app.inject({
        method: "GET",
        url: "/me/form-process-instances?limit=1",
      });
      expect(paged.statusCode, paged.body).toBe(200);
      const pagedBody = paged.json() as MeResponse;
      expect(pagedBody.data.items).toHaveLength(1);
      expect([mine1.id, mine2.id]).toContain(pagedBody.data.items[0]!.id);
      expect(pagedBody.data.total).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("controls: a workspace where the caller holds view_processes is unchanged", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "view_processes" });
    const wsId = world.a.workspace.id;
    const fixture = await seedFixture(wsId, world.a.owner.id);
    const assigned = await seedInstance(fixture, wsId, `${world.secret}-one`, [world.a.guest.id]);
    const unassigned = await seedInstance(fixture, wsId, `${world.secret}-two`, []);

    const app = await buildAuthzApp([formProcessRoutes]);
    try {
      for (const actor of [world.a.owner, world.a.member]) {
        setActingUser(actor);
        const res = await app.inject({ method: "GET", url: "/me/form-process-instances" });
        expect(res.statusCode, res.body).toBe(200);
        const body = res.json() as MeResponse;
        expect(body.data.items.map((i) => i.id).sort()).toEqual([assigned.id, unassigned.id].sort());
        expect(body.data.total).toBe(2);
      }
    } finally {
      await app.close();
    }
  });

  it("mixed: all instances of a view_processes workspace plus only assigned ones elsewhere", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "view_processes" });
    const fixtureA = await seedFixture(world.a.workspace.id, world.a.owner.id);
    const assignedA = await seedInstance(fixtureA, world.a.workspace.id, `${world.secret}-a`, [world.a.guest.id]);
    const otherA = await seedInstance(fixtureA, world.a.workspace.id, `${world.secret}-other`, [world.a.owner.id]);

    // The guest of A is a plain member of B, where they hold view_processes.
    const memberRoleB = await prisma.workspaceRole.findUniqueOrThrow({
      where: {
        workspaceId_name: {
          workspaceId: world.b.workspace.id,
          name: BUILT_IN_ROLE_DEFAULTS.MEMBER.name,
        },
      },
    });
    await prisma.workspaceMember.create({
      data: {
        workspaceId: world.b.workspace.id,
        userId: world.a.guest.id,
        role: "MEMBER",
        isActive: true,
        roleId: memberRoleB.id,
      },
    });
    const fixtureB = await seedFixture(world.b.workspace.id, world.b.owner.id);
    const inB = await seedInstance(fixtureB, world.b.workspace.id, `${world.secret}-b`, [world.b.owner.id]);

    const app = await buildAuthzApp([formProcessRoutes]);
    try {
      setActingUser(world.a.guest);
      const res = await app.inject({ method: "GET", url: "/me/form-process-instances" });
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as MeResponse;
      expect(body.data.items.map((i) => i.id).sort()).toEqual([assignedA.id, inB.id].sort());
      expect(body.data.total).toBe(2);
      expectNoLeak(res, `${world.secret}-other`, [otherA.id]);
    } finally {
      await app.close();
    }
  });
});
