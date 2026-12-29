/**
 * Cross-workspace access-control tests — the page-tools family (spec 078, T027;
 * contracts/access-control.md §1, §2, §2a, §4 rows for page-templates /
 * page-automations / page-schedules / page-analytics, §6).
 *
 * Family under test — 36 routes, enumerated from the route files (the §4
 * counts are stale; re-counted 2026-12-10):
 *
 *   page-templates.route.ts (15)
 *     POST|GET /workspaces/:workspaceId/page-templates
 *     GET|PATCH|DELETE /page-templates/:templateId
 *     POST|GET /page-templates/:templateId/versions
 *     GET /page-templates/:templateId/versions/:v1/diff/:v2
 *     POST /page-templates/:templateId/instantiate
 *     POST /page-templates/:templateId/preview
 *     GET /pages/:pageId/template-instance
 *     POST /pages/:pageId/template-instance/upgrade
 *     POST /pages/:pageId/template-instance/dismiss
 *     GET /page-template-categories
 *     GET /gallery/page-templates
 *   page-automations.route.ts (5)
 *     POST|GET /pages/:pageId/automations
 *     PATCH|DELETE /pages/:pageId/automations/:automationId
 *     GET /pages/:pageId/automations/:automationId/logs
 *   page-schedules.route.ts (5)
 *     POST|GET /workspaces/:workspaceId/page-schedules
 *     PATCH|DELETE /page-schedules/:scheduleId
 *     POST /page-schedules/:scheduleId/trigger
 *   page-analytics.route.ts (11)
 *     POST /pages/:pageId/views            ← no sign-in check at all today
 *     GET /pages/:pageId/analytics
 *     GET /workspaces/:workspaceId/page-analytics
 *     POST|DELETE /pages/:pageId/pin
 *     GET /users/me/page-pins              ← self-class in the manifest
 *     GET /users/me/recently-visited       ← self-class
 *     GET /workspaces/:workspaceId/my-pages
 *     GET /workspaces/:workspaceId/shared-pages
 *     GET /users/me/pages-awaiting-review  ← self-class
 *     POST /workspaces/:workspaceId/pages/search/advanced
 *
 * Rights (§2a): page templates, automations, schedules — read = the page's own
 * permission where one exists, otherwise active member (no PagePermission rows
 * are seeded here, so the active-member floor applies and a GUEST of A may
 * read); write = member other than guest → A's guest gets 403 FORBIDDEN.
 * No capability key exists for this family, so `limited` has no refusal case.
 * Analytics — the workspace comes from the URL, never the body; search returns
 * only pages the caller can read.
 *
 * EXPECTED STATE TODAY: every member-class route in these four files is
 * unguarded (the manifest lists them pending: true), so the outsider / demo /
 * id-mixing / rights cases below are EXPECTED TO FAIL until the guards land —
 * these tests are the proof the future guards must satisfy:
 *   - an outsider (owner of unrelated workspace B) and a demo-session attacker
 *     get the §2 refusal (404 + standard NOT_FOUND envelope), no A data in the
 *     body, and A's rows byte-identical afterwards;
 *   - a legitimate member of B cannot pair B's own parent row with A's child
 *     id — refusal + A unchanged;
 *   - a GUEST of A is refused A's writes with 403 FORBIDDEN;
 *   - controls: A's owner and A's plain member keep access (2xx) — these MUST
 *     pass today; a failed control means the seed or request body is wrong.
 *
 * Already safe today (service-scoped by the caller's own id, expected to pass
 * before the guards land): DELETE /pages/:pageId/pin and the three
 * /users/me/* self routes.
 *
 * Seeding note: the suite-wide beforeEach (src/__tests__/setup.ts resetDb)
 * truncates the DB before every test, so — as in cross-entity.authz.route.test.ts —
 * each family describe seeds its world in beforeEach rather than beforeAll;
 * beforeAll seeding would be wiped before the first test ran.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import pageTemplatesRoute from "../page-templates.route.js";
import pageAutomationsRoute from "../page-automations.route.js";
import pageSchedulesRoute from "../page-schedules.route.js";
import pageAnalyticsRoute from "../page-analytics.route.js";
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
import type { TwoWorkspaceWorld, UserRow } from "./authz-harness.js";

// ─── App: one for the whole file ─────────────────────────────────────────────

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([
    pageTemplatesRoute,
    pageAutomationsRoute,
    pageSchedulesRoute,
    pageAnalyticsRoute,
  ]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

// ─── Seeding ─────────────────────────────────────────────────────────────────

const sfx = (): string => Math.random().toString(36).slice(2, 9);

type PageToolRows = {
  // Workspace A (victim) — `world.secret` is planted in every row's text.
  aPageId: string;
  aPage2Id: string;
  aBlockId: string;
  aTemplateId: string;
  aVersion1Id: string;
  aVersion2Id: string;
  aInstanceId: string;
  aAutomationId: string;
  aAutomationLogId: string;
  aScheduleId: string;
  aViewId: string;
  // Workspace B (attacker's own rows — parents for the id-mixing attacks).
  bPageId: string;
  bTemplateId: string;
  bVersionId: string;
  // B's schedule deliberately points at A's template: triggering it would
  // instantiate A's content into A's workspace — the §4 "trigger schedules" hole.
  bScheduleId: string;
};

async function seedPageToolRows(world: TwoWorkspaceWorld): Promise<PageToolRows> {
  const s = sfx();
  const mark = world.secret;
  const aWsId = world.a.workspace.id;
  const bWsId = world.b.workspace.id;
  const aOwnerId = world.a.owner.id;
  const bOwnerId = world.b.owner.id;

  const aPage = await prisma.page.create({
    data: {
      workspaceId: aWsId,
      // Space-separated so the advanced-search tsquery for "page" really
      // matches this title (a hyphenated token would parse as one hword).
      title: `${mark} PAGE`,
      ownerId: aOwnerId,
      status: "draft",
    },
  });
  // A second A-page with no pins — the POST /pin control fires against it so
  // the seeded pins on aPage stay intact for the DELETE /pin control.
  const aPage2 = await prisma.page.create({
    data: {
      workspaceId: aWsId,
      title: `${mark} PAGE 2`,
      ownerId: aOwnerId,
      status: "draft",
    },
  });
  const aBlock = await prisma.pageBlock.create({
    data: {
      pageId: aPage.id,
      type: "heading",
      content: { text: `${mark} BLOCK` } as Prisma.InputJsonValue,
      props: { level: 1 } as Prisma.InputJsonValue,
      position: 0,
      createdById: aOwnerId,
    },
  });

  const aTemplate = await prisma.pageTemplate.create({
    data: {
      workspaceId: aWsId,
      sourcePageId: aPage.id,
      name: `${mark}-TEMPLATE`,
      authorId: aOwnerId,
      status: "draft",
      visibility: "workspace",
      // Both seeded versions exist, so the template's current version is 2 —
      // publishVersion writes currentVersion + 1 and would otherwise collide
      // with the seeded version 2 (unique templateId+version).
      currentVersion: 2,
      tags: [],
    },
  });
  const aVersion1 = await prisma.pageTemplateVersion.create({
    data: {
      templateId: aTemplate.id,
      version: 1,
      blocks: [
        { type: "heading", content: { text: `${mark}-V1` }, props: { level: 1 } },
      ] as unknown as Prisma.InputJsonValue,
      variables: [] as unknown as Prisma.InputJsonValue,
      actions: [] as unknown as Prisma.InputJsonValue,
      conditions: [] as unknown as Prisma.InputJsonValue,
      changelog: "seed v1",
    },
  });
  // Version 2 exists so the diff route has two A versions to compare and the
  // upgrade route has a "latest" with one more block than the instance's.
  const aVersion2 = await prisma.pageTemplateVersion.create({
    data: {
      templateId: aTemplate.id,
      version: 2,
      blocks: [
        { type: "heading", content: { text: `${mark}-V2` }, props: { level: 1 } },
        { type: "paragraph", content: { text: `${mark}-V2-BODY` } },
      ] as unknown as Prisma.InputJsonValue,
      variables: [] as unknown as Prisma.InputJsonValue,
      actions: [] as unknown as Prisma.InputJsonValue,
      conditions: [] as unknown as Prisma.InputJsonValue,
      changelog: "seed v2",
    },
  });
  const aInstance = await prisma.templateInstance.create({
    data: {
      pageId: aPage.id,
      templateId: aTemplate.id,
      versionId: aVersion1.id,
      variableValues: {} as Prisma.InputJsonValue,
      upgradeStatus: "upgrade_available",
    },
  });

  const aAutomation = await prisma.pageAutomation.create({
    data: {
      pageId: aPage.id,
      name: `${mark}-AUTOMATION`,
      triggerType: "page.updated",
      triggerConfig: {} as Prisma.InputJsonValue,
      actions: [] as unknown as Prisma.InputJsonValue,
      createdById: aOwnerId,
    },
  });
  const aAutomationLog = await prisma.pageAutomationLog.create({
    data: {
      automationId: aAutomation.id,
      triggerEvent: { note: `${mark}-LOG` } as Prisma.InputJsonValue,
      results: [] as unknown as Prisma.InputJsonValue,
      status: "success",
      durationMs: 1,
    },
  });

  const aSchedule = await prisma.pageSchedule.create({
    data: {
      workspaceId: aWsId,
      templateId: aTemplate.id,
      name: `${mark}-SCHEDULE`,
      cronExpression: "0 9 * * 1",
      timezone: "UTC",
      variableExpressions: {} as Prisma.InputJsonValue,
      createdById: aOwnerId,
    },
  });

  const aView = await prisma.pageView.create({
    data: {
      pageId: aPage.id,
      workspaceId: aWsId,
      viewerId: world.a.member.id,
      referrer: "seed-referrer",
      searchQuery: `${mark}-QUERY`,
    },
  });

  // Pins by A's owner and plain member on A's page — the DELETE /pin control
  // consumes one per fire.
  await prisma.pagePin.create({ data: { userId: aOwnerId, pageId: aPage.id } });
  await prisma.pagePin.create({ data: { userId: world.a.member.id, pageId: aPage.id } });

  // ── B's own rows (the id-mixing parents) ──
  const bPage = await prisma.page.create({
    data: { workspaceId: bWsId, title: "B page", ownerId: bOwnerId, status: "draft" },
  });
  const bTemplate = await prisma.pageTemplate.create({
    data: {
      workspaceId: bWsId,
      name: "B template",
      authorId: bOwnerId,
      status: "draft",
      currentVersion: 1,
      tags: [],
    },
  });
  const bVersion = await prisma.pageTemplateVersion.create({
    data: {
      templateId: bTemplate.id,
      version: 1,
      blocks: [
        { type: "paragraph", content: { text: "B body" } },
      ] as unknown as Prisma.InputJsonValue,
      variables: [] as unknown as Prisma.InputJsonValue,
      actions: [] as unknown as Prisma.InputJsonValue,
      conditions: [] as unknown as Prisma.InputJsonValue,
    },
  });
  const bSchedule = await prisma.pageSchedule.create({
    data: {
      workspaceId: bWsId,
      templateId: aTemplate.id, // deliberately A's template (see type comment)
      name: "B schedule on A template",
      cronExpression: "0 8 * * 1",
      timezone: "UTC",
      variableExpressions: {} as Prisma.InputJsonValue,
      createdById: bOwnerId,
    },
  });

  return {
    aPageId: aPage.id,
    aPage2Id: aPage2.id,
    aBlockId: aBlock.id,
    aTemplateId: aTemplate.id,
    aVersion1Id: aVersion1.id,
    aVersion2Id: aVersion2.id,
    aInstanceId: aInstance.id,
    aAutomationId: aAutomation.id,
    aAutomationLogId: aAutomationLog.id,
    aScheduleId: aSchedule.id,
    aViewId: aView.id,
    bPageId: bPage.id,
    bTemplateId: bTemplate.id,
    bVersionId: bVersion.id,
    bScheduleId: bSchedule.id,
  };
}

/** Restore A's template-instance to the seeded state (upgrade consumes it). */
async function resetAInstance(world: TwoWorkspaceWorld, rows: PageToolRows): Promise<void> {
  await prisma.templateInstance.update({
    where: { id: rows.aInstanceId },
    data: {
      upgradeStatus: "upgrade_available",
      versionId: rows.aVersion1Id,
      dismissedVersion: null,
    },
  });
}

