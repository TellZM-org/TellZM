/**
 * Review round R3 (spec 078 T076) — body/query ids that skip the workspace
 * guard. Two workspaces A (victim) and B (attacker) per the authz harness.
 *
 * F1 — permission grants (routes/permissions.route.ts + services/permission.service.ts):
 *   POST /workspaces/:workspaceId/permissions carries subjectId / resourceId in
 *   the BODY. grantPermission checks only that the caller is an admin of the URL
 *   workspace; the subject (any user, any team) and the resource (any
 *   workspace's project/workflow/team/routine/template/integration/workspace)
 *   are resolved globally, and the `permission.findFirst` upsert probe has no
 *   workspaceId — so a grant aimed at workspace B with A's subject/resource
 *   ids (a) OVERWRITES A's existing grant row and (b) returns A's user
 *   name/email and A's resource names in the response.
 *
 * F2 — integration mappings (routes/integrations.route.ts +
 *   services/integration.service.ts): createMapping/updateMapping accept a
 *   config naming any workspace's base table or routine
 *   (config.baseTableId / config.routineId) on the caller's OWN integration.
 *
 * F4 — Google connector with deactivated members
 *   (routes/integrations-google-oauth.route.ts disconnect,
 *    routes/integrations-google.route.ts wizard routes): the `isCreator`
 *   branch skips the active-membership check, and the wizard routes check only
 *   createdById — a deactivated member (or a member of a soft-deleted
 *   workspace) keeps using the workspace's stored Google credential.
 *
 * Every attack has a control beside it: the same request with ids from the
 * caller's OWN workspace still succeeds.
 *
 * EXPECTED TODAY: attack cases fail (the findings are real) wherever the
 * service-level check is missing; regression cases (revoke, list) already
 * pass. Fix lands in the SERVICES — no route guards added here.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { FastifyPluginAsync } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import permissionsRoute from "../permissions.route.js";
import integrationsRoute from "../integrations.route.js";
import integrationsGoogleRoute from "../integrations-google.route.js";
import integrationsGoogleOauthRoute from "../integrations-google-oauth.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow, HarnessResponse } from "./authz-harness.js";

// ─── JSON helper (single cast; seeded shapes are JSON by construction) ──────
function json(v: unknown): Prisma.InputJsonValue {
  return v as Prisma.InputJsonValue;
}

const sfx = (): string => Math.random().toString(36).slice(2, 9);

// integrations.route.ts decorates its preHandlers with fastify.requirePermission
// (permission.plugin.ts) — register the plugin beside the route in the test app.
const integrationsWithPermissions: FastifyPluginAsync = async (fastify) => {
  await fastify.register(permissionPlugin);
  await fastify.register(integrationsRoute);
};

// ─── Fixtures ────────────────────────────────────────────────────────────────

type Fixtures = Awaited<ReturnType<typeof seedFixtures>>;

async function seedFixtures(world: TwoWorkspaceWorld) {
  const { a, b, secret } = world;

  // A (victim): project, team, base table + field, routine.
  const aProject = await prisma.project.create({
    data: { workspaceId: a.workspace.id, name: `${secret} project`, slug: `proj-a-${sfx()}` },
  });
  const aTeam = await prisma.team.create({ data: { workspaceId: a.workspace.id, name: `${secret} team` } });
  const aTable = await prisma.baseTable.create({
    data: { workspaceId: a.workspace.id, name: `${secret} table`, createdById: a.owner.id },
  });
  const aField = await prisma.baseField.create({
    data: { tableId: aTable.id, name: "Name", type: "text", config: json({}), position: 0, isPrimary: true },
  });
  const aRoutine = await prisma.routine.create({
    data: {
      workspaceId: a.workspace.id, creatorId: a.owner.id, name: `${secret} routine`,
      frequency: "DAILY", startDate: new Date(),
    },
  });
  // A's grant row the overwrite attack must NOT be able to touch.
  const aPermission = await prisma.permission.create({
    data: {
      workspaceId: a.workspace.id,
      subjectType: "USER", subjectId: a.member.id,
      resourceType: "PROJECT", resourceId: aProject.id,
      level: "MANAGE", grantedBy: a.owner.id,
    },
  });

  // B (attacker): its own project / team / table / routine for the controls.
  const bProject = await prisma.project.create({
    data: { workspaceId: b.workspace.id, name: `B project ${sfx()}`, slug: `proj-b-${sfx()}` },
  });
  const bTeam = await prisma.team.create({ data: { workspaceId: b.workspace.id, name: `B team ${sfx()}` } });
  const bTable = await prisma.baseTable.create({
    data: { workspaceId: b.workspace.id, name: `B table ${sfx()}`, createdById: b.owner.id },
  });
  const bField = await prisma.baseField.create({
    data: { tableId: bTable.id, name: "Name", type: "text", config: json({}), position: 0, isPrimary: true },
  });
  const bRoutine = await prisma.routine.create({
    data: {
      workspaceId: b.workspace.id, creatorId: b.owner.id, name: `B routine ${sfx()}`,
      frequency: "DAILY", startDate: new Date(),
    },
  });
  // B's OWN integration — the mapping attacks run against it.
  const bIntegration = await prisma.integration.create({
    data: {
      workspaceId: b.workspace.id, provider: "GOOGLE_SHEETS", name: `B integration ${sfx()}`,
      config: json({}), credentials: json({}), createdById: b.owner.id, isActive: true,
    },
  });
  // B's own (legitimate) mapping on its own table — the update attacks retarget it.
  const bMapping = await prisma.integrationMapping.create({
    data: {
      integrationId: bIntegration.id, direction: "INBOUND", sourceEntity: `ext:${sfx()}`,
      targetEntity: "base_table", fieldMap: json({ ext: bField.id }),
      config: json({ baseTableId: bTable.id, action: "insert" }), isActive: true,
    },
  });

  // A's Google Sheets integration created by A's OWNER (F4 victim credential).
  const aGoogle = await prisma.integration.create({
    data: {
      workspaceId: a.workspace.id, provider: "GOOGLE_SHEETS", name: `${secret} sheets`,
      config: json({ authStatus: "ok" }),
      // googleAccountEmail carries the secret so a leak is detectable. No
      // refreshToken on purpose: the wizard routes then fail inside
      // getOAuth2Client (502) before any Google I/O, and the disconnect path
      // early-returns from revokeRefreshToken — no network, no key material
      // needed in tests.
      credentials: json({ googleAccountEmail: secret }),
      createdById: a.owner.id, isActive: true,
    },
  });

  return {
    aProjectId: aProject.id, aTeamId: aTeam.id, aTableId: aTable.id, aFieldId: aField.id,
    aRoutineId: aRoutine.id, aPermissionId: aPermission.id,
    bProjectId: bProject.id, bTeamId: bTeam.id, bTableId: bTable.id, bFieldId: bField.id,
    bRoutineId: bRoutine.id, bIntegrationId: bIntegration.id, bMappingId: bMapping.id,
    aGoogleId: aGoogle.id,
  };
}

// ─── App + world (re-seeded per test: setup.ts truncates between tests) ──────

let app: Awaited<ReturnType<typeof buildAuthzApp>>;
let world: TwoWorkspaceWorld;
let fx: Fixtures;

beforeAll(async () => {
  // Schema drift shim (same as integrations.authz.route.test.ts): the generated
  // Prisma client carries Integration.archivedAt but no migration creates it.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Integration" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3)`);
  process.env["GOOGLE_SHEETS_ENABLED"] = "true";
  process.env["GOOGLE_CLIENT_ID"] ??= "test-client";
  process.env["GOOGLE_CLIENT_SECRET"] ??= "test-secret";
  app = await buildAuthzApp([
    permissionsRoute,
    integrationsWithPermissions,
    integrationsGoogleOauthRoute,
    integrationsGoogleRoute,
  ]);
});

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  fx = await seedFixtures(world);
});

afterAll(async () => {
  await app.close();
  delete process.env["GOOGLE_SHEETS_ENABLED"];
  await teardownAuthzHarness();
});

// ─── Request helpers ─────────────────────────────────────────────────────────

async function fire(
  user: UserRow,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: Record<string, unknown>,
): Promise<HarnessResponse> {
  setActingUser(user);
  return app.inject({ method, url, ...(payload !== undefined ? { payload } : {}) });
}

/** F4 refusal shape: the wizard routes answer "no own integration" with 403
 *  NO_INTEGRATION (their existing shape for strangers) — assert 403|404. */
