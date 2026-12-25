/**
 * Cross-workspace access-control tests — cross-entity links + project custom
 * fields (spec 078, T024; contracts/access-control.md §1, §2, §2a, §4, §6).
 *
 * Family under test (6 routes):
 *   cross-entity.route.ts
 *     POST   /cross-entity-links
 *     GET    /cross-entity-links?recordId&fieldId
 *     GET    /cross-entity-links?entityType&entityId&workspaceId
 *     DELETE /cross-entity-links/:linkId
 *   custom-fields.route.ts (the three routes that take a field or task from
 *   another project):
 *     POST /projects/:projectId/custom-fields/reorder
 *     PATCH /tasks/:taskId/custom-fields/:fieldId
 *     PATCH /custom-fields/:fieldId/values
 *
 * Rights (access-control.md §2a): cross-entity links — read = active member,
 * write = member other than guest. Custom fields — the field and the task must
 * belong to the same project (no capability key exists for this family).
 *
 * EXPECTED STATE TODAY: the cross-entity routes are unguarded, so every
 * cross-entity attack case below is EXPECTED TO FAIL right now. The
 * custom-field write routes already refuse outsiders and demo users at the
 * service layer with 403 FORBIDDEN — that existing refusal is accepted for
 * them (`expectRefused403or404`), so their outsider/demo cases and the
 * "(A's task, B's field)" id-mixing case pass today; the remaining custom-field
 * id-mixing cases (the same-project holes that get a 2xx today) fail. These
 * tests are the proof the future guards must satisfy:
 *   - an outsider (owner of unrelated workspace B) and a demo-session attacker
 *     are refused (404 + standard NOT_FOUND envelope where the route is
 *     unguarded today; 403/404 is accepted where a service-level check already
 *     refuses), no A data in the body, and A's rows byte-identical afterwards;
 *   - a legitimate member of B cannot mix B's own parent row with A's child id
 *     (or vice versa) — refusal + A unchanged;
 *   - a GUEST of A is refused A's cross-entity writes with 403 FORBIDDEN;
 *   - controls: A's owner and A's plain member keep access (2xx) — these MUST
 *     pass today. A failed control means the seed or request body is wrong.
 *
 * Seeding note: the suite-wide beforeEach (src/__tests__/setup.ts resetDb)
 * truncates the DB before every test, so the world is seeded in a
 * per-describe beforeEach rather than beforeAll — beforeAll seeding would be
 * wiped before the first test ran.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import crossEntityRoute from "../cross-entity.route.js";
import customFieldsRoute from "../custom-fields.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  runControls,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { HarnessResponse, TwoWorkspaceWorld } from "./authz-harness.js";

/**
 * The relaxed refusal for routes a service-level membership check already
 * guards (the three custom-fields routes return 403 FORBIDDEN to outsiders
 * today): 403 or the contract's 404, always an error envelope, never a 2xx.
 * Cases that get a 2xx today keep the strict `expectRefused`.
 */
