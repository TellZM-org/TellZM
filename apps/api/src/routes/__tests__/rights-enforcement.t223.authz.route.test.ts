/**
 * Spec 078 T223 — rights named in contracts/access-control.md §2a that were
 * not enforced:
 *   1. routines: view_routines on reads, manage_routines on writes
 *   2. reports: view_reports on reads, manage_reports on writes, create_reports on duplicate
 *   3. GET /me/form-process-instances: requires view_processes per workspace
 *   4. GET /projects/:projectId/members: requires view_members
 *   5. base-records writes: guests may not write data-table records (owner
 *      decision 2026-12-13); reads stay open to active members including guest
 *
 * Every refusal case is paired with controls confirming that A's owner and A's
 * plain member keep their access.
 */
import { describe, it, expect, afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import routinesRoute from "../routines.route.js";
import reportsRoute from "../reports.route.js";
import formProcessRoutes from "../form-process.route.js";
import projectsRoute from "../projects.route.js";
import baseRecordsRoute from "../base-records.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectForbidden,
  expectRefused,
  expectNoLeak,
  teardownAuthzHarness,
} from "./authz-harness.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

afterAll(async () => {
  await teardownAuthzHarness();
});

describe("T223 — routines (view_routines / manage_routines)", () => {
  async function seedRoutine(lacksCapability: "view_routines" | "manage_routines") {
    const world = await seedTwoWorkspaces({ lacksCapability });
    const routine = await prisma.routine.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `Routine ${world.secret}`,
        frequency: "DAILY",
        startDate: new Date(),
        creatorId: world.a.member.id, // the plain member's own: manage_routines is "own" on the Member role
        tasks: { create: [{ title: "Step 1", sortOrder: 0 }] },
      },
      include: { tasks: true },
    });
    const run = await prisma.routineRun.create({
      data: {
        routineId: routine.id,
        status: "IN_PROGRESS",
        scheduledAt: new Date(),
      },
    });
    return { world, routine, run };
  }

  it("refuses a member lacking view_routines on routine read routes while plain member keeps access", async () => {
    const { world, routine } = await seedRoutine("view_routines");
    const app = await buildAuthzApp([permissionPlugin, routinesRoute]);
    try {
      const readUrls = [
        `/workspaces/${world.a.workspace.id}/routines`,
        `/routines/${routine.id}`,
        `/routines/${routine.id}/runs`,
        `/routines/${routine.id}/metrics`,
      ];
      for (const url of readUrls) {
        setActingUser(world.a.limited);
        const denied = await app.inject({ method: "GET", url });
        expectForbidden(denied);
        expectNoLeak(denied, world.secret);

        setActingUser(world.a.member);
        const ok = await app.inject({ method: "GET", url });
        expect(ok.statusCode, `plain member control failed for GET ${url}: ${ok.body}`).toBe(200);
      }
    } finally {
      await app.close();
    }
  });

  it("refuses a guest and a member lacking manage_routines on routine write routes while plain member keeps access", async () => {
    const { world, routine, run } = await seedRoutine("manage_routines");
    const app = await buildAuthzApp([permissionPlugin, routinesRoute]);
    try {
      const writeCalls = [
        { method: "PATCH" as const, url: `/routines/${routine.id}`, payload: { name: "Renamed" } },
        { method: "POST" as const, url: `/routines/${routine.id}/tasks`, payload: { title: "New task" } },
        { method: "POST" as const, url: `/routines/${routine.id}/runs`, payload: {} },
        { method: "POST" as const, url: `/routines/${routine.id}/runs/${run.id}/skip`, payload: {} },
      ];

      for (const req of writeCalls) {
        for (const actor of [world.a.guest, world.a.limited]) {
          setActingUser(actor);
          const denied = await app.inject(req);
          expectForbidden(denied);
        }
      }

      // Controls: plain member keeps non-DELETE routine writes
      setActingUser(world.a.member);
      const patchOk = await app.inject({
        method: "PATCH",
        url: `/routines/${routine.id}`,
        payload: { name: "Member Renamed" },
      });
      expect(patchOk.statusCode, patchOk.body).toBe(200);

      const addTaskOk = await app.inject({
        method: "POST",
        url: `/routines/${routine.id}/tasks`,
        payload: { title: "Member task" },
      });
      expect(addTaskOk.statusCode, addTaskOk.body).toBe(201);
    } finally {
      await app.close();
    }
  });
});