function expectRefusedLoose(res: HarnessResponse, label: string): void {
  expect(
    [403, 404],
    `${label}: expected 403 or 404, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toContain(res.statusCode);
}

async function deactivateMember(workspaceId: string, userId: string): Promise<void> {
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId, userId } },
    data: { isActive: false },
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// F1 — permission grants
// ═════════════════════════════════════════════════════════════════════════════

describe("F1 — POST /workspaces/:workspaceId/permissions with foreign body ids", () => {
  const grantUrl = () => `/workspaces/${world.b.workspace.id}/permissions`;

  it("ATTACK overwrite: B's owner re-levels A's existing grant (subject+resource from A)", async () => {
    const snap = await snapshotRows({
      aPerm: () => prisma.permission.findUnique({ where: { id: fx.aPermissionId } }),
    });
    const res = await fire(world.b.owner, "POST", grantUrl(), {
      subjectType: "USER", subjectId: world.a.member.id,
      resourceType: "PROJECT", resourceId: fx.aProjectId,
      level: "NONE",
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [fx.aProjectId, fx.aPermissionId]);
    await expectUnchanged(snap);
  });

  it("ATTACK foreign subject: B's owner resolves A's member name/email in the response", async () => {
    const res = await fire(world.b.owner, "POST", grantUrl(), {
      subjectType: "USER", subjectId: world.a.member.id,
      resourceType: "PROJECT", resourceId: fx.bProjectId,
      level: "VIEW",
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [world.a.member.email, world.a.member.id, fx.bProjectId]);
  });

  it("ATTACK foreign resource: B's owner resolves A's project name in the response", async () => {
    const res = await fire(world.b.owner, "POST", grantUrl(), {
      subjectType: "USER", subjectId: world.b.owner.id,
      resourceType: "PROJECT", resourceId: fx.aProjectId,
      level: "VIEW",
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [fx.aProjectId, world.b.owner.email]);
  });

  it("ATTACK foreign team subject: B's owner grants to A's team", async () => {
    const res = await fire(world.b.owner, "POST", grantUrl(), {
      subjectType: "TEAM", subjectId: fx.aTeamId,
      resourceType: "PROJECT", resourceId: fx.bProjectId,
      level: "VIEW",
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [fx.aTeamId, fx.bProjectId]);
  });

  it("ATTACK foreign workspace resource: B's owner grants on A's workspace", async () => {
    const res = await fire(world.b.owner, "POST", grantUrl(), {
      subjectType: "USER", subjectId: world.b.owner.id,
      resourceType: "WORKSPACE", resourceId: world.a.workspace.id,
      level: "VIEW",
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [world.a.workspace.id]);
  });

  it("CONTROL — B's owner keeps granting to B's own subject + resource", async () => {
    const res = await fire(world.b.owner, "POST", grantUrl(), {
      subjectType: "USER", subjectId: world.b.owner.id,
      resourceType: "PROJECT", resourceId: fx.bProjectId,
      level: "VIEW",
    });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { data: { subject: { name: string }; resource: { name: string | null } } };
    expect(body.data.subject.name).toContain("b Owner");
    expect(body.data.resource.name).not.toContain(world.secret);
  });

  it("CONTROL — B's owner keeps granting to B's own team", async () => {
    const res = await fire(world.b.owner, "POST", grantUrl(), {
      subjectType: "TEAM", subjectId: fx.bTeamId,
      resourceType: "PROJECT", resourceId: fx.bProjectId,
      level: "VIEW",
    });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("CONTROL — B's owner keeps granting on B's own workspace resource", async () => {
    const res = await fire(world.b.owner, "POST", grantUrl(), {
      subjectType: "USER", subjectId: world.b.owner.id,
      resourceType: "WORKSPACE", resourceId: world.b.workspace.id,
      level: "VIEW",
    });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("CONTROL — A's owner keeps updating A's own existing grant row", async () => {
    const res = await fire(world.a.owner, "POST", `/workspaces/${world.a.workspace.id}/permissions`, {
      subjectType: "USER", subjectId: world.a.member.id,
      resourceType: "PROJECT", resourceId: fx.aProjectId,
      level: "EDIT",
    });
    expect(res.statusCode, res.body).toBe(201);
    const row = await prisma.permission.findUniqueOrThrow({ where: { id: fx.aPermissionId } });
    expect(row.level).toBe("EDIT");
  });

  it("REGRESSION revoke: B's owner cannot delete A's grant by id", async () => {
    const snap = await snapshotRows({
      aPerm: () => prisma.permission.findUnique({ where: { id: fx.aPermissionId } }),
    });
    const res = await fire(world.b.owner, "DELETE", `/workspaces/${world.b.workspace.id}/permissions/${fx.aPermissionId}`);
    expectRefused(res);
    await expectUnchanged(snap);
  });

  it("REGRESSION list: B's owner listing B's permissions sees none of A's rows", async () => {
    const res = await fire(world.b.owner, "GET", `/workspaces/${world.b.workspace.id}/permissions`);
    expect(res.statusCode).toBe(200);
    expectNoLeak(res, world.secret, [fx.aProjectId, fx.aPermissionId, world.a.member.email]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// F2 — integration mappings targeting another workspace
// ═════════════════════════════════════════════════════════════════════════════

describe("F2 — POST/PATCH /integrations/:integrationId/mappings with foreign config ids", () => {
  const mappingsUrl = () => `/integrations/${fx.bIntegrationId}/mappings`;
  const mappingCount = () => prisma.integrationMapping.count({ where: { integrationId: fx.bIntegrationId } });

  it("ATTACK create base_table: B's mapping targets A's table", async () => {
    const res = await fire(world.b.owner, "POST", mappingsUrl(), {
      direction: "INBOUND", sourceEntity: `ext:${sfx()}`, targetEntity: "base_table",
      fieldMap: { ext: fx.aFieldId },
      config: { baseTableId: fx.aTableId, action: "insert" },
    });
    expectRefused(res);
    expect(await mappingCount()).toBe(1); // only B's own seeded mapping
  });

  it("ATTACK create routine: B's mapping targets A's routine", async () => {
    const res = await fire(world.b.owner, "POST", mappingsUrl(), {
      direction: "INBOUND", sourceEntity: `ext:${sfx()}`, targetEntity: "routine",
      fieldMap: { ext: "routineTaskName" },
      config: { routineId: fx.aRoutineId },
    });
    expectRefused(res);
    expect(await mappingCount()).toBe(1);
  });

  it("CONTROL create: B's mapping targeting B's own table still succeeds", async () => {
    const res = await fire(world.b.owner, "POST", mappingsUrl(), {
      direction: "INBOUND", sourceEntity: `ext:${sfx()}`, targetEntity: "base_table",
      fieldMap: { ext: fx.bFieldId },
      config: { baseTableId: fx.bTableId, action: "insert" },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(await mappingCount()).toBe(2);
  });

  it("CONTROL create: B's mapping targeting B's own routine still succeeds", async () => {
    const res = await fire(world.b.owner, "POST", mappingsUrl(), {
      direction: "INBOUND", sourceEntity: `ext:${sfx()}`, targetEntity: "routine",
      fieldMap: { ext: "routineTaskName" },
      config: { routineId: fx.bRoutineId },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(await mappingCount()).toBe(2);
  });

  it("ATTACK update: B retargets its own mapping at A's table", async () => {
    const snap = await snapshotRows({
      bMapping: () => prisma.integrationMapping.findUnique({ where: { id: fx.bMappingId } }),
    });
    const res = await fire(world.b.owner, "PATCH", `${mappingsUrl()}/${fx.bMappingId}`, {
      config: { baseTableId: fx.aTableId, action: "insert" },
    });
    expectRefused(res);
    await expectUnchanged(snap);
  });

  it("ATTACK update: B switches its mapping's targetEntity to A's routine", async () => {
    const snap = await snapshotRows({
      bMapping: () => prisma.integrationMapping.findUnique({ where: { id: fx.bMappingId } }),
    });
    const res = await fire(world.b.owner, "PATCH", `${mappingsUrl()}/${fx.bMappingId}`, {
      targetEntity: "routine",
      config: { routineId: fx.aRoutineId },
    });
    expectRefused(res);
    await expectUnchanged(snap);
  });

  it("CONTROL update: B retargets its own mapping at another B table", async () => {
    const secondTable = await prisma.baseTable.create({
      data: { workspaceId: world.b.workspace.id, name: `B table 2 ${sfx()}`, createdById: world.b.owner.id },
    });
    const res = await fire(world.b.owner, "PATCH", `${mappingsUrl()}/${fx.bMappingId}`, {
      config: { baseTableId: secondTable.id, action: "insert" },
    });
    expect(res.statusCode, res.body).toBe(200);
    const row = await prisma.integrationMapping.findUniqueOrThrow({ where: { id: fx.bMappingId } });
    expect((row.config as Record<string, unknown>)["baseTableId"]).toBe(secondTable.id);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// F4 — Google connector with deactivated members / soft-deleted workspace
// ═════════════════════════════════════════════════════════════════════════════

describe("F4 — Google connector routes with a deactivated creator", () => {
  const aGoogleRow = () => prisma.integration.findUnique({ where: { id: fx.aGoogleId } });

  it("ATTACK disconnect: deactivated creator tears down A's integration", async () => {
    await deactivateMember(world.a.workspace.id, world.a.owner.id);
    const res = await fire(world.a.owner, "POST", "/integrations/google/oauth/disconnect", {
      workspaceId: world.a.workspace.id, integrationId: fx.aGoogleId,
    });
    expectRefusedLoose(res, "disconnect (deactivated creator)");
    expect(await aGoogleRow()).not.toBeNull();
  });

  it("ATTACK disconnect: creator of a soft-deleted workspace tears down the integration", async () => {
    await prisma.workspace.update({
      where: { id: world.a.workspace.id },
      data: { deletedAt: new Date() },
    });
    const res = await fire(world.a.owner, "POST", "/integrations/google/oauth/disconnect", {
      workspaceId: world.a.workspace.id, integrationId: fx.aGoogleId,
    });
    expectRefusedLoose(res, "disconnect (deleted workspace creator)");
    expect(await aGoogleRow()).not.toBeNull();
  });

  it("ATTACK spreadsheets: deactivated creator keeps using A's stored credential", async () => {
    await deactivateMember(world.a.workspace.id, world.a.owner.id);
    const res = await fire(world.a.owner, "GET", `/integrations/google/spreadsheets?workspaceId=${world.a.workspace.id}`);
    expectRefusedLoose(res, "spreadsheets (deactivated creator)");
    expectNoLeak(res, world.secret, [fx.aGoogleId]);
  });

  it("ATTACK tabs: deactivated creator keeps listing spreadsheets", async () => {
    await deactivateMember(world.a.workspace.id, world.a.owner.id);
    const res = await fire(world.a.owner, "GET", `/integrations/google/tabs?workspaceId=${world.a.workspace.id}&spreadsheetId=sheet-1`);
    expectRefusedLoose(res, "tabs (deactivated creator)");
    expectNoLeak(res, world.secret, [fx.aGoogleId]);
  });

  it("ATTACK integration status: deactivated creator reads A's connected Google account", async () => {
    await deactivateMember(world.a.workspace.id, world.a.owner.id);
    const res = await fire(world.a.owner, "GET", `/integrations/google/integration?workspaceId=${world.a.workspace.id}`);
    expectRefused(res);
    expectNoLeak(res, world.secret, [fx.aGoogleId]);
  });

  it("REGRESSION disconnect: active non-creator member without rights stays 403", async () => {
    const res = await fire(world.a.member, "POST", "/integrations/google/oauth/disconnect", {
      workspaceId: world.a.workspace.id, integrationId: fx.aGoogleId,
    });
    expectForbidden(res);
    expect(await aGoogleRow()).not.toBeNull();
  });

  it("CONTROL disconnect: the active creator keeps disconnecting", async () => {
    const res = await fire(world.a.owner, "POST", "/integrations/google/oauth/disconnect", {
      workspaceId: world.a.workspace.id, integrationId: fx.aGoogleId,
    });
    expect(res.statusCode, res.body).toBe(204);
    expect(await aGoogleRow()).toBeNull();
  });

  it("CONTROL integration status: the active creator keeps reading the connection", async () => {
    const res = await fire(world.a.owner, "GET", `/integrations/google/integration?workspaceId=${world.a.workspace.id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).toContain(fx.aGoogleId);
  });
});