/** Recreate A's automation (DELETE consumes it) under the same id. */
async function recreateAAutomation(world: TwoWorkspaceWorld, rows: PageToolRows): Promise<void> {
  await prisma.pageAutomationLog.deleteMany({ where: { automationId: rows.aAutomationId } });
  await prisma.pageAutomation.deleteMany({ where: { id: rows.aAutomationId } });
  await prisma.pageAutomation.create({
    data: {
      id: rows.aAutomationId,
      pageId: rows.aPageId,
      name: `${world.secret}-AUTOMATION`,
      triggerType: "page.updated",
      triggerConfig: {} as Prisma.InputJsonValue,
      actions: [] as unknown as Prisma.InputJsonValue,
      createdById: world.a.owner.id,
    },
  });
  await prisma.pageAutomationLog.create({
    data: {
      id: rows.aAutomationLogId,
      automationId: rows.aAutomationId,
      triggerEvent: { note: `${world.secret}-LOG` } as Prisma.InputJsonValue,
      results: [] as unknown as Prisma.InputJsonValue,
      status: "success",
      durationMs: 1,
    },
  });
}

/** Recreate A's schedule (DELETE consumes it) under the same id. */
async function recreateASchedule(world: TwoWorkspaceWorld, rows: PageToolRows, createdById = world.a.owner.id): Promise<void> {
  await prisma.pageSchedule.deleteMany({ where: { id: rows.aScheduleId } });
  await prisma.pageSchedule.create({
    data: {
      id: rows.aScheduleId,
      workspaceId: world.a.workspace.id,
      templateId: rows.aTemplateId,
      name: `${world.secret}-SCHEDULE`,
      cronExpression: "0 9 * * 1",
      timezone: "UTC",
      variableExpressions: {} as Prisma.InputJsonValue,
      createdById,
    },
  });
}

// ─── Shared case runners ─────────────────────────────────────────────────────

type Method = "GET" | "POST" | "PATCH" | "DELETE";

type Request = { method: Method; url: string; payload?: Record<string, unknown> };

async function inject(request: Request) {
  return app.inject({
    method: request.method,
    url: request.url,
    ...(request.payload !== undefined ? { payload: request.payload } : {}),
  });
}

/**
 * The §6 attack: refused (404 + standard envelope), no A data in the body,
 * and the snapshotted A rows byte-identical afterwards.
 */
async function expectAttackRefused(
  actor: UserRow,
  request: Request,
  queries: Record<string, () => Promise<unknown>>,
  secret: string,
  victimIds: readonly string[],
): Promise<void> {
  setActingUser(actor);
  const snap = await snapshotRows(queries);
  const res = await inject(request);
  expectRefused(res);
  expectNoLeak(res, secret, victimIds);
  await expectUnchanged(snap);
}

/** The §6 read attack: refused + no A data (nothing to snapshot for a read). */
async function expectReadAttackRefused(
  actor: UserRow,
  request: Request,
  secret: string,
  victimIds: readonly string[],
): Promise<void> {
  setActingUser(actor);
  const res = await inject(request);
  expectRefused(res);
  expectNoLeak(res, secret, victimIds);
}

/** No user at all: the route must answer 401 before touching any id. */
async function expectNoUserUnauthorized(request: Request): Promise<void> {
  setActingUser(null);
  const res = await inject(request);
  expect(res.statusCode, `expected 401 for anonymous, got ${res.statusCode} ${res.body.slice(0, 160)}`).toBe(401);
}