describe("T223 — reports (view_reports / manage_reports)", () => {
  async function seedReport(lacksCapability: "view_reports" | "manage_reports") {
    const world = await seedTwoWorkspaces({ lacksCapability });
    const report = await prisma.report.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `Report ${world.secret}`,
        createdById: world.a.member.id,
      },
    });
    return { world, report };
  }

  it("refuses a member lacking view_reports on report read routes while plain member keeps access", async () => {
    const { world, report } = await seedReport("view_reports");
    const app = await buildAuthzApp([reportsRoute]);
    try {
      const readReqs = [
        { method: "GET" as const, url: `/workspaces/${world.a.workspace.id}/reports` },
        { method: "GET" as const, url: `/reports/${report.id}` },
        { method: "POST" as const, url: `/reports/${report.id}/data`, payload: { widgetConfigs: [] } },
        { method: "POST" as const, url: `/reports/${report.id}/export/csv`, payload: {} },
      ];
      for (const req of readReqs) {
        setActingUser(world.a.limited);
        const denied = await app.inject(req);
        expectForbidden(denied);
        expectNoLeak(denied, world.secret);

        setActingUser(world.a.member);
        const ok = await app.inject(req);
        expect(ok.statusCode, `plain member control failed for ${req.method} ${req.url}: ${ok.body}`).toBe(200);
      }
    } finally {
      await app.close();
    }
  });

  it("refuses a guest and a member lacking manage_reports on duplicate/update; a copy needs create_reports; plain member keeps update", async () => {
    const { world, report } = await seedReport("manage_reports");
    const app = await buildAuthzApp([reportsRoute]);
    try {
      for (const actor of [world.a.guest, world.a.limited]) {
        setActingUser(actor);
        expectForbidden(await app.inject({ method: "POST", url: `/reports/${report.id}/duplicate` }));
        expectForbidden(
          await app.inject({ method: "PATCH", url: `/reports/${report.id}`, payload: { name: "X" } }),
        );
      }

      // A copy is a new report: it asks create_reports, which the built-in Member role does not hold
      // (spec 081 proof walk). The owner may copy; the plain member keeps editing their own report.
      setActingUser(world.a.member);
      expectForbidden(await app.inject({ method: "POST", url: `/reports/${report.id}/duplicate` }));
      setActingUser(world.a.owner);
      const dupOk = await app.inject({ method: "POST", url: `/reports/${report.id}/duplicate` });
      expect(dupOk.statusCode, dupOk.body).toBe(201);
      setActingUser(world.a.member);
      const patchOk = await app.inject({
        method: "PATCH",
        url: `/reports/${report.id}`,
        payload: { name: "Updated Report" },
      });
      expect(patchOk.statusCode, patchOk.body).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe("T223 — GET /me/form-process-instances (view_processes)", () => {
  it("hides instances of a workspace where caller lacks view_processes (guest & limited), while plain member sees them", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "view_processes" });
    const wsId = world.a.workspace.id;
    const table = await prisma.baseTable.create({
      data: { workspaceId: wsId, name: `T-${sfx()}`, createdById: world.a.owner.id },
    });
    const form = await prisma.form.create({
      data: {
        workspaceId: wsId,
        slug: `f-${sfx()}`,
        name: "Trigger",
        tableId: table.id,
        fields: json([]),
        fieldMappings: json({}),
        createdById: world.a.owner.id,
      },
    });
    const tpl = await prisma.formProcessTemplate.create({
      data: {
        workspaceId: wsId,
        name: `Proc ${world.secret}`,
        status: "PUBLISHED",
        triggerFormId: form.id,
        triggerFormRef: "trigger",
        masterTableId: table.id,
        nodes: json([]),
        edges: json([]),
        createdById: world.a.owner.id,
      },
    });
    const masterRecord = await prisma.baseRecord.create({
      data: { tableId: table.id, values: json({}), createdById: world.a.owner.id },
    });
    await prisma.formProcessInstance.create({
      data: {
        workspaceId: wsId,
        templateId: tpl.id,
        masterRecordId: masterRecord.id,
        status: "IN_PROGRESS",
        triggeredById: world.a.owner.id,
        // The engine rebuilds searchBlob from the template/master names on
        // every submission; seed it directly so the ?search= control matches.
        searchBlob: world.secret,
      },
    });

    const app = await buildAuthzApp([formProcessRoutes]);
    try {
      const url = `/me/form-process-instances?search=${encodeURIComponent(world.secret)}`;

      for (const actor of [world.a.guest, world.a.limited]) {
        setActingUser(actor);
        const res = await app.inject({ method: "GET", url });
        expect(res.statusCode).toBe(200);
        expectNoLeak(res, world.secret);
        expect((res.json() as { data: { items: unknown[]; total: number } }).data.items).toHaveLength(0);
      }

      // Controls: owner and plain member still see the instance
      for (const actor of [world.a.owner, world.a.member]) {
        setActingUser(actor);
        const res = await app.inject({ method: "GET", url });
        expect(res.statusCode, res.body).toBe(200);
        expect(res.body).toContain(world.secret);
      }
    } finally {
      await app.close();
    }
  });
});