function expectRefused403or404(res: HarnessResponse): void {
  expect(
    [403, 404],
    `expected 403 (existing service-level refusal) or 404 (contract refusal), got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toContain(res.statusCode);
  expect(
    res.body.includes('"success":false'),
    `expected an error envelope, got ${res.body.slice(0, 200)}`,
  ).toBe(true);
}

// ─── App: one for the whole file ─────────────────────────────────────────────

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([crossEntityRoute, customFieldsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

// ─── Cross-entity link seeding ───────────────────────────────────────────────

type CrossEntityRows = {
  aProjectId: string;
  aTaskId: string;
  aTableId: string;
  aPrimaryFieldId: string;
  aRelFieldId: string;
  aRecordId: string;
  aLinkId: string;
  bRelFieldId: string;
  bRecordId: string;
};

/** `world.secret` is planted into every A row's text so any leak is detectable. */
async function seedCrossEntityRows(world: TwoWorkspaceWorld): Promise<CrossEntityRows> {
  const s = Math.random().toString(36).slice(2, 9);
  const mark = world.secret;
  const aWsId = world.a.workspace.id;
  const bWsId = world.b.workspace.id;
  const aOwnerId = world.a.owner.id;
  const bOwnerId = world.b.owner.id;

  const aProject = await prisma.project.create({
    data: { workspaceId: aWsId, name: `${mark}-PROJECT`, slug: `pr-a-${s}` },
  });
  const aTask = await prisma.task.create({
    data: {
      projectId: aProject.id,
      workspaceId: aWsId,
      title: `${mark}-TASK`,
      status: "TODO",
      creatorId: aOwnerId,
    },
  });
  const aTable = await prisma.baseTable.create({
    data: { workspaceId: aWsId, name: `${mark}-TABLE`, createdById: aOwnerId },
  });
  const aPrimary = await prisma.baseField.create({
    data: {
      tableId: aTable.id,
      name: "Name",
      type: "text",
      config: {} as Prisma.InputJsonValue,
      position: 0,
      isPrimary: true,
    },
  });
  const aRel = await prisma.baseField.create({
    data: {
      tableId: aTable.id,
      name: `${mark}-FIELD`,
      type: "relation",
      config: {} as Prisma.InputJsonValue,
      position: 1,
    },
  });
  const aRecord = await prisma.baseRecord.create({
    data: {
      tableId: aTable.id,
      createdById: aOwnerId,
      values: { [aPrimary.id]: `${mark}-RECORD` } as Prisma.InputJsonValue,
    },
  });
  const aLink = await prisma.crossEntityLink.create({
    data: {
      recordId: aRecord.id,
      fieldId: aRel.id,
      entityType: "task",
      entityId: aTask.id,
      metadata: { note: `${mark}-LINK` } as Prisma.InputJsonValue,
    },
  });

  // Workspace B's own relation field + record — the parent side of the
  // id-mixing attacks (a legitimate member of B pairing B's parent with A's row).
  const bTable = await prisma.baseTable.create({
    data: { workspaceId: bWsId, name: "B table", createdById: bOwnerId },
  });
  const bRel = await prisma.baseField.create({
    data: {
      tableId: bTable.id,
      name: "B relation",
      type: "relation",
      config: {} as Prisma.InputJsonValue,
      position: 0,
    },
  });
  const bRecord = await prisma.baseRecord.create({
    data: { tableId: bTable.id, createdById: bOwnerId, values: {} as Prisma.InputJsonValue },
  });

  return {
    aProjectId: aProject.id,
    aTaskId: aTask.id,
    aTableId: aTable.id,
    aPrimaryFieldId: aPrimary.id,
    aRelFieldId: aRel.id,
    aRecordId: aRecord.id,
    aLinkId: aLink.id,
    bRelFieldId: bRel.id,
    bRecordId: bRecord.id,
  };
}

/** Recreate A's seeded link row (same explicit id) — for DELETE controls, which consume it. */
async function recreateALink(world: TwoWorkspaceWorld, rows: CrossEntityRows): Promise<void> {
  await prisma.crossEntityLink.deleteMany({ where: { id: rows.aLinkId } });
  await prisma.crossEntityLink.create({
    data: {
      id: rows.aLinkId,
      recordId: rows.aRecordId,
      fieldId: rows.aRelFieldId,
      entityType: "task",
      entityId: rows.aTaskId,
      metadata: { note: `${world.secret}-LINK` } as Prisma.InputJsonValue,
    },
  });
}

// ─── Custom-field seeding ────────────────────────────────────────────────────

type CustomFieldRows = {
  aProjectId: string;
  aFieldId: string;
  aTaskId: string;
  bProjectId: string;
  bFieldId: string;
  bTaskId: string;
};

async function seedCustomFieldRows(world: TwoWorkspaceWorld): Promise<CustomFieldRows> {
  const s = Math.random().toString(36).slice(2, 9);
  const mark = world.secret;
  const aWsId = world.a.workspace.id;
  const aOwnerId = world.a.owner.id;
  const bWsId = world.b.workspace.id;
  const bOwnerId = world.b.owner.id;

  const aProject = await prisma.project.create({
    data: { workspaceId: aWsId, name: `${mark}-PROJECT`, slug: `pr-a-${s}` },
  });
  const aField = await prisma.customField.create({
    data: { projectId: aProject.id, name: `${mark}-FIELD`, type: "TEXT" },
  });
  const aTask = await prisma.task.create({
    data: {
      projectId: aProject.id,
      workspaceId: aWsId,
      title: `${mark}-TASK`,
      status: "TODO",
      creatorId: aOwnerId,
    },
  });

  const bProject = await prisma.project.create({
    data: { workspaceId: bWsId, name: "B project", slug: `pr-b-${s}` },
  });
  const bField = await prisma.customField.create({
    data: { projectId: bProject.id, name: "B field", type: "TEXT" },
  });
  const bTask = await prisma.task.create({
    data: {
      projectId: bProject.id,
      workspaceId: bWsId,
      title: "B task",
      status: "TODO",
      creatorId: bOwnerId,
    },
  });

  return {
    aProjectId: aProject.id,
    aFieldId: aField.id,
    aTaskId: aTask.id,
    bProjectId: bProject.id,
    bFieldId: bField.id,
    bTaskId: bTask.id,
  };
}

// ═══ cross-entity.route.ts ═══════════════════════════════════════════════════

describe("cross-entity.route.ts — cross-workspace access control", () => {
  let world: TwoWorkspaceWorld;
  let rows: CrossEntityRows;

  const aWsId = () => world.a.workspace.id;
  const bWsId = () => world.b.workspace.id;
  const victimIds = () => [
    rows.aTableId,
    rows.aProjectId,
    rows.aRecordId,
    rows.aRelFieldId,
    rows.aTaskId,
    rows.aLinkId,
  ];

  /** The outsider/demo attack body: every id belongs to workspace A. */
  const aLinkBody = () => ({
    recordId: rows.aRecordId,
    fieldId: rows.aRelFieldId,
    entityType: "task",
    entityId: rows.aTaskId,
    metadata: { planted: true },
  });

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    rows = await seedCrossEntityRows(world);
  });

  describe("attacks", () => {
    it("[cross-entity.route.ts] POST /cross-entity-links — outsider refused", async () => {
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        record: () => prisma.baseRecord.findUnique({ where: { id: rows.aRecordId } }),
        relField: () => prisma.baseField.findUnique({ where: { id: rows.aRelFieldId } }),
        task: () => prisma.task.findUnique({ where: { id: rows.aTaskId } }),
        linkCount: () => prisma.crossEntityLink.count({ where: { recordId: rows.aRecordId } }),
      });
      const res = await app.inject({ method: "POST", url: "/cross-entity-links", payload: aLinkBody() });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[cross-entity.route.ts] POST /cross-entity-links — demo refused", async () => {
      setActingUser(world.demo.user);
      const snap = await snapshotRows({
        record: () => prisma.baseRecord.findUnique({ where: { id: rows.aRecordId } }),
        relField: () => prisma.baseField.findUnique({ where: { id: rows.aRelFieldId } }),
        task: () => prisma.task.findUnique({ where: { id: rows.aTaskId } }),
        linkCount: () => prisma.crossEntityLink.count({ where: { recordId: rows.aRecordId } }),
      });
      const res = await app.inject({ method: "POST", url: "/cross-entity-links", payload: aLinkBody() });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[cross-entity.route.ts] POST /cross-entity-links — id-mixing refused", async () => {
      // A legitimate member of B: B's own record + B's own relation field, but
      // A's task as the link target. The entity must belong to the record's
      // workspace — the pair is refused, and A's task is untouched.
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        task: () => prisma.task.findUnique({ where: { id: rows.aTaskId } }),
        linksToTask: () =>
          prisma.crossEntityLink.count({ where: { entityType: "task", entityId: rows.aTaskId } }),
      });
      const res = await app.inject({
        method: "POST",
        url: "/cross-entity-links",
        payload: {
          recordId: rows.bRecordId,
          fieldId: rows.bRelFieldId,
          entityType: "task",
          entityId: rows.aTaskId,
        },
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, [rows.aTaskId]);
      await expectUnchanged(snap);
    });

    it("[cross-entity.route.ts] GET /cross-entity-links?recordId&fieldId — outsider refused", async () => {
      setActingUser(world.b.owner);
      const res = await app.inject({
        method: "GET",
        url: `/cross-entity-links?recordId=${rows.aRecordId}&fieldId=${rows.aRelFieldId}`,
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
    });

    it("[cross-entity.route.ts] GET /cross-entity-links?recordId&fieldId — demo refused", async () => {
      setActingUser(world.demo.user);
      const res = await app.inject({
        method: "GET",
        url: `/cross-entity-links?recordId=${rows.aRecordId}&fieldId=${rows.aRelFieldId}`,
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
    });

    it("[cross-entity.route.ts] GET /cross-entity-links?recordId&fieldId — id-mixing refused", async () => {
      // B's own record queried with A's field id: the field must belong to the
      // record's table's workspace, else the pair leaks that the field exists.
      setActingUser(world.b.owner);
      const res = await app.inject({
        method: "GET",
        url: `/cross-entity-links?recordId=${rows.bRecordId}&fieldId=${rows.aRelFieldId}`,
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
    });

    it("[cross-entity.route.ts] GET /cross-entity-links?entityType&entityId&workspaceId — outsider refused", async () => {
      setActingUser(world.b.owner);
      const res = await app.inject({
        method: "GET",
        url: `/cross-entity-links?entityType=task&entityId=${rows.aTaskId}&workspaceId=${aWsId()}`,
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
    });

    it("[cross-entity.route.ts] GET /cross-entity-links?entityType&entityId&workspaceId — demo refused", async () => {
      setActingUser(world.demo.user);
      const res = await app.inject({
        method: "GET",
        url: `/cross-entity-links?entityType=task&entityId=${rows.aTaskId}&workspaceId=${aWsId()}`,
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
    });

    it("[cross-entity.route.ts] GET /cross-entity-links?entityType&entityId&workspaceId — id-mixing refused", async () => {
      // The caller scopes the query to their OWN workspace B but points
      // entityId at A's task: the entity id must belong to the scoped
      // workspace, else the route is an existence oracle for A's rows.
      setActingUser(world.b.owner);
      const res = await app.inject({
        method: "GET",
        url: `/cross-entity-links?entityType=task&entityId=${rows.aTaskId}&workspaceId=${bWsId()}`,
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
    });

    it("[cross-entity.route.ts] DELETE /cross-entity-links/:linkId — outsider refused", async () => {
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        link: () => prisma.crossEntityLink.findUnique({ where: { id: rows.aLinkId } }),
        linkCount: () => prisma.crossEntityLink.count({ where: { recordId: rows.aRecordId } }),
      });
      const res = await app.inject({ method: "DELETE", url: `/cross-entity-links/${rows.aLinkId}` });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[cross-entity.route.ts] DELETE /cross-entity-links/:linkId — demo refused", async () => {
      setActingUser(world.demo.user);
      const snap = await snapshotRows({
        link: () => prisma.crossEntityLink.findUnique({ where: { id: rows.aLinkId } }),
        linkCount: () => prisma.crossEntityLink.count({ where: { recordId: rows.aRecordId } }),
      });
      const res = await app.inject({ method: "DELETE", url: `/cross-entity-links/${rows.aLinkId}` });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });
  });

  describe("controls", () => {
    it("[cross-entity.route.ts] POST /cross-entity-links — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("POST /cross-entity-links", world, async () => {
        // Clear earlier fires so the (record, field, entity) unique pair never
        // 409s the second control — the repair is part of the request, not the guard.
        await prisma.crossEntityLink.deleteMany({ where: { recordId: rows.aRecordId } });
        return app.inject({ method: "POST", url: "/cross-entity-links", payload: aLinkBody() });
      });
      expect(owner.statusCode).toBe(201);
      // The write really landed on A's record — the control proves access, not a hollow 2xx.
      expect(await prisma.crossEntityLink.count({ where: { recordId: rows.aRecordId } })).toBe(1);
    });

    it("[cross-entity.route.ts] GET /cross-entity-links?recordId&fieldId — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("GET /cross-entity-links?recordId", world, () =>
        app.inject({
          method: "GET",
          url: `/cross-entity-links?recordId=${rows.aRecordId}&fieldId=${rows.aRelFieldId}`,
        }),
      );
      expect(owner.statusCode).toBe(200);
      // A's own data really came back (the seeded link carries the secret in its metadata).
      expect(owner.body).toContain(world.secret);
    });

    it("[cross-entity.route.ts] GET /cross-entity-links?entityType&entityId&workspaceId — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("GET /cross-entity-links?entityType", world, () =>
        app.inject({
          method: "GET",
          url: `/cross-entity-links?entityType=task&entityId=${rows.aTaskId}&workspaceId=${aWsId()}`,
        }),
      );
      expect(owner.statusCode).toBe(200);
      // The record's primary-field value (planted with the secret) is the display name.
      expect(owner.body).toContain(world.secret);
    });

    it("[cross-entity.route.ts] DELETE /cross-entity-links/:linkId — controls: A's owner and member keep access", async () => {
      await runControls("DELETE /cross-entity-links/:linkId", world, async () => {
        await recreateALink(world, rows); // each fire consumes the link; recreate it first
        return app.inject({ method: "DELETE", url: `/cross-entity-links/${rows.aLinkId}` });
      });
      expect(await prisma.crossEntityLink.count({ where: { id: rows.aLinkId } })).toBe(0);
    });
  });

  describe("rights", () => {
    it("[cross-entity.route.ts] POST /cross-entity-links — the table is closed to a guest of A (404)", async () => {
      setActingUser(world.a.guest);
      const res = await app.inject({ method: "POST", url: "/cross-entity-links", payload: aLinkBody() });
      expectRefused(res);
    });

    it("[cross-entity.route.ts] DELETE /cross-entity-links/:linkId — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await app.inject({ method: "DELETE", url: `/cross-entity-links/${rows.aLinkId}` });
      expectForbidden(res);
    });

    it("[cross-entity.route.ts] GET /cross-entity-links?recordId&fieldId — the table is closed to a guest of A (404), not to a member", async () => {
      const url = `/cross-entity-links?recordId=${rows.aRecordId}&fieldId=${rows.aRelFieldId}`;
      setActingUser(world.a.guest);
      const res = await app.inject({ method: "GET", url });
      expectRefused(res);
      expect(res.body).not.toContain(world.secret);

      // In the table of a space the guest reads the relation. They are not in the project of the linked task, so its
      // name stays hidden (spec 086).
      const { tableId } = await prisma.baseRecord.findUniqueOrThrow({ where: { id: rows.aRecordId } });
      await prisma.space.create({
        data: { workspaceId: world.a.workspace.id, tableId, name: "S", slug: `s-${tableId}`, createdById: world.a.owner.id },
      });
      const inSpace = await app.inject({ method: "GET", url });
      expect(inSpace.json().data).toMatchObject([{ link: { id: rows.aLinkId }, entity: { closed: true } }]);
      expect(inSpace.body).not.toContain(world.secret);
    });
  });
});

// ═══ custom-fields.route.ts (reorder / set value / bulk set) ═════════════════

describe("custom-fields.route.ts — cross-project field and task writes", () => {
  let world: TwoWorkspaceWorld;
  let rows: CustomFieldRows;

  const victimIds = () => [rows.aProjectId, rows.aFieldId, rows.aTaskId];

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    rows = await seedCustomFieldRows(world);
  });

  describe("attacks", () => {
    it("[custom-fields.route.ts] POST /projects/:projectId/custom-fields/reorder — outsider refused", async () => {
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        field: () => prisma.customField.findUnique({ where: { id: rows.aFieldId } }),
      });
      const res = await app.inject({
        method: "POST",
        url: `/projects/${rows.aProjectId}/custom-fields/reorder`,
        payload: { fields: [{ id: rows.aFieldId, sortOrder: 99 }] },
      });
      expectRefused403or404(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[custom-fields.route.ts] POST /projects/:projectId/custom-fields/reorder — demo refused", async () => {
      setActingUser(world.demo.user);
      const snap = await snapshotRows({
        field: () => prisma.customField.findUnique({ where: { id: rows.aFieldId } }),
      });
      const res = await app.inject({
        method: "POST",
        url: `/projects/${rows.aProjectId}/custom-fields/reorder`,
        payload: { fields: [{ id: rows.aFieldId, sortOrder: 99 }] },
      });
      expectRefused403or404(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[custom-fields.route.ts] POST /projects/:projectId/custom-fields/reorder — id-mixing refused", async () => {
      // The hole: the caller reorders THEIR OWN project (B's) but the body's
      // field ids belong to A — membership of the URL's project says nothing
      // about the fields being touched. A's field must not move.
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        field: () => prisma.customField.findUnique({ where: { id: rows.aFieldId } }),
      });
      const res = await app.inject({
        method: "POST",
        url: `/projects/${rows.bProjectId}/custom-fields/reorder`,
        payload: { fields: [{ id: rows.aFieldId, sortOrder: 99 }] },
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[custom-fields.route.ts] PATCH /tasks/:taskId/custom-fields/:fieldId — outsider refused", async () => {
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        fieldValues: () => prisma.customFieldValue.findMany({ where: { customFieldId: rows.aFieldId } }),
        taskValues: () => prisma.customFieldValue.findMany({ where: { taskId: rows.aTaskId } }),
      });
      const res = await app.inject({
        method: "PATCH",
        url: `/tasks/${rows.aTaskId}/custom-fields/${rows.aFieldId}`,
        payload: { value: "planted" },
      });
      expectRefused403or404(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[custom-fields.route.ts] PATCH /tasks/:taskId/custom-fields/:fieldId — demo refused", async () => {
      setActingUser(world.demo.user);
      const snap = await snapshotRows({
        fieldValues: () => prisma.customFieldValue.findMany({ where: { customFieldId: rows.aFieldId } }),
        taskValues: () => prisma.customFieldValue.findMany({ where: { taskId: rows.aTaskId } }),
      });
      const res = await app.inject({
        method: "PATCH",
        url: `/tasks/${rows.aTaskId}/custom-fields/${rows.aFieldId}`,
        payload: { value: "planted" },
      });
      expectRefused403or404(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[custom-fields.route.ts] PATCH /tasks/:taskId/custom-fields/:fieldId — id-mixing refused (B's task, A's field)", async () => {
      // §2a custom fields: the field and the task must belong to the same
      // project. A member of B sends B's own task with A's field — the value
      // row would hang off A's field.
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        fieldValues: () => prisma.customFieldValue.findMany({ where: { customFieldId: rows.aFieldId } }),
      });
      const res = await app.inject({
        method: "PATCH",
        url: `/tasks/${rows.bTaskId}/custom-fields/${rows.aFieldId}`,
        payload: { value: "planted" },
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[custom-fields.route.ts] PATCH /tasks/:taskId/custom-fields/:fieldId — id-mixing refused (A's task, B's field)", async () => {
      // ...and the reverse: A's task with B's own field — the value row would
      // hang off A's task under a field it never declared. The service-level
      // task-membership check refuses this today (403); that refusal is
      // accepted, so this case asserts the relaxed refusal.
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        taskValues: () => prisma.customFieldValue.findMany({ where: { taskId: rows.aTaskId } }),
      });
      const res = await app.inject({
        method: "PATCH",
        url: `/tasks/${rows.aTaskId}/custom-fields/${rows.bFieldId}`,
        payload: { value: "planted" },
      });
      expectRefused403or404(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[custom-fields.route.ts] PATCH /custom-fields/:fieldId/values — outsider refused", async () => {
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        fieldValues: () => prisma.customFieldValue.findMany({ where: { customFieldId: rows.aFieldId } }),
        taskValues: () => prisma.customFieldValue.findMany({ where: { taskId: rows.aTaskId } }),
      });
      const res = await app.inject({
        method: "PATCH",
        url: `/custom-fields/${rows.aFieldId}/values`,
        payload: { values: [{ taskId: rows.aTaskId, value: "planted" }] },
      });
      expectRefused403or404(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[custom-fields.route.ts] PATCH /custom-fields/:fieldId/values — demo refused", async () => {
      setActingUser(world.demo.user);
      const snap = await snapshotRows({
        fieldValues: () => prisma.customFieldValue.findMany({ where: { customFieldId: rows.aFieldId } }),
        taskValues: () => prisma.customFieldValue.findMany({ where: { taskId: rows.aTaskId } }),
      });
      const res = await app.inject({
        method: "PATCH",
        url: `/custom-fields/${rows.aFieldId}/values`,
        payload: { values: [{ taskId: rows.aTaskId, value: "planted" }] },
      });
      expectRefused403or404(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });

    it("[custom-fields.route.ts] PATCH /custom-fields/:fieldId/values — id-mixing refused", async () => {
      // The hole: B's own field in the URL (membership passes), A's task in the
      // body — the bulk upsert would write value rows onto A's task.
      setActingUser(world.b.owner);
      const snap = await snapshotRows({
        taskValues: () => prisma.customFieldValue.findMany({ where: { taskId: rows.aTaskId } }),
      });
      const res = await app.inject({
        method: "PATCH",
        url: `/custom-fields/${rows.bFieldId}/values`,
        payload: { values: [{ taskId: rows.aTaskId, value: "planted" }] },
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, victimIds());
      await expectUnchanged(snap);
    });
  });

  describe("controls", () => {
    it("[custom-fields.route.ts] POST /projects/:projectId/custom-fields/reorder — controls: A's owner and member keep access", async () => {
      await runControls("reorder custom fields", world, () =>
        app.inject({
          method: "POST",
          url: `/projects/${rows.aProjectId}/custom-fields/reorder`,
          payload: { fields: [{ id: rows.aFieldId, sortOrder: 2 }] },
        }),
      );
      // The reorder really reached A's field.
      const field = await prisma.customField.findUniqueOrThrow({ where: { id: rows.aFieldId } });
      expect(field.sortOrder).toBe(2);
    });

    it("[custom-fields.route.ts] PATCH /tasks/:taskId/custom-fields/:fieldId — controls: A's owner and member keep access", async () => {
      await runControls("set custom field value", world, () =>
        app.inject({
          method: "PATCH",
          url: `/tasks/${rows.aTaskId}/custom-fields/${rows.aFieldId}`,
          payload: { value: "ok" },
        }),
      );
      // The value row really landed on A's field × A's task.
      expect(
        await prisma.customFieldValue.count({
          where: { customFieldId: rows.aFieldId, taskId: rows.aTaskId },
        }),
      ).toBe(1);
    });

    it("[custom-fields.route.ts] PATCH /custom-fields/:fieldId/values — controls: A's owner and member keep access", async () => {
      await runControls("bulk set custom field values", world, () =>
        app.inject({
          method: "PATCH",
          url: `/custom-fields/${rows.aFieldId}/values`,
          payload: { values: [{ taskId: rows.aTaskId, value: "ok" }] },
        }),
      );
      expect(
        await prisma.customFieldValue.count({
          where: { customFieldId: rows.aFieldId, taskId: rows.aTaskId },
        }),
      ).toBe(1);
    });
  });
});