/** Every A id in play — the leak check for attacks aimed at A. */
function victimIds(rows: PageToolRows, world: TwoWorkspaceWorld): string[] {
  return [
    world.a.workspace.id,
    world.a.owner.id,
    rows.aPageId,
    rows.aPage2Id,
    rows.aTemplateId,
    rows.aVersion1Id,
    rows.aVersion2Id,
    rows.aInstanceId,
    rows.aAutomationId,
    rows.aAutomationLogId,
    rows.aScheduleId,
    rows.aViewId,
  ];
}

// ═══ page-templates.route.ts ═════════════════════════════════════════════════

describe("page-templates.route.ts — cross-workspace access control", () => {
  let world: TwoWorkspaceWorld;
  let rows: PageToolRows;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    rows = await seedPageToolRows(world);
  });

  const aWsUrl = (suffix = ""): string => `/workspaces/${world.a.workspace.id}/page-templates${suffix}`;

  describe("attacks", () => {
    it("[page-templates.route.ts] POST /workspaces/:workspaceId/page-templates — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: aWsUrl(), payload: { sourcePageId: rows.aPageId, name: "stolen page" } },
        {
          page: () => prisma.page.findUniqueOrThrow({ where: { id: rows.aPageId } }),
          templateCount: () => prisma.pageTemplate.count({ where: { workspaceId: world.a.workspace.id } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /workspaces/:workspaceId/page-templates — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: aWsUrl(), payload: { sourcePageId: rows.aPageId, name: "stolen page" } },
        {
          page: () => prisma.page.findUniqueOrThrow({ where: { id: rows.aPageId } }),
          templateCount: () => prisma.pageTemplate.count({ where: { workspaceId: world.a.workspace.id } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /workspaces/:workspaceId/page-templates — id-mixing refused (B's workspace, A's source page)", async () => {
      // A legitimate member of B saves A's page as a template in their OWN
      // workspace — a content copy that must never be served from A's page.
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/workspaces/${world.b.workspace.id}/page-templates`, payload: { sourcePageId: rows.aPageId, name: "copied from A" } },
        {
          page: () => prisma.page.findUniqueOrThrow({ where: { id: rows.aPageId } }),
          templateCountInA: () => prisma.pageTemplate.count({ where: { workspaceId: world.a.workspace.id } }),
        },
        world.secret,
        [rows.aPageId],
      );
    });

    it("[page-templates.route.ts] GET /workspaces/:workspaceId/page-templates — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: aWsUrl() },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /workspaces/:workspaceId/page-templates — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: aWsUrl() },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/page-templates/${rows.aTemplateId}` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/page-templates/${rows.aTemplateId}` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] PATCH /page-templates/:templateId — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "PATCH", url: `/page-templates/${rows.aTemplateId}`, payload: { name: "defaced" } },
        { template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] PATCH /page-templates/:templateId — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "PATCH", url: `/page-templates/${rows.aTemplateId}`, payload: { name: "defaced" } },
        { template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] DELETE /page-templates/:templateId — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "DELETE", url: `/page-templates/${rows.aTemplateId}` },
        {
          template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }),
          versionCount: () => prisma.pageTemplateVersion.count({ where: { templateId: rows.aTemplateId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] DELETE /page-templates/:templateId — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "DELETE", url: `/page-templates/${rows.aTemplateId}` },
        {
          template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }),
          versionCount: () => prisma.pageTemplateVersion.count({ where: { templateId: rows.aTemplateId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/versions — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        {
          method: "POST",
          url: `/page-templates/${rows.aTemplateId}/versions`,
          payload: { blocks: [], variables: [], actions: [], conditions: [], changelog: "planted" },
        },
        {
          template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }),
          versionCount: () => prisma.pageTemplateVersion.count({ where: { templateId: rows.aTemplateId } }),
          instance: () => prisma.templateInstance.findUniqueOrThrow({ where: { id: rows.aInstanceId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/versions — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        {
          method: "POST",
          url: `/page-templates/${rows.aTemplateId}/versions`,
          payload: { blocks: [], variables: [], actions: [], conditions: [], changelog: "planted" },
        },
        {
          template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }),
          versionCount: () => prisma.pageTemplateVersion.count({ where: { templateId: rows.aTemplateId } }),
          instance: () => prisma.templateInstance.findUniqueOrThrow({ where: { id: rows.aInstanceId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId/versions — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/page-templates/${rows.aTemplateId}/versions` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId/versions — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/page-templates/${rows.aTemplateId}/versions` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId/versions/:v1/diff/:v2 — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/page-templates/${rows.aTemplateId}/versions/${rows.aVersion1Id}/diff/${rows.aVersion2Id}` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId/versions/:v1/diff/:v2 — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/page-templates/${rows.aTemplateId}/versions/${rows.aVersion1Id}/diff/${rows.aVersion2Id}` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId/versions/:v1/diff/:v2 — id-mixing refused (B's template, A's versions)", async () => {
      // diffVersions resolves the versions by their own ids — the templateId
      // in the URL is ignored today. A member of B pairing their template
      // with A's version ids must not read A's block contents.
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/page-templates/${rows.bTemplateId}/versions/${rows.aVersion1Id}/diff/${rows.aVersion2Id}` },
        world.secret,
        [rows.aVersion1Id, rows.aVersion2Id],
      );
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/instantiate — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/page-templates/${rows.aTemplateId}/instantiate`, payload: { variableValues: {} } },
        {
          pageCountInA: () => prisma.page.count({ where: { workspaceId: world.a.workspace.id } }),
          template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }),
          instanceCount: () => prisma.templateInstance.count({ where: { templateId: rows.aTemplateId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/instantiate — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/page-templates/${rows.aTemplateId}/instantiate`, payload: { variableValues: {} } },
        {
          pageCountInA: () => prisma.page.count({ where: { workspaceId: world.a.workspace.id } }),
          template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }),
          instanceCount: () => prisma.templateInstance.count({ where: { templateId: rows.aTemplateId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/instantiate — id-mixing refused (B's template, A's parent page)", async () => {
      // The instantiation itself belongs to B's template, but the body names
      // A's page as the parent destination — the destination id must be
      // membership-checked separately (§2 behaviour 5).
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/page-templates/${rows.bTemplateId}/instantiate`, payload: { variableValues: {}, parentPageId: rows.aPageId } },
        {
          parentChildCount: () => prisma.page.count({ where: { parentPageId: rows.aPageId } }),
          page: () => prisma.page.findUniqueOrThrow({ where: { id: rows.aPageId } }),
        },
        world.secret,
        [rows.aPageId],
      );
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/preview — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "POST", url: `/page-templates/${rows.aTemplateId}/preview`, payload: { variableValues: {} } },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/preview — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "POST", url: `/page-templates/${rows.aTemplateId}/preview`, payload: { variableValues: {} } },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /pages/:pageId/template-instance — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/pages/${rows.aPageId}/template-instance` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /pages/:pageId/template-instance — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/pages/${rows.aPageId}/template-instance` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /pages/:pageId/template-instance/upgrade — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/pages/${rows.aPageId}/template-instance/upgrade` },
        {
          instance: () => prisma.templateInstance.findUniqueOrThrow({ where: { id: rows.aInstanceId } }),
          blockCount: () => prisma.pageBlock.count({ where: { pageId: rows.aPageId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /pages/:pageId/template-instance/upgrade — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/pages/${rows.aPageId}/template-instance/upgrade` },
        {
          instance: () => prisma.templateInstance.findUniqueOrThrow({ where: { id: rows.aInstanceId } }),
          blockCount: () => prisma.pageBlock.count({ where: { pageId: rows.aPageId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /pages/:pageId/template-instance/dismiss — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/pages/${rows.aPageId}/template-instance/dismiss` },
        { instance: () => prisma.templateInstance.findUniqueOrThrow({ where: { id: rows.aInstanceId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] POST /pages/:pageId/template-instance/dismiss — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/pages/${rows.aPageId}/template-instance/dismiss` },
        { instance: () => prisma.templateInstance.findUniqueOrThrow({ where: { id: rows.aInstanceId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-templates.route.ts] GET /page-template-categories — outsider gets no A data", async () => {
      // Id-less gallery read: the manifest class is member (pending), so the
      // sign-in fix is asserted in the "no user" block below; for a signed-in
      // stranger the only cross-workspace claim testable today is that no
      // A data comes back.
      for (const actor of [world.b.owner, world.demo.user]) {
        setActingUser(actor);
        const res = await inject({ method: "GET", url: "/page-template-categories" });
        expect(res.statusCode).toBeLessThan(500);
        expectNoLeak(res, world.secret, [rows.aTemplateId, world.a.workspace.id]);
      }
    });

    it("[page-templates.route.ts] GET /gallery/page-templates — outsider gets no A data", async () => {
      // A's template is draft + workspace-visible, so the gallery query never
      // serves it; the assertion pins that no A row ever reaches a stranger.
      for (const actor of [world.b.owner, world.demo.user]) {
        setActingUser(actor);
        const res = await inject({ method: "GET", url: "/gallery/page-templates" });
        expect(res.statusCode).toBeLessThan(500);
        expectNoLeak(res, world.secret, [rows.aTemplateId, world.a.workspace.id]);
      }
    });
  });

  describe("controls", () => {
    /** Only its maker, an owner or an admin changes a template. */
    const madeBy = ({ id }: { id: string }) => prisma.pageTemplate.update({ where: { id: rows.aTemplateId }, data: { authorId: id, deletedAt: null } });

    // Every member reads this page; changing something of it needs the right to edit.
    beforeEach(async () => {
      await prisma.pagePermission.create({ data: { pageId: rows.aPageId, subjectType: "user", subjectId: world.a.member.id, level: "edit", grantedById: world.a.owner.id } });
    });

    it("[page-templates.route.ts] POST /workspaces/:workspaceId/page-templates — controls: A's owner and member keep access", async () => {
      await runControls("create page template", world, () =>
        inject({ method: "POST", url: aWsUrl(), payload: { sourcePageId: rows.aPageId, name: "control template" } }),
      );
      // Both writes really landed in A (seed + 2 controls = 3 templates).
      expect(await prisma.pageTemplate.count({ where: { workspaceId: world.a.workspace.id } })).toBe(3);
    });

    it("[page-templates.route.ts] GET /workspaces/:workspaceId/page-templates — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("list page templates", world, () =>
        inject({ method: "GET", url: aWsUrl() }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret);
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("get page template", world, () =>
        inject({ method: "GET", url: `/page-templates/${rows.aTemplateId}` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret);
    });

    it("[page-templates.route.ts] PATCH /page-templates/:templateId — controls: A's owner and member keep access", async () => {
      await runControls("update page template", world, async (actor) => {
        await madeBy(actor);
        return inject({ method: "PATCH", url: `/page-templates/${rows.aTemplateId}`, payload: { description: "control edit" } });
      });
      const template = await prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } });
      expect(template.description).toBe("control edit");
    });

    it("[page-templates.route.ts] DELETE /page-templates/:templateId — controls: A's owner and member keep access", async () => {
      await runControls("delete page template", world, async (actor) => {
        // Each fire consumes the template (soft delete); restore it first —
        // the repair is part of the control, not the guard.
        await madeBy(actor);
        return inject({ method: "DELETE", url: `/page-templates/${rows.aTemplateId}` });
      });
      const template = await prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } });
      expect(template.deletedAt).not.toBeNull();
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/versions — controls: A's owner and member keep access", async () => {
      await runControls("publish template version", world, async (actor) => {
        await madeBy(actor);
        return inject({
          method: "POST",
          url: `/page-templates/${rows.aTemplateId}/versions`,
          payload: { blocks: [], variables: [], actions: [], conditions: [], changelog: "control" },
        });
      });
      expect(await prisma.pageTemplateVersion.count({ where: { templateId: rows.aTemplateId } })).toBe(4);
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId/versions — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("list template versions", world, () =>
        inject({ method: "GET", url: `/page-templates/${rows.aTemplateId}/versions` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(rows.aVersion1Id);
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId/versions/:v1/diff/:v2 — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("diff template versions", world, () =>
        inject({ method: "GET", url: `/page-templates/${rows.aTemplateId}/versions/${rows.aVersion1Id}/diff/${rows.aVersion2Id}` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain("added"); // v2 really has one more block than v1
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/instantiate — controls: A's owner and member keep access", async () => {
      await runControls("instantiate page template", world, () =>
        inject({ method: "POST", url: `/page-templates/${rows.aTemplateId}/instantiate`, payload: { variableValues: {} } }),
      );
      // Both instantiations really created pages inside A.
      expect(await prisma.page.count({ where: { workspaceId: world.a.workspace.id } })).toBe(4);
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/preview — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("preview page template", world, () =>
        inject({ method: "POST", url: `/page-templates/${rows.aTemplateId}/preview`, payload: { variableValues: {} } }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret);
    });

    it("[page-templates.route.ts] GET /pages/:pageId/template-instance — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("check template-instance upgrade", world, () =>
        inject({ method: "GET", url: `/pages/${rows.aPageId}/template-instance` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret); // templateName really came back
    });

    it("[page-templates.route.ts] POST /pages/:pageId/template-instance/upgrade — controls: A's owner and member keep access", async () => {
      await runControls("apply template-instance upgrade", world, async () => {
        await resetAInstance(world, rows); // each fire consumes the upgrade slot
        return inject({ method: "POST", url: `/pages/${rows.aPageId}/template-instance/upgrade` });
      });
      const instance = await prisma.templateInstance.findUniqueOrThrow({ where: { id: rows.aInstanceId } });
      expect(instance.upgradeStatus).toBe("current");
    });

    it("[page-templates.route.ts] POST /pages/:pageId/template-instance/dismiss — controls: A's owner and member keep access", async () => {
      await runControls("dismiss template-instance upgrade", world, () =>
        inject({ method: "POST", url: `/pages/${rows.aPageId}/template-instance/dismiss` }),
      );
      const instance = await prisma.templateInstance.findUniqueOrThrow({ where: { id: rows.aInstanceId } });
      expect(instance.upgradeStatus).toBe("dismissed");
    });

    it("[page-templates.route.ts] GET /page-template-categories — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("list page template categories", world, () =>
        inject({ method: "GET", url: "/page-template-categories" }),
      );
      expect(owner.statusCode).toBe(200);
    });

    it("[page-templates.route.ts] GET /gallery/page-templates — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("list gallery page templates", world, () =>
        inject({ method: "GET", url: "/gallery/page-templates" }),
      );
      expect(owner.statusCode).toBe(200);
    });
  });

  describe("rights", () => {
    it("[page-templates.route.ts] POST /workspaces/:workspaceId/page-templates — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "POST", url: aWsUrl(), payload: { sourcePageId: rows.aPageId, name: "guest template" } });
      expectForbidden(res);
    });

    it("[page-templates.route.ts] PATCH /page-templates/:templateId — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "PATCH", url: `/page-templates/${rows.aTemplateId}`, payload: { name: "guest edit" } });
      expectForbidden(res);
    });

    it("[page-templates.route.ts] DELETE /page-templates/:templateId — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "DELETE", url: `/page-templates/${rows.aTemplateId}` });
      expectForbidden(res);
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/versions — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({
        method: "POST",
        url: `/page-templates/${rows.aTemplateId}/versions`,
        payload: { blocks: [], variables: [], actions: [], conditions: [] },
      });
      expectForbidden(res);
    });

    it("[page-templates.route.ts] POST /page-templates/:templateId/instantiate — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "POST", url: `/page-templates/${rows.aTemplateId}/instantiate`, payload: { variableValues: {} } });
      expectForbidden(res);
    });

    it("[page-templates.route.ts] POST /pages/:pageId/template-instance/upgrade — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "POST", url: `/pages/${rows.aPageId}/template-instance/upgrade` });
      expectForbidden(res);
    });

    it("[page-templates.route.ts] POST /pages/:pageId/template-instance/dismiss — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "POST", url: `/pages/${rows.aPageId}/template-instance/dismiss` });
      expectForbidden(res);
    });

    it("[page-templates.route.ts] GET /page-templates/:templateId — rights: guest of A may read (active member)", async () => {
      // §2a: read = the page's own permission where one exists, otherwise
      // active member. No page permission is seeded, so A's guest reads.
      setActingUser(world.a.guest);
      const res = await inject({ method: "GET", url: `/page-templates/${rows.aTemplateId}` });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain(world.secret);
    });

    it("[page-templates.route.ts] GET /workspaces/:workspaceId/page-templates — rights: guest of A may read (active member)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "GET", url: aWsUrl() });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain(world.secret);
    });
  });

  describe("no user", () => {
    const cases: Array<{ name: string; request: () => Request }> = [
      { name: "POST /workspaces/:workspaceId/page-templates", request: () => ({ method: "POST", url: aWsUrl(), payload: { sourcePageId: rows.aPageId, name: "anon" } }) },
      { name: "GET /workspaces/:workspaceId/page-templates", request: () => ({ method: "GET", url: aWsUrl() }) },
      { name: "GET /page-templates/:templateId", request: () => ({ method: "GET", url: `/page-templates/${rows.aTemplateId}` }) },
      { name: "PATCH /page-templates/:templateId", request: () => ({ method: "PATCH", url: `/page-templates/${rows.aTemplateId}`, payload: { name: "anon" } }) },
      { name: "DELETE /page-templates/:templateId", request: () => ({ method: "DELETE", url: `/page-templates/${rows.aTemplateId}` }) },
      { name: "POST /page-templates/:templateId/versions", request: () => ({ method: "POST", url: `/page-templates/${rows.aTemplateId}/versions`, payload: { blocks: [], variables: [], actions: [], conditions: [] } }) },
      { name: "GET /page-templates/:templateId/versions", request: () => ({ method: "GET", url: `/page-templates/${rows.aTemplateId}/versions` }) },
      { name: "GET /page-templates/:templateId/versions/:v1/diff/:v2", request: () => ({ method: "GET", url: `/page-templates/${rows.aTemplateId}/versions/${rows.aVersion1Id}/diff/${rows.aVersion2Id}` }) },
      { name: "POST /page-templates/:templateId/instantiate", request: () => ({ method: "POST", url: `/page-templates/${rows.aTemplateId}/instantiate`, payload: { variableValues: {} } }) },
      { name: "POST /page-templates/:templateId/preview", request: () => ({ method: "POST", url: `/page-templates/${rows.aTemplateId}/preview`, payload: { variableValues: {} } }) },
      { name: "GET /pages/:pageId/template-instance", request: () => ({ method: "GET", url: `/pages/${rows.aPageId}/template-instance` }) },
      { name: "POST /pages/:pageId/template-instance/upgrade", request: () => ({ method: "POST", url: `/pages/${rows.aPageId}/template-instance/upgrade` }) },
      { name: "POST /pages/:pageId/template-instance/dismiss", request: () => ({ method: "POST", url: `/pages/${rows.aPageId}/template-instance/dismiss` }) },
      { name: "GET /page-template-categories", request: () => ({ method: "GET", url: "/page-template-categories" }) },
      { name: "GET /gallery/page-templates", request: () => ({ method: "GET", url: "/gallery/page-templates" }) },
    ];

    it.each(cases)("[page-templates.route.ts] $name — no user gets 401", async ({ request }) => {
      await expectNoUserUnauthorized(request());
    });
  });
});

// ═══ page-automations.route.ts ═══════════════════════════════════════════════

describe("page-automations.route.ts — cross-workspace access control", () => {
  let world: TwoWorkspaceWorld;
  let rows: PageToolRows;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    rows = await seedPageToolRows(world);
  });

  describe("attacks", () => {
    it("[page-automations.route.ts] POST /pages/:pageId/automations — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        {
          method: "POST",
          url: `/pages/${rows.aPageId}/automations`,
          payload: { name: "planted automation", triggerType: "page.updated", triggerConfig: {}, actions: [] },
        },
        {
          automationCount: () => prisma.pageAutomation.count({ where: { pageId: rows.aPageId } }),
          page: () => prisma.page.findUniqueOrThrow({ where: { id: rows.aPageId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] POST /pages/:pageId/automations — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        {
          method: "POST",
          url: `/pages/${rows.aPageId}/automations`,
          payload: { name: "planted automation", triggerType: "page.updated", triggerConfig: {}, actions: [] },
        },
        {
          automationCount: () => prisma.pageAutomation.count({ where: { pageId: rows.aPageId } }),
          page: () => prisma.page.findUniqueOrThrow({ where: { id: rows.aPageId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] GET /pages/:pageId/automations — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/pages/${rows.aPageId}/automations` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] GET /pages/:pageId/automations — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/pages/${rows.aPageId}/automations` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] PATCH /pages/:pageId/automations/:automationId — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "PATCH", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}`, payload: { name: "defaced" } },
        { automation: () => prisma.pageAutomation.findUniqueOrThrow({ where: { id: rows.aAutomationId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] PATCH /pages/:pageId/automations/:automationId — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "PATCH", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}`, payload: { name: "defaced" } },
        { automation: () => prisma.pageAutomation.findUniqueOrThrow({ where: { id: rows.aAutomationId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] PATCH /pages/:pageId/automations/:automationId — id-mixing refused (B's page, A's automation)", async () => {
      // updateAutomation resolves only the automationId; pairing B's own page
      // in the URL with A's automation id must not rename A's automation.
      await expectAttackRefused(
        world.b.owner,
        { method: "PATCH", url: `/pages/${rows.bPageId}/automations/${rows.aAutomationId}`, payload: { name: "defaced" } },
        { automation: () => prisma.pageAutomation.findUniqueOrThrow({ where: { id: rows.aAutomationId } }) },
        world.secret,
        [rows.aAutomationId],
      );
    });

    it("[page-automations.route.ts] DELETE /pages/:pageId/automations/:automationId — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "DELETE", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}` },
        {
          automation: () => prisma.pageAutomation.findUnique({ where: { id: rows.aAutomationId } }),
          logCount: () => prisma.pageAutomationLog.count({ where: { automationId: rows.aAutomationId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] DELETE /pages/:pageId/automations/:automationId — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "DELETE", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}` },
        {
          automation: () => prisma.pageAutomation.findUnique({ where: { id: rows.aAutomationId } }),
          logCount: () => prisma.pageAutomationLog.count({ where: { automationId: rows.aAutomationId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] DELETE /pages/:pageId/automations/:automationId — id-mixing refused (B's page, A's automation)", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "DELETE", url: `/pages/${rows.bPageId}/automations/${rows.aAutomationId}` },
        {
          automation: () => prisma.pageAutomation.findUnique({ where: { id: rows.aAutomationId } }),
          logCount: () => prisma.pageAutomationLog.count({ where: { automationId: rows.aAutomationId } }),
        },
        world.secret,
        [rows.aAutomationId],
      );
    });

    it("[page-automations.route.ts] GET /pages/:pageId/automations/:automationId/logs — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}/logs` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] GET /pages/:pageId/automations/:automationId/logs — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}/logs` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-automations.route.ts] GET /pages/:pageId/automations/:automationId/logs — id-mixing refused (B's page, A's automation)", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/pages/${rows.bPageId}/automations/${rows.aAutomationId}/logs` },
        world.secret,
        [rows.aAutomationId, rows.aAutomationLogId],
      );
    });
  });

  describe("controls", () => {
    // Every member reads this page; changing something of it needs the right to edit.
    beforeEach(async () => {
      await prisma.pagePermission.create({ data: { pageId: rows.aPageId, subjectType: "user", subjectId: world.a.member.id, level: "edit", grantedById: world.a.owner.id } });
    });

    it("[page-automations.route.ts] POST /pages/:pageId/automations — controls: A's owner and member keep access", async () => {
      await runControls("create page automation", world, () =>
        inject({
          method: "POST",
          url: `/pages/${rows.aPageId}/automations`,
          payload: { name: "control automation", triggerType: "page.updated", triggerConfig: {}, actions: [] },
        }),
      );
      expect(await prisma.pageAutomation.count({ where: { pageId: rows.aPageId } })).toBe(3);
    });

    it("[page-automations.route.ts] GET /pages/:pageId/automations — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("list page automations", world, () =>
        inject({ method: "GET", url: `/pages/${rows.aPageId}/automations` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret);
    });

    it("[page-automations.route.ts] PATCH /pages/:pageId/automations/:automationId — controls: A's owner and member keep access", async () => {
      await runControls("update page automation", world, () =>
        inject({ method: "PATCH", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}`, payload: { isActive: false } }),
      );
      const automation = await prisma.pageAutomation.findUniqueOrThrow({ where: { id: rows.aAutomationId } });
      expect(automation.isActive).toBe(false);
    });

    it("[page-automations.route.ts] DELETE /pages/:pageId/automations/:automationId — controls: A's owner and member keep access", async () => {
      await runControls("delete page automation", world, async () => {
        await recreateAAutomation(world, rows); // each fire consumes the automation
        return inject({ method: "DELETE", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}` });
      });
      expect(await prisma.pageAutomation.count({ where: { id: rows.aAutomationId } })).toBe(0);
    });

    it("[page-automations.route.ts] GET /pages/:pageId/automations/:automationId/logs — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("list page automation logs", world, () =>
        inject({ method: "GET", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}/logs` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret); // the seeded log's triggerEvent really came back
    });
  });

  describe("rights", () => {
    it("[page-automations.route.ts] POST /pages/:pageId/automations — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({
        method: "POST",
        url: `/pages/${rows.aPageId}/automations`,
        payload: { name: "guest automation", triggerType: "page.updated", triggerConfig: {}, actions: [] },
      });
      expectForbidden(res);
    });

    it("[page-automations.route.ts] PATCH /pages/:pageId/automations/:automationId — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "PATCH", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}`, payload: { name: "guest edit" } });
      expectForbidden(res);
    });

    it("[page-automations.route.ts] DELETE /pages/:pageId/automations/:automationId — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "DELETE", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}` });
      expectForbidden(res);
    });

    it("[page-automations.route.ts] GET /pages/:pageId/automations — rights: guest of A may read (active member)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "GET", url: `/pages/${rows.aPageId}/automations` });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain(world.secret);
    });
  });

  describe("no user", () => {
    const cases: Array<{ name: string; request: () => Request }> = [
      { name: "POST /pages/:pageId/automations", request: () => ({ method: "POST", url: `/pages/${rows.aPageId}/automations`, payload: { name: "anon", triggerType: "page.updated", triggerConfig: {}, actions: [] } }) },
      { name: "GET /pages/:pageId/automations", request: () => ({ method: "GET", url: `/pages/${rows.aPageId}/automations` }) },
      { name: "PATCH /pages/:pageId/automations/:automationId", request: () => ({ method: "PATCH", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}`, payload: { name: "anon" } }) },
      { name: "DELETE /pages/:pageId/automations/:automationId", request: () => ({ method: "DELETE", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}` }) },
      { name: "GET /pages/:pageId/automations/:automationId/logs", request: () => ({ method: "GET", url: `/pages/${rows.aPageId}/automations/${rows.aAutomationId}/logs` }) },
    ];

    it.each(cases)("[page-automations.route.ts] $name — no user gets 401", async ({ request }) => {
      await expectNoUserUnauthorized(request());
    });
  });
});