describe("T223 — GET /projects/:projectId/members (view_members)", () => {
  it("refuses guest and member lacking view_members with 403 while plain member keeps access", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "view_members" });
    const project = await prisma.project.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `P-${sfx()}`,
        slug: `p-${sfx()}`,
        members: { create: [{ userId: world.a.owner.id, role: "OWNER" }, { userId: world.a.guest.id, role: "GUEST" }] },
      },
    });

    const app = await buildAuthzApp([permissionPlugin, projectsRoute]);
    try {
      for (const actor of [world.a.guest, world.a.limited]) {
        setActingUser(actor);
        const denied = await app.inject({ method: "GET", url: `/projects/${project.id}/members` });
        expectForbidden(denied);
      }

      for (const actor of [world.a.owner, world.a.member]) {
        setActingUser(actor);
        const ok = await app.inject({ method: "GET", url: `/projects/${project.id}/members` });
        expect(ok.statusCode, ok.body).toBe(200);
      }
    } finally {
      await app.close();
    }
  });
});

describe("T223 — data-table record writes refuse GUEST (owner decision 2026-12-13)", () => {
  it("closes the table to GUEST on all 7 base-record write routes and the reads, and allows MEMBER writes", async () => {
    const world = await seedTwoWorkspaces();
    const wsId = world.a.workspace.id;

    const table = await prisma.baseTable.create({
      data: { workspaceId: wsId, name: `Tbl ${sfx()}`, createdById: world.a.owner.id },
    });
    const field = await prisma.baseField.create({
      data: { tableId: table.id, name: "Rel", type: "relation", config: json({ targetTableId: table.id }), position: 0 },
    });
    const rec1 = await prisma.baseRecord.create({
      data: { tableId: table.id, values: json({}), createdById: world.a.owner.id },
    });
    const rec2 = await prisma.baseRecord.create({
      data: { tableId: table.id, values: json({}), createdById: world.a.owner.id },
    });
    const deletedRec = await prisma.baseRecord.create({
      data: { tableId: table.id, values: json({}), createdById: world.a.owner.id, deletedAt: new Date() },
    });
    const link = await prisma.baseRecordLink.create({
      data: { fieldId: field.id, sourceRecordId: rec1.id, targetRecordId: rec2.id },
    });

    const app = await buildAuthzApp([baseRecordsRoute]);
    try {
      // A table is closed to guests (services/base/table-access.ts)
      setActingUser(world.a.guest);
      expectRefused(await app.inject({ method: "GET", url: `/base-tables/${table.id}/records` }));
      expectRefused(await app.inject({ method: "GET", url: `/base-records/${rec1.id}` }));

      // And so are its writes
      expectRefused(
        await app.inject({
          method: "POST",
          url: `/base-tables/${table.id}/records`,
          payload: { values: {} },
        }),
      );
      expectRefused(
        await app.inject({
          method: "PATCH",
          url: `/base-records/${rec1.id}`,
          payload: { values: {} },
        }),
      );
      expectRefused(await app.inject({ method: "DELETE", url: `/base-records/${rec1.id}` }));
      expectRefused(await app.inject({ method: "POST", url: `/base-records/${deletedRec.id}/restore` }));
      expectRefused(
        await app.inject({
          method: "POST",
          url: "/base-records/bulk",
          payload: { sourceKind: "custom", sourceId: table.id, operations: [{ op: "create", values: {} }] },
        }),
      );
      expectRefused(
        await app.inject({
          method: "POST",
          url: `/base-records/${rec1.id}/links`,
          payload: { fieldId: field.id, targetRecordId: rec2.id },
        }),
      );
      expectRefused(
        await app.inject({
          method: "DELETE",
          url: `/base-records/${rec1.id}/links/${link.id}`,
        }),
      );

      // Verify DB unchanged after guest attempts
      expect(await prisma.baseRecord.count({ where: { tableId: table.id } })).toBe(3);
      expect(await prisma.baseRecordLink.count({ where: { id: link.id } })).toBe(1);

      // Controls: plain MEMBER can create, patch, bulk, link, unlink, delete, restore
      setActingUser(world.a.member);
      const created = await app.inject({
        method: "POST",
        url: `/base-tables/${table.id}/records`,
        payload: { values: {} },
      });
      expect(created.statusCode, created.body).toBe(201);
      const newId = (created.json() as { data: { id: string } }).data.id;

      expect(
        (await app.inject({ method: "PATCH", url: `/base-records/${newId}`, payload: { values: {} } })).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/base-records/bulk",
            payload: { sourceKind: "custom", sourceId: table.id, operations: [{ op: "create", values: {} }] },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/base-records/${newId}/links`,
            payload: { fieldId: field.id, targetRecordId: rec2.id },
          })
        ).statusCode,
      ).toBe(201);
      expect((await app.inject({ method: "DELETE", url: `/base-records/${rec1.id}/links/${link.id}` })).statusCode).toBe(200);
      expect((await app.inject({ method: "DELETE", url: `/base-records/${newId}` })).statusCode).toBe(204);
      expect((await app.inject({ method: "POST", url: `/base-records/${newId}/restore` })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