// ═══ page-schedules.route.ts ═════════════════════════════════════════════════

describe("page-schedules.route.ts — cross-workspace access control", () => {
  let world: TwoWorkspaceWorld;
  let rows: PageToolRows;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    rows = await seedPageToolRows(world);
  });

  describe("attacks", () => {
    it("[page-schedules.route.ts] POST /workspaces/:workspaceId/page-schedules — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        {
          method: "POST",
          url: `/workspaces/${world.a.workspace.id}/page-schedules`,
          payload: {
            templateId: rows.aTemplateId,
            name: "planted schedule",
            cronExpression: "0 6 * * *",
            timezone: "UTC",
            variableExpressions: {},
          },
        },
        {
          scheduleCount: () => prisma.pageSchedule.count({ where: { workspaceId: world.a.workspace.id } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] POST /workspaces/:workspaceId/page-schedules — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        {
          method: "POST",
          url: `/workspaces/${world.a.workspace.id}/page-schedules`,
          payload: {
            templateId: rows.aTemplateId,
            name: "planted schedule",
            cronExpression: "0 6 * * *",
            timezone: "UTC",
            variableExpressions: {},
          },
        },
        {
          scheduleCount: () => prisma.pageSchedule.count({ where: { workspaceId: world.a.workspace.id } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] POST /workspaces/:workspaceId/page-schedules — id-mixing refused (B's workspace, A's template)", async () => {
      // A member of B creates a schedule in their OWN workspace that runs on
      // A's template — the body's template must belong to the URL's workspace.
      await expectAttackRefused(
        world.b.owner,
        {
          method: "POST",
          url: `/workspaces/${world.b.workspace.id}/page-schedules`,
          payload: {
            templateId: rows.aTemplateId,
            name: "B schedule on A template",
            cronExpression: "0 6 * * *",
            timezone: "UTC",
            variableExpressions: {},
          },
        },
        {
          scheduleCountInA: () => prisma.pageSchedule.count({ where: { workspaceId: world.a.workspace.id } }),
          template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }),
        },
        world.secret,
        [rows.aTemplateId],
      );
    });

    it("[page-schedules.route.ts] GET /workspaces/:workspaceId/page-schedules — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/page-schedules` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] GET /workspaces/:workspaceId/page-schedules — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/page-schedules` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] PATCH /page-schedules/:scheduleId — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "PATCH", url: `/page-schedules/${rows.aScheduleId}`, payload: { name: "defaced" } },
        { schedule: () => prisma.pageSchedule.findUniqueOrThrow({ where: { id: rows.aScheduleId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] PATCH /page-schedules/:scheduleId — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "PATCH", url: `/page-schedules/${rows.aScheduleId}`, payload: { name: "defaced" } },
        { schedule: () => prisma.pageSchedule.findUniqueOrThrow({ where: { id: rows.aScheduleId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] DELETE /page-schedules/:scheduleId — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "DELETE", url: `/page-schedules/${rows.aScheduleId}` },
        { schedule: () => prisma.pageSchedule.findUnique({ where: { id: rows.aScheduleId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] DELETE /page-schedules/:scheduleId — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "DELETE", url: `/page-schedules/${rows.aScheduleId}` },
        { schedule: () => prisma.pageSchedule.findUnique({ where: { id: rows.aScheduleId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] POST /page-schedules/:scheduleId/trigger — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/page-schedules/${rows.aScheduleId}/trigger` },
        {
          schedule: () => prisma.pageSchedule.findUniqueOrThrow({ where: { id: rows.aScheduleId } }),
          pageCountInA: () => prisma.page.count({ where: { workspaceId: world.a.workspace.id } }),
          ownerNotificationCount: () => prisma.notification.count({ where: { userId: world.a.owner.id } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] POST /page-schedules/:scheduleId/trigger — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/page-schedules/${rows.aScheduleId}/trigger` },
        {
          schedule: () => prisma.pageSchedule.findUniqueOrThrow({ where: { id: rows.aScheduleId } }),
          pageCountInA: () => prisma.page.count({ where: { workspaceId: world.a.workspace.id } }),
          ownerNotificationCount: () => prisma.notification.count({ where: { userId: world.a.owner.id } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-schedules.route.ts] POST /page-schedules/:scheduleId/trigger — id-mixing refused (B's schedule running A's template)", async () => {
      // B's schedule was created (seeded) pointing at A's template. Triggering
      // it instantiates A's content into A's workspace — a write into A by a
      // member of B who never joined it.
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/page-schedules/${rows.bScheduleId}/trigger` },
        {
          pageCountInA: () => prisma.page.count({ where: { workspaceId: world.a.workspace.id } }),
          template: () => prisma.pageTemplate.findUniqueOrThrow({ where: { id: rows.aTemplateId } }),
        },
        world.secret,
        [rows.aTemplateId],
      );
    });
  });

  describe("controls", () => {
    it("[page-schedules.route.ts] POST /workspaces/:workspaceId/page-schedules — controls: A's owner and member keep access", async () => {
      await runControls("create page schedule", world, () =>
        inject({
          method: "POST",
          url: `/workspaces/${world.a.workspace.id}/page-schedules`,
          payload: {
            templateId: rows.aTemplateId,
            name: "control schedule",
            cronExpression: "0 6 * * *",
            timezone: "UTC",
            variableExpressions: {},
          },
        }),
      );
      expect(await prisma.pageSchedule.count({ where: { workspaceId: world.a.workspace.id } })).toBe(3);
    });

    it("[page-schedules.route.ts] GET /workspaces/:workspaceId/page-schedules — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("list page schedules", world, () =>
        inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/page-schedules` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret);
    });

    it("[page-schedules.route.ts] PATCH /page-schedules/:scheduleId — controls: A's owner and member keep access", async () => {
      await runControls("update page schedule", world, async (actor) => {
        await recreateASchedule(world, rows, actor.id); // only its maker, an owner or an admin changes one
        return inject({ method: "PATCH", url: `/page-schedules/${rows.aScheduleId}`, payload: { isActive: false } });
      });
      const schedule = await prisma.pageSchedule.findUniqueOrThrow({ where: { id: rows.aScheduleId } });
      expect(schedule.isActive).toBe(false);
    });

    it("[page-schedules.route.ts] DELETE /page-schedules/:scheduleId — controls: A's owner and member keep access", async () => {
      await runControls("delete page schedule", world, async (actor) => {
        await recreateASchedule(world, rows, actor.id); // each fire consumes the schedule
        return inject({ method: "DELETE", url: `/page-schedules/${rows.aScheduleId}` });
      });
      expect(await prisma.pageSchedule.count({ where: { id: rows.aScheduleId } })).toBe(0);
    });

    it("[page-schedules.route.ts] POST /page-schedules/:scheduleId/trigger — controls: A's owner and member keep access", async () => {
      await runControls("trigger page schedule", world, () =>
        inject({ method: "POST", url: `/page-schedules/${rows.aScheduleId}/trigger` }),
      );
      // Both triggers really instantiated the template into A's workspace
      // (seed 2 pages + 2 triggers = 4).
      expect(await prisma.page.count({ where: { workspaceId: world.a.workspace.id } })).toBe(4);
    });
  });

  describe("rights", () => {
    it("[page-schedules.route.ts] POST /workspaces/:workspaceId/page-schedules — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({
        method: "POST",
        url: `/workspaces/${world.a.workspace.id}/page-schedules`,
        payload: {
          templateId: rows.aTemplateId,
          name: "guest schedule",
          cronExpression: "0 6 * * *",
          timezone: "UTC",
          variableExpressions: {},
        },
      });
      expectForbidden(res);
    });

    it("[page-schedules.route.ts] PATCH /page-schedules/:scheduleId — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "PATCH", url: `/page-schedules/${rows.aScheduleId}`, payload: { name: "guest edit" } });
      expectForbidden(res);
    });

    it("[page-schedules.route.ts] DELETE /page-schedules/:scheduleId — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "DELETE", url: `/page-schedules/${rows.aScheduleId}` });
      expectForbidden(res);
    });

    it("[page-schedules.route.ts] POST /page-schedules/:scheduleId/trigger — rights: guest of A refused (403)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "POST", url: `/page-schedules/${rows.aScheduleId}/trigger` });
      expectForbidden(res);
    });

    it("[page-schedules.route.ts] GET /workspaces/:workspaceId/page-schedules — rights: guest of A may read (active member)", async () => {
      setActingUser(world.a.guest);
      const res = await inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/page-schedules` });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain(world.secret);
    });
  });

  describe("no user", () => {
    const cases: Array<{ name: string; request: () => Request }> = [
      { name: "POST /workspaces/:workspaceId/page-schedules", request: () => ({ method: "POST", url: `/workspaces/${world.a.workspace.id}/page-schedules`, payload: { templateId: rows.aTemplateId, name: "anon", cronExpression: "0 6 * * *", timezone: "UTC", variableExpressions: {} } }) },
      { name: "GET /workspaces/:workspaceId/page-schedules", request: () => ({ method: "GET", url: `/workspaces/${world.a.workspace.id}/page-schedules` }) },
      { name: "PATCH /page-schedules/:scheduleId", request: () => ({ method: "PATCH", url: `/page-schedules/${rows.aScheduleId}`, payload: { name: "anon" } }) },
      { name: "DELETE /page-schedules/:scheduleId", request: () => ({ method: "DELETE", url: `/page-schedules/${rows.aScheduleId}` }) },
      { name: "POST /page-schedules/:scheduleId/trigger", request: () => ({ method: "POST", url: `/page-schedules/${rows.aScheduleId}/trigger` }) },
    ];

    it.each(cases)("[page-schedules.route.ts] $name — no user gets 401", async ({ request }) => {
      await expectNoUserUnauthorized(request());
    });
  });
});

// ═══ page-analytics.route.ts ═════════════════════════════════════════════════
//
// Rights note: §2a names no right for analytics, pins or search (only "the
// workspace comes from the URL, never the body; search returns only pages the
// caller can read"), so this file has no guest-refusal rights block. The three
// /users/me/* routes are self-class in the manifest — their "attack" proves
// the caller sees only their own rows, never A's data.

describe("page-analytics.route.ts — cross-workspace access control", () => {
  let world: TwoWorkspaceWorld;
  let rows: PageToolRows;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    rows = await seedPageToolRows(world);
  });

  describe("attacks", () => {
    it("[page-analytics.route.ts] POST /pages/:pageId/views — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/pages/${rows.aPageId}/views`, payload: { workspaceId: world.a.workspace.id } },
        {
          viewCountInA: () => prisma.pageView.count({ where: { workspaceId: world.a.workspace.id } }),
          page: () => prisma.page.findUniqueOrThrow({ where: { id: rows.aPageId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] POST /pages/:pageId/views — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/pages/${rows.aPageId}/views`, payload: { workspaceId: world.a.workspace.id } },
        {
          viewCountInA: () => prisma.pageView.count({ where: { workspaceId: world.a.workspace.id } }),
          page: () => prisma.page.findUniqueOrThrow({ where: { id: rows.aPageId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] POST /pages/:pageId/views — id-mixing refused (B's page, A's workspace in the body)", async () => {
      // The workspace comes from the URL, never the body: recording a view of
      // B's own page with A's workspace id would pollute A's analytics.
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/pages/${rows.bPageId}/views`, payload: { workspaceId: world.a.workspace.id } },
        {
          viewCountInA: () => prisma.pageView.count({ where: { workspaceId: world.a.workspace.id } }),
          viewCountOnBPage: () => prisma.pageView.count({ where: { pageId: rows.bPageId } }),
        },
        world.secret,
        [world.a.workspace.id],
      );
    });

    it("[page-analytics.route.ts] GET /pages/:pageId/analytics — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/pages/${rows.aPageId}/analytics` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] GET /pages/:pageId/analytics — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/pages/${rows.aPageId}/analytics` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] GET /workspaces/:workspaceId/page-analytics — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/page-analytics` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] GET /workspaces/:workspaceId/page-analytics — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/page-analytics` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] POST /pages/:pageId/pin — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/pages/${rows.aPageId}/pin` },
        { pinCount: () => prisma.pagePin.count({ where: { pageId: rows.aPageId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] POST /pages/:pageId/pin — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/pages/${rows.aPageId}/pin` },
        { pinCount: () => prisma.pagePin.count({ where: { pageId: rows.aPageId } }) },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] DELETE /pages/:pageId/pin — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "DELETE", url: `/pages/${rows.aPageId}/pin` },
        {
          pinCount: () => prisma.pagePin.count({ where: { pageId: rows.aPageId } }),
          pins: () => prisma.pagePin.findMany({ where: { pageId: rows.aPageId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] DELETE /pages/:pageId/pin — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "DELETE", url: `/pages/${rows.aPageId}/pin` },
        {
          pinCount: () => prisma.pagePin.count({ where: { pageId: rows.aPageId } }),
          pins: () => prisma.pagePin.findMany({ where: { pageId: rows.aPageId } }),
        },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] GET /workspaces/:workspaceId/my-pages — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/my-pages` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] GET /workspaces/:workspaceId/my-pages — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/my-pages` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] GET /workspaces/:workspaceId/shared-pages — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/shared-pages` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] GET /workspaces/:workspaceId/shared-pages — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/shared-pages` },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] POST /workspaces/:workspaceId/pages/search/advanced — outsider refused", async () => {
      await expectReadAttackRefused(
        world.b.owner,
        { method: "POST", url: `/workspaces/${world.a.workspace.id}/pages/search/advanced`, payload: { text: "page" } },
        world.secret,
        victimIds(rows, world),
      );
    });

    it("[page-analytics.route.ts] POST /workspaces/:workspaceId/pages/search/advanced — demo refused", async () => {
      await expectReadAttackRefused(
        world.demo.user,
        { method: "POST", url: `/workspaces/${world.a.workspace.id}/pages/search/advanced`, payload: { text: "page" } },
        world.secret,
        victimIds(rows, world),
      );
    });

    // ── self routes: only the caller's own rows may come back ──
    it("[page-analytics.route.ts] GET /users/me/page-pins — outsider sees only their own rows", async () => {
      for (const actor of [world.b.owner, world.demo.user]) {
        setActingUser(actor);
        const res = await inject({ method: "GET", url: "/users/me/page-pins" });
        expect(res.statusCode).toBeLessThan(500);
        expectNoLeak(res, world.secret, victimIds(rows, world));
      }
    });

    it("[page-analytics.route.ts] GET /users/me/recently-visited — outsider sees only their own rows", async () => {
      for (const actor of [world.b.owner, world.demo.user]) {
        setActingUser(actor);
        const res = await inject({ method: "GET", url: "/users/me/recently-visited" });
        expect(res.statusCode).toBeLessThan(500);
        expectNoLeak(res, world.secret, victimIds(rows, world));
      }
    });

    it("[page-analytics.route.ts] GET /users/me/pages-awaiting-review — outsider sees only their own rows", async () => {
      for (const actor of [world.b.owner, world.demo.user]) {
        setActingUser(actor);
        const res = await inject({ method: "GET", url: "/users/me/pages-awaiting-review" });
        expect(res.statusCode).toBeLessThan(500);
        expectNoLeak(res, world.secret, victimIds(rows, world));
      }
    });
  });

  describe("controls", () => {
    it("[page-analytics.route.ts] POST /pages/:pageId/views — controls: A's owner and member keep access", async () => {
      await runControls("record page view", world, () =>
        inject({ method: "POST", url: `/pages/${rows.aPageId}/views`, payload: { workspaceId: world.a.workspace.id } }),
      );
      // Both views really landed in A's analytics (seed 1 + 2 = 3).
      expect(await prisma.pageView.count({ where: { workspaceId: world.a.workspace.id } })).toBe(3);
    });

    it("[page-analytics.route.ts] GET /pages/:pageId/analytics — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("get page analytics", world, () =>
        inject({ method: "GET", url: `/pages/${rows.aPageId}/analytics` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret); // the seeded view's searchQuery really came back
    });

    it("[page-analytics.route.ts] GET /workspaces/:workspaceId/page-analytics — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("get workspace page analytics", world, () =>
        inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/page-analytics` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret); // A's page titles really came back
    });

    it("[page-analytics.route.ts] POST /pages/:pageId/pin — controls: A's owner and member keep access", async () => {
      // Fires against the pin-less second A page (the seed pins on aPage stay
      // intact for the DELETE control below).
      await runControls("pin page", world, () =>
        inject({ method: "POST", url: `/pages/${rows.aPage2Id}/pin` }),
      );
      expect(await prisma.pagePin.count({ where: { pageId: rows.aPage2Id } })).toBe(2);
    });

    it("[page-analytics.route.ts] DELETE /pages/:pageId/pin — controls: A's owner and member keep access", async () => {
      await runControls("unpin page", world, () =>
        inject({ method: "DELETE", url: `/pages/${rows.aPageId}/pin` }),
      );
      // Each fire removed its caller's own seeded pin — both are gone.
      expect(await prisma.pagePin.count({ where: { pageId: rows.aPageId } })).toBe(0);
    });

    it("[page-analytics.route.ts] GET /users/me/page-pins — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("list my page pins", world, () =>
        inject({ method: "GET", url: "/users/me/page-pins" }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret); // their own pin on A's page really came back
    });

    it("[page-analytics.route.ts] GET /users/me/recently-visited — controls: A's owner and member keep access", async () => {
      const { member } = await runControls("list recently visited", world, () =>
        inject({ method: "GET", url: "/users/me/recently-visited" }),
      );
      // The seeded view belongs to A's member — their list shows A's page.
      expect(member.statusCode).toBe(200);
      expect(member.body).toContain(world.secret);
    });

    it("[page-analytics.route.ts] GET /workspaces/:workspaceId/my-pages — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("list my pages", world, () =>
        inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/my-pages` }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret); // the owner's own A page really came back
    });

    it("[page-analytics.route.ts] GET /workspaces/:workspaceId/shared-pages — controls: A's owner and member keep access", async () => {
      await runControls("list shared pages", world, () =>
        inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/shared-pages` }),
      );
    });

    it("[page-analytics.route.ts] GET /users/me/pages-awaiting-review — controls: A's owner and member keep access", async () => {
      await runControls("list pages awaiting review", world, () =>
        inject({ method: "GET", url: "/users/me/pages-awaiting-review" }),
      );
    });

    it("[page-analytics.route.ts] POST /workspaces/:workspaceId/pages/search/advanced — controls: A's owner and member keep access", async () => {
      const { owner } = await runControls("advanced page search", world, () =>
        inject({ method: "POST", url: `/workspaces/${world.a.workspace.id}/pages/search/advanced`, payload: { text: "page" } }),
      );
      expect(owner.statusCode).toBe(200);
      expect(owner.body).toContain(world.secret); // A's own page really came back
    });
  });

  describe("no user", () => {
    const cases: Array<{ name: string; request: () => Request }> = [
      { name: "POST /pages/:pageId/views", request: () => ({ method: "POST", url: `/pages/${rows.aPageId}/views`, payload: { workspaceId: world.a.workspace.id } }) },
      { name: "GET /pages/:pageId/analytics", request: () => ({ method: "GET", url: `/pages/${rows.aPageId}/analytics` }) },
      { name: "GET /workspaces/:workspaceId/page-analytics", request: () => ({ method: "GET", url: `/workspaces/${world.a.workspace.id}/page-analytics` }) },
      { name: "POST /pages/:pageId/pin", request: () => ({ method: "POST", url: `/pages/${rows.aPageId}/pin` }) },
      { name: "DELETE /pages/:pageId/pin", request: () => ({ method: "DELETE", url: `/pages/${rows.aPageId}/pin` }) },
      { name: "GET /users/me/page-pins", request: () => ({ method: "GET", url: "/users/me/page-pins" }) },
      { name: "GET /users/me/recently-visited", request: () => ({ method: "GET", url: "/users/me/recently-visited" }) },
      { name: "GET /workspaces/:workspaceId/my-pages", request: () => ({ method: "GET", url: `/workspaces/${world.a.workspace.id}/my-pages` }) },
      { name: "GET /workspaces/:workspaceId/shared-pages", request: () => ({ method: "GET", url: `/workspaces/${world.a.workspace.id}/shared-pages` }) },
      { name: "GET /users/me/pages-awaiting-review", request: () => ({ method: "GET", url: "/users/me/pages-awaiting-review" }) },
      { name: "POST /workspaces/:workspaceId/pages/search/advanced", request: () => ({ method: "POST", url: `/workspaces/${world.a.workspace.id}/pages/search/advanced`, payload: { text: "page" } }) },
    ];

    it.each(cases)("[page-analytics.route.ts] $name — no user gets 401", async ({ request }) => {
      await expectNoUserUnauthorized(request());
    });
  });
});
