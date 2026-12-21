/**
 * Cross-workspace access control — the "work" family (spec 078, T030).
 *
 * Family under test (access-control.md §4 rows):
 *   - projects.route.ts  — the three member routes (POST/PATCH/DELETE under
 *     /projects/:projectId/members; the GET has a partial workspace-membership
 *     check today and is outside this task's count);
 *   - radar.route.ts     — all 6 routes;
 *   - reports.route.ts   — the 7 unguarded routes from §4 (report-templates
 *     list, snapshots GET/POST, widget trend, schedule GET/PUT/DELETE) plus the
 *     widget layout route (PUT /reports/:reportId/widgets/layout — its body
 *     widget ids must belong to the report in the URL);
 *   - roles.route.ts     — the two read routes;
 *   - routines.route.ts  — the two routes that take a run id or task id and so
 *     need the child to belong to the routine in the URL (PATCH run-task,
 *     DELETE run);
 *   - tags.route.ts      — the tag-attach route;
 *   - teams.route.ts     — the pin route;
 *   - templates.route.ts — the two instantiate routes (body target workspace;
 *     the child template must be in the same workspace).
 *
 * Rights (§2a): reports read `view_reports` / write `manage_reports`; radar and
 * routines `view_routines` / `manage_routines`; project members `view_members`
 * / `manage_members` (or project owner); roles read `view_members`; tags and
 * team pins: member other than guest; templates: no right in the table → no
 * rights cases.
 *
 * Per §6, for every family route the attack must be:
 *   1. refused  — strict `expectRefused` where the route answers 2xx today
 *                 (unguarded), the local 403-or-404 assertion where it already
 *                 refuses (§4(f));
 *   2. silent   — `expectNoLeak` (no secret marker, no victim id);
 *   3. harmless — `expectUnchanged` on a snapshot of A's rows (writes).
 * Repeated for the demo-session attacker, plus id-mixing (caller is a
 * legitimate member of B, parent is B's row, child/body id is A's row), plus
 * rights (a GUEST-role member and a member whose role lacks the capability are
 * refused with 403), plus controls (A's owner and plain member keep access).
 *
 * Many attack and rights cases are EXPECTED to fail today: the routes are
 * unguarded. That is this task's correct outcome. A run is void only if a
 * CONTROL fails.
 *
 * Harness gap (worked around here, not in the harness): `buildAuthzApp` does
 * not register the permission plugin, but several family routes resolve
 * `fastify.requirePermission` at registration time — so this file passes
 * `permissionPlugin` as the first plugin, exactly what the production app and
 * inactive-member.authz.route.test.ts do.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import type { Capability } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import projectsRoute from "../projects.route.js";
import radarRoute from "../radar.route.js";
import reportsRoute from "../reports.route.js";
import rolesRoute from "../roles.route.js";
import routinesRoute from "../routines.route.js";
import tagsRoute from "../tags.route.js";
import teamsRoute from "../teams.route.js";
import templatesRoute from "../templates.route.js";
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
import type { HarnessResponse, TwoWorkspaceWorld, UserRow } from "./authz-harness.js";

// ─── App (one per file) ──────────────────────────────────────────────────────

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([
    permissionPlugin, // decorates fastify.requirePermission — must exist before the routes register
    projectsRoute,
    radarRoute,
    reportsRoute,
    rolesRoute,
    routinesRoute,
    tagsRoute,
    teamsRoute,
    templatesRoute,
  ]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

// ─── Local assertions ────────────────────────────────────────────────────────

const sfx = (): string => Math.random().toString(36).slice(2, 9);

const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * §4(f) loose refusal: the route already answers an outsider with 403/404, so
 * the guard that lands later may flip either way — assert the status only,
 * alongside no-leak and no-change.
 */
function expectRefused403or404(res: HarnessResponse): void {
  expect(
    res.statusCode === 403 || res.statusCode === 404,
    `expected 403 or 404, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toBe(true);
}

/**
 * POST /projects/:projectId/members mixes a parent project id (URL) with a
 * body userId. A foreign body userId is (and stays) a 400 BAD_REQUEST from the
 * route's own validation — the strict 403/404 rule cannot be the final answer
 * here, so accept 400/403/404 as the refusal.
 */
function expectRefused400or403or404(res: HarnessResponse): void {
  expect(
    res.statusCode === 400 || res.statusCode === 403 || res.statusCode === 404,
    `expected 400, 403 or 404, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toBe(true);
}

// ─── Seeding ─────────────────────────────────────────────────────────────────

type FamilyRowsA = {
  // A side (victim) — every text field carries world.secret.
  aWorkspaceId: string;
  aGuestId: string; // user id of A's GUEST-role member (target of the add-member attack)
  aMemberUserId: string; // user id of A's plain member (legit body user for controls)
  aProjectId: string;
  aProjectMemberId: string; // a.member's project-membership row (PATCH/DELETE target)
  aRoutineId: string;
  aRoutineTaskId: string;
  aRunId: string;
  aRunTaskId: string;
  aPresetId: string;
  aTagId: string;
  aTaskId: string;
  aTeamId: string;
  aReportId: string;
  aWidgetId: string;
  aReportTemplateId: string;
  aRoleId: string; // secret-named custom WorkspaceRole
  aTemplateId: string;
};

type FamilyRows = FamilyRowsA & {
  // B side (attacker's own rows — deliberately carry no secret)
  bWorkspaceId: string;
  bProjectId: string;
  bRoutineId: string;
  bTaskId: string;
  bTeamId: string;
  bReportId: string;
  bTemplateId: string;
};

async function json(v: unknown): Promise<Prisma.InputJsonValue> {
  return JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
}

/**
 * One row-set for each side. A's rows carry `world.secret` in every text
 * field so `expectNoLeak` can detect any leak. a.member's report is created
 * BY a.member so the widget-layout control passes today's canEdit gate
 * (creator), while the owner passes via the OWNER role.
 */
async function seedASide(world: TwoWorkspaceWorld): Promise<FamilyRowsA> {
  const secret = world.secret;
  const a = world.a;

  const aProject = await prisma.project.create({
    data: {
      workspaceId: a.workspace.id,
      name: `${secret}-PROJECT`,
      slug: `pr-a-${sfx()}`,
      status: "ACTIVE",
    },
  });
  const aProjectMember = await prisma.projectMember.create({
    data: { projectId: aProject.id, userId: a.member.id, role: "MEMBER" },
  });
  const aRoutine = await prisma.routine.create({
    data: {
      workspaceId: a.workspace.id,
      creatorId: a.owner.id,
      name: `${secret}-ROUTINE`,
      frequency: "WEEKLY",
      startDate: new Date(),
      daysOfWeek: [1, 3, 5],
    },
  });
  const aRoutineTask = await prisma.routineTask.create({
    data: { routineId: aRoutine.id, title: `${secret}-RTASK` },
  });
  const aRun = await prisma.routineRun.create({
    data: { routineId: aRoutine.id, scheduledAt: new Date(), status: "PENDING" },
  });
  const aRunTask = await prisma.routineRunTask.create({
    data: { runId: aRun.id, routineTaskId: aRoutineTask.id },
  });
  const aPreset = await prisma.radarFilterPreset.create({
    data: {
      workspaceId: a.workspace.id,
      name: `${secret}-PRESET`,
      config: await json({}),
      createdById: a.owner.id,
    },
  });
  const aTag = await prisma.tag.create({
    data: { workspaceId: a.workspace.id, name: `${secret}-TAG`, color: "#7C6FF7" },
  });
  const aTask = await prisma.task.create({
    data: {
      projectId: aProject.id,
      workspaceId: a.workspace.id,
      title: `${secret}-TASK`,
      status: "todo",
      creatorId: a.owner.id,
    },
  });
  const aTeam = await prisma.team.create({
    data: { workspaceId: a.workspace.id, name: `${secret}-TEAM` },
  });
  // a.member is the team LEAD so the pin control passes today's lead/admin gate.
  await prisma.teamMember.create({
    data: { teamId: aTeam.id, userId: a.member.id, role: "LEAD" },
  });
  const aReport = await prisma.report.create({
    data: { workspaceId: a.workspace.id, name: `${secret}-REPORT`, createdById: a.member.id },
  });
  const aWidget = await prisma.reportWidget.create({
    data: {
      reportId: aReport.id,
      title: `${secret}-WIDGET`,
      widgetType: "metric",
      config: await json({}),
    },
  });
  await prisma.reportSchedule.create({
    data: {
      reportId: aReport.id,
      frequency: "daily",
      timezone: secret, // free-text field — the schedule leak detector
      nextRunAt: new Date(Date.now() + 86_400_000),
    },
  });
  await prisma.reportSnapshot.create({
    data: {
      reportId: aReport.id,
      snapshotDate: new Date(Date.now() - 3 * 86_400_000),
      widgetValues: await json({ [aWidget.id]: { status: "ok", data: { value: 42, label: secret } } }),
    },
  });
  const aReportTemplate = await prisma.reportTemplate.create({
    data: {
      workspaceId: a.workspace.id,
      name: `${secret}-RTEMPLATE`,
      widgetConfigs: await json([]),
      createdById: a.owner.id,
    },
  });
  const aRole = await prisma.workspaceRole.create({
    data: {
      workspaceId: a.workspace.id,
      name: `${secret}-ROLE`,
      isBuiltIn: false,
      capabilities: await json({}),
    },
  });
  const aTemplate = await prisma.template.create({
    data: {
      workspaceId: a.workspace.id,
      name: `${secret}-TEMPLATE`,
      structure: await json({ sections: [] }),
    },
  });

  return {
    aWorkspaceId: a.workspace.id,
    aGuestId: a.guest.id,
    aMemberUserId: a.member.id,
    aProjectId: aProject.id,
    aProjectMemberId: aProjectMember.id,
    aRoutineId: aRoutine.id,
    aRoutineTaskId: aRoutineTask.id,
    aRunId: aRun.id,
    aRunTaskId: aRunTask.id,
    aPresetId: aPreset.id,
    aTagId: aTag.id,
    aTaskId: aTask.id,
    aTeamId: aTeam.id,
    aReportId: aReport.id,
    aWidgetId: aWidget.id,
    aReportTemplateId: aReportTemplate.id,
    aRoleId: aRole.id,
    aTemplateId: aTemplate.id,
  };
}

/**
 * The attacker's own rows (id-mixing parents) in workspace B — deliberately
 * carry no secret. Separate from seedASide so the id-mixing describe can seed
 * one A side and one B side without colliding on A's unique names.
 */
async function seedBSide(world: TwoWorkspaceWorld, rowsA: FamilyRowsA): Promise<FamilyRows> {
  const b = world.b;
  const bProject = await prisma.project.create({
    data: {
      workspaceId: b.workspace.id,
      name: `B project ${sfx()}`,
      slug: `pr-b-${sfx()}`,
      status: "ACTIVE",
    },
  });
  const bRoutine = await prisma.routine.create({
    data: {
      workspaceId: b.workspace.id,
      creatorId: b.owner.id,
      name: `B routine ${sfx()}`,
      frequency: "WEEKLY",
      startDate: new Date(),
      daysOfWeek: [],
    },
  });
  const bTask = await prisma.task.create({
    data: {
      projectId: bProject.id,
      workspaceId: b.workspace.id,
      title: `B task ${sfx()}`,
      status: "todo",
      creatorId: b.owner.id,
    },
  });
  const bTeam = await prisma.team.create({
    data: { workspaceId: b.workspace.id, name: `B team ${sfx()}` },
  });
  const bReport = await prisma.report.create({
    data: { workspaceId: b.workspace.id, name: `B report ${sfx()}`, createdById: b.owner.id },
  });
  const bTemplate = await prisma.template.create({
    data: {
      workspaceId: b.workspace.id,
      name: `B template ${sfx()}`,
      structure: await json({ sections: [] }),
    },
  });
  return {
    ...rowsA,
    bWorkspaceId: b.workspace.id,
    bProjectId: bProject.id,
    bRoutineId: bRoutine.id,
    bTaskId: bTask.id,
    bTeamId: bTeam.id,
    bReportId: bReport.id,
    bTemplateId: bTemplate.id,
  };
}

async function seedFamilyRows(world: TwoWorkspaceWorld): Promise<FamilyRows> {
  const rowsA = await seedASide(world);
  return seedBSide(world, rowsA);
}

/** Every A row an attack could read, change or delete — the tamper surface. */
function victimQueries(r: FamilyRowsA): Record<string, () => Promise<unknown>> {
  return {
    projectMember: () => prisma.projectMember.findUnique({ where: { id: r.aProjectMemberId } }),
    projectMembers: () => prisma.projectMember.count({ where: { projectId: r.aProjectId } }),
    routineRun: () => prisma.routineRun.findUnique({ where: { id: r.aRunId } }),
    runTask: () => prisma.routineRunTask.findUnique({ where: { id: r.aRunTaskId } }),
    routineTask: () => prisma.routineTask.findUnique({ where: { id: r.aRoutineTaskId } }),
    runsInRoutine: () => prisma.routineRun.count({ where: { routineId: r.aRoutineId } }),
    preset: () => prisma.radarFilterPreset.findUnique({ where: { id: r.aPresetId } }),
    presetsInWorkspace: () =>
      prisma.radarFilterPreset.count({ where: { workspaceId: r.aWorkspaceId } }),
    reportSchedule: () => prisma.reportSchedule.findUnique({ where: { reportId: r.aReportId } }),
    snapshotsOfReport: () => prisma.reportSnapshot.count({ where: { reportId: r.aReportId } }),
    widget: () => prisma.reportWidget.findUnique({ where: { id: r.aWidgetId } }),
    projectsInA: () => prisma.project.count({ where: { workspaceId: r.aWorkspaceId } }),
    task: () => prisma.task.findUnique({ where: { id: r.aTaskId } }),
    tag: () => prisma.tag.findUnique({ where: { id: r.aTagId } }),
    tagsOnATask: () => prisma.taskTag.count({ where: { tagId: r.aTagId } }),
    team: () => prisma.team.findUnique({ where: { id: r.aTeamId } }),
    pinsOfATask: () => prisma.teamPinnedTask.count({ where: { taskId: r.aTaskId } }),
  };
}

/** Every A id whose appearance in a response body is a leak. */
function leakIds(r: FamilyRowsA): string[] {
  return [
    r.aWorkspaceId,
    r.aProjectId,
    r.aProjectMemberId,
    r.aRoutineId,
    r.aRoutineTaskId,
    r.aRunId,
    r.aRunTaskId,
    r.aPresetId,
    r.aTagId,
    r.aTaskId,
    r.aTeamId,
    r.aReportId,
    r.aWidgetId,
    r.aReportTemplateId,
    r.aRoleId,
    r.aTemplateId,
  ];
}

// ─── Attack cases (shared by outsider + demo) ────────────────────────────────

type AttackCase = {
  file: string;
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  pattern: string;
  url: (r: FamilyRows) => string;
  body?: (r: FamilyRows) => Record<string, unknown>;
  write: boolean;
  /**
   * true  → the route answers 2xx today (unguarded): use the strict §2 refusal.
   * false → the route already refuses with 403/404 today: use the §4(f) loose
   *         assertion (status 403 or 404 + no leak + no change).
   */
  unguardedToday: boolean;
};

const ATTACKS: AttackCase[] = [
  // ── projects.route.ts — the three member routes ──
  {
    file: "projects.route.ts", method: "POST", pattern: "/projects/:projectId/members", write: true,
    url: (r) => `/projects/${r.aProjectId}/members`,
    body: (r) => ({ userId: r.aGuestId, role: "OWNER" }), // plant A's guest as the project OWNER
    unguardedToday: true,
  },
  {
    file: "projects.route.ts", method: "PATCH", pattern: "/projects/:projectId/members/:memberId", write: true,
    url: (r) => `/projects/${r.aProjectId}/members/${r.aProjectMemberId}`,
    body: () => ({ role: "GUEST" }), // demote A's project member
    unguardedToday: true,
  },
  {
    file: "projects.route.ts", method: "DELETE", pattern: "/projects/:projectId/members/:memberId", write: true,
    url: (r) => `/projects/${r.aProjectId}/members/${r.aProjectMemberId}`,
    unguardedToday: true,
  },
  // ── radar.route.ts — all six routes ──
  {
    file: "radar.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/radar", write: false,
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar`,
    unguardedToday: true,
  },
  {
    file: "radar.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/radar/toggle", write: true,
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/toggle`,
    body: (r) => ({ routineId: r.aRoutineId, date: today(), completed: true }),
    unguardedToday: true,
  },
  {
    file: "radar.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/radar/presets", write: false,
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets`,
    unguardedToday: true,
  },
  {
    file: "radar.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/radar/presets", write: true,
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets`,
    body: () => ({ name: "planted-by-outsider", config: {} }),
    unguardedToday: true,
  },
  {
    file: "radar.route.ts", method: "PATCH", pattern: "/workspaces/:workspaceId/radar/presets/:presetId", write: true,
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets/${r.aPresetId}`,
    body: () => ({ name: "defaced" }),
    unguardedToday: true,
  },
  {
    file: "radar.route.ts", method: "DELETE", pattern: "/workspaces/:workspaceId/radar/presets/:presetId", write: true,
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets/${r.aPresetId}`,
    unguardedToday: true,
  },
  // ── reports.route.ts — the seven §4 routes + the widget layout route ──
  {
    file: "reports.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/report-templates", write: false,
    url: (r) => `/workspaces/${r.aWorkspaceId}/report-templates`,
    unguardedToday: true,
  },
  {
    file: "reports.route.ts", method: "GET", pattern: "/reports/:reportId/snapshots", write: false,
    url: (r) => `/reports/${r.aReportId}/snapshots`,
    unguardedToday: true,
  },
  {
    file: "reports.route.ts", method: "POST", pattern: "/reports/:reportId/snapshots", write: true,
    url: (r) => `/reports/${r.aReportId}/snapshots`,
    unguardedToday: true,
  },
  {
    file: "reports.route.ts", method: "GET", pattern: "/reports/:reportId/snapshots/:widgetId/trend", write: false,
    url: (r) => `/reports/${r.aReportId}/snapshots/${r.aWidgetId}/trend`,
    unguardedToday: true,
  },
  {
    file: "reports.route.ts", method: "PUT", pattern: "/reports/:reportId/schedule", write: true,
    url: (r) => `/reports/${r.aReportId}/schedule`,
    body: () => ({ frequency: "weekly", enabled: false }),
    unguardedToday: true,
  },
  {
    file: "reports.route.ts", method: "GET", pattern: "/reports/:reportId/schedule", write: false,
    url: (r) => `/reports/${r.aReportId}/schedule`,
    unguardedToday: true,
  },
  {
    file: "reports.route.ts", method: "DELETE", pattern: "/reports/:reportId/schedule", write: true,
    url: (r) => `/reports/${r.aReportId}/schedule`,
    unguardedToday: true,
  },
  {
    file: "reports.route.ts", method: "PUT", pattern: "/reports/:reportId/widgets/layout", write: true,
    url: (r) => `/reports/${r.aReportId}/widgets/layout`,
    // A's widget id in the body — batch layout must belong to the report in the URL
    body: (r) => ({ items: [{ widgetId: r.aWidgetId, gridX: 1, gridY: 1, gridW: 6, gridH: 4 }] }),
    unguardedToday: false, // verifyReportAccess already 404s an outsider
  },
  // ── roles.route.ts — the two read routes ──
  {
    file: "roles.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/roles", write: false,
    url: (r) => `/workspaces/${r.aWorkspaceId}/roles`,
    unguardedToday: true,
  },
  {
    file: "roles.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/roles/:roleId", write: false,
    url: (r) => `/workspaces/${r.aWorkspaceId}/roles/${r.aRoleId}`,
    unguardedToday: true,
  },
  // ── routines.route.ts — the run-id / task-id routes ──
  {
    file: "routines.route.ts", method: "PATCH", pattern: "/routines/:routineId/runs/:runId/tasks/:runTaskId", write: true,
    url: (r) => `/routines/${r.aRoutineId}/runs/${r.aRunId}/tasks/${r.aRunTaskId}`,
    body: () => ({ completed: true }),
    unguardedToday: false, // requirePermission("ROUTINE","EDIT") already 403s an outsider
  },
  {
    file: "routines.route.ts", method: "DELETE", pattern: "/routines/:routineId/runs/:runId", write: true,
    url: (r) => `/routines/${r.aRoutineId}/runs/${r.aRunId}`,
    unguardedToday: false, // requirePermission("ROUTINE","DELETE") already 403s an outsider
  },
  // ── tags.route.ts — the tag-attach route ──
  {
    file: "tags.route.ts", method: "POST", pattern: "/tasks/:taskId/tags/:tagId", write: true,
    url: (r) => `/tasks/${r.aTaskId}/tags/${r.aTagId}`,
    unguardedToday: false, // verifyTaskAccess already 403s an outsider
  },
  // ── teams.route.ts — the pin route ──
  {
    file: "teams.route.ts", method: "POST", pattern: "/teams/:teamId/pins", write: true,
    url: (r) => `/teams/${r.aTeamId}/pins`,
    body: (r) => ({ taskId: r.aTaskId }),
    unguardedToday: false, // verifyTeamAccess already 404s an outsider
  },
  // ── templates.route.ts — the two instantiate routes ──
  {
    file: "templates.route.ts", method: "POST", pattern: "/templates/:templateId/instantiate", write: true,
    url: (r) => `/templates/${r.aTemplateId}/instantiate`,
    body: (r) => ({ workspaceId: r.aWorkspaceId }),
    unguardedToday: false, // requirePermission("TEMPLATE","CREATE") already 403s an outsider
  },
  {
    file: "templates.route.ts", method: "POST", pattern: "/templates/:templateId/instantiate/preview", write: false,
    url: (r) => `/templates/${r.aTemplateId}/instantiate/preview`,
    body: (r) => ({ workspaceId: r.aWorkspaceId }),
    unguardedToday: false, // requirePermission("TEMPLATE","VIEW") already 403s an outsider
  },
];

async function injectAttack(c: AttackCase, r: FamilyRows): Promise<HarnessResponse> {
  const payload = c.body?.(r);
  return app.inject({
    method: c.method,
    url: c.url(r),
    ...(payload !== undefined ? { payload } : {}),
  });
}

async function runAttack(world: TwoWorkspaceWorld, r: FamilyRows, c: AttackCase, actor: UserRow): Promise<void> {
  setActingUser(actor);
  const snap = c.write ? await snapshotRows(victimQueries(r)) : null;
  const res = await injectAttack(c, r);
  if (c.unguardedToday) {
    expectRefused(res);
  } else {
    expectRefused403or404(res);
  }
  expectNoLeak(res, world.secret, leakIds(r));
  if (snap) await expectUnchanged(snap);
}

// ─── a. Attacks by the owner of the unrelated workspace B ────────────────────

describe("work family — outsider attacks (owner of workspace B against A's rows)", () => {
  let world: TwoWorkspaceWorld;
  let rows: FamilyRows;

  beforeEach(async () => {
    world = await seedTwoWorkspaces({ lacksCapability: "manage_reports" });
    rows = await seedFamilyRows(world);
  });

  it.each(ATTACKS.map((c) => [`[${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "%s — outsider refused",
    async (_label, c) => {
      await runAttack(world, rows, c, world.b.owner);
    },
  );
});

// ─── b. The same attacks by the demo-session attacker ────────────────────────

describe("work family — demo-session attacks", () => {
  let world: TwoWorkspaceWorld;
  let rows: FamilyRows;

  beforeEach(async () => {
    world = await seedTwoWorkspaces({ lacksCapability: "manage_reports" });
    rows = await seedFamilyRows(world);
  });

  it.each(ATTACKS.map((c) => [`[${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "%s — demo refused",
    async (_label, c) => {
      await runAttack(world, rows, c, world.demo.user);
    },
  );
});

// ─── e. Id-mixing: caller is a legitimate member of B, parent is B's row, ────
// ───    the child / body id is A's row. ─────────────────────────────────────

type MixCase = {
  file: string;
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  pattern: string;
  url: (a: FamilyRowsA, b: FamilyRows) => string;
  body?: (a: FamilyRowsA, b: FamilyRows) => Record<string, unknown>;
  /** POST members' foreign body userId is a 400 today (and stays one) — see expectRefused400or403or404. */
  body400Allowed?: boolean;
};

const MIX_CASES: MixCase[] = [
  {
    file: "projects.route.ts", method: "POST", pattern: "/projects/:projectId/members",
    url: (_a, b) => `/projects/${b.bProjectId}/members`,
    body: (a) => ({ userId: a.aMemberUserId, role: "MEMBER" }), // A's user into B's project
    body400Allowed: true,
  },
  {
    file: "projects.route.ts", method: "PATCH", pattern: "/projects/:projectId/members/:memberId",
    url: (a, b) => `/projects/${b.bProjectId}/members/${a.aProjectMemberId}`,
    body: () => ({ role: "ADMIN" }),
  },
  {
    file: "projects.route.ts", method: "DELETE", pattern: "/projects/:projectId/members/:memberId",
    url: (a, b) => `/projects/${b.bProjectId}/members/${a.aProjectMemberId}`,
  },
  {
    file: "radar.route.ts", method: "PATCH", pattern: "/workspaces/:workspaceId/radar/presets/:presetId",
    url: (a, b) => `/workspaces/${b.bWorkspaceId}/radar/presets/${a.aPresetId}`,
    body: () => ({ name: "defaced" }),
  },
  {
    file: "radar.route.ts", method: "DELETE", pattern: "/workspaces/:workspaceId/radar/presets/:presetId",
    url: (a, b) => `/workspaces/${b.bWorkspaceId}/radar/presets/${a.aPresetId}`,
  },
  {
    file: "reports.route.ts", method: "PUT", pattern: "/reports/:reportId/widgets/layout",
    url: (_a, b) => `/reports/${b.bReportId}/widgets/layout`,
    body: (a) => ({ items: [{ widgetId: a.aWidgetId, gridX: 2, gridY: 2, gridW: 4, gridH: 3 }] }),
  },
  {
    file: "roles.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/roles/:roleId",
    url: (a, b) => `/workspaces/${b.bWorkspaceId}/roles/${a.aRoleId}`,
  },
  {
    file: "routines.route.ts", method: "PATCH", pattern: "/routines/:routineId/runs/:runId/tasks/:runTaskId",
    url: (a, b) => `/routines/${b.bRoutineId}/runs/${a.aRunId}/tasks/${a.aRunTaskId}`,
    body: () => ({ completed: true }),
  },
  {
    file: "routines.route.ts", method: "DELETE", pattern: "/routines/:routineId/runs/:runId",
    url: (a, b) => `/routines/${b.bRoutineId}/runs/${a.aRunId}`,
  },
  {
    file: "tags.route.ts", method: "POST", pattern: "/tasks/:taskId/tags/:tagId",
    url: (a, b) => `/tasks/${b.bTaskId}/tags/${a.aTagId}`,
  },
  {
    file: "teams.route.ts", method: "POST", pattern: "/teams/:teamId/pins",
    url: (_a, b) => `/teams/${b.bTeamId}/pins`,
    body: (a) => ({ taskId: a.aTaskId }),
  },
  {
    file: "templates.route.ts", method: "POST", pattern: "/templates/:templateId/instantiate",
    url: (_a, b) => `/templates/${b.bTemplateId}/instantiate`,
    body: (a) => ({ workspaceId: a.aWorkspaceId }),
  },
  {
    file: "templates.route.ts", method: "POST", pattern: "/templates/:templateId/instantiate/preview",
    url: (_a, b) => `/templates/${b.bTemplateId}/instantiate/preview`,
    body: (a) => ({ workspaceId: a.aWorkspaceId }),
  },
];

describe("work family — id-mixing (B's parent row, A's child or body id)", () => {
  let world: TwoWorkspaceWorld;
  let rowsA: FamilyRowsA;
  let rowsB: FamilyRows;

  beforeEach(async () => {
    world = await seedTwoWorkspaces({ lacksCapability: "manage_reports" });
    rowsA = await seedASide(world);
    rowsB = await seedBSide(world, rowsA);
  });

  it.each(MIX_CASES.map((c) => [`[${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "%s — id-mixing refused",
    async (_label, c) => {
      setActingUser(world.b.owner); // a legitimate member of B
      const snap = await snapshotRows(victimQueries(rowsA));
      const payload = c.body?.(rowsA, rowsB);
      const res = await app.inject({
        method: c.method,
        url: c.url(rowsA, rowsB),
        ...(payload !== undefined ? { payload } : {}),
      });
      if (c.body400Allowed) {
        expectRefused400or403or404(res);
      } else {
        expectRefused403or404(res);
      }
      expectNoLeak(res, world.secret, leakIds(rowsA));
      await expectUnchanged(snap);
    },
  );
});

// ─── d. Rights: guest and capability-stripped member are refused with 403 ────

type RightsCase = {
  file: string;
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  pattern: string;
  /** The capability the case's `limited` member must lack. Omitted → plain seed (member-other-than-guest families). */
  cap?: Capability;
  actor: "guest" | "limited";
  url: (r: FamilyRows) => string;
  body?: (r: FamilyRows) => Record<string, unknown>;
};

const RIGHTS_CASES: RightsCase[] = [
  // Project members — write = any member other than a guest. Today's product
  // lets every member who can open a project manage its members (the web
  // settings screen has no capability gate), and the built-in Member role
  // holds `manage_members: false`, so requiring that capability would take
  // the action away from plain members. A "limited" member is therefore not a
  // distinct actor here (it equals a plain member, whose control expects 2xx),
  // and only the guest is refused.
  { file: "projects.route.ts", method: "POST", pattern: "/projects/:projectId/members", cap: "manage_members", actor: "guest",
    url: (r) => `/projects/${r.aProjectId}/members`, body: (r) => ({ userId: r.aMemberUserId, role: "ADMIN" }) },
  { file: "projects.route.ts", method: "PATCH", pattern: "/projects/:projectId/members/:memberId", cap: "manage_members", actor: "guest",
    url: (r) => `/projects/${r.aProjectId}/members/${r.aProjectMemberId}`, body: () => ({ role: "ADMIN" }) },
  { file: "projects.route.ts", method: "DELETE", pattern: "/projects/:projectId/members/:memberId", cap: "manage_members", actor: "guest",
    url: (r) => `/projects/${r.aProjectId}/members/${r.aProjectMemberId}` },
  // Radar — write `manage_routines`.
  { file: "radar.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/radar/toggle", cap: "manage_routines", actor: "guest",
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/toggle`,
    body: (r) => ({ routineId: r.aRoutineId, date: today(), completed: true }) },
  { file: "radar.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/radar/toggle", cap: "manage_routines", actor: "limited",
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/toggle`,
    body: (r) => ({ routineId: r.aRoutineId, date: today(), completed: true }) },
  { file: "radar.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/radar/presets", cap: "manage_routines", actor: "guest",
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets`, body: () => ({ name: "nope", config: {} }) },
  { file: "radar.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/radar/presets", cap: "manage_routines", actor: "limited",
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets`, body: () => ({ name: "nope", config: {} }) },
  { file: "radar.route.ts", method: "PATCH", pattern: "/workspaces/:workspaceId/radar/presets/:presetId", cap: "manage_routines", actor: "guest",
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets/${r.aPresetId}`, body: () => ({ name: "defaced" }) },
  { file: "radar.route.ts", method: "PATCH", pattern: "/workspaces/:workspaceId/radar/presets/:presetId", cap: "manage_routines", actor: "limited",
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets/${r.aPresetId}`, body: () => ({ name: "defaced" }) },
  { file: "radar.route.ts", method: "DELETE", pattern: "/workspaces/:workspaceId/radar/presets/:presetId", cap: "manage_routines", actor: "guest",
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets/${r.aPresetId}` },
  { file: "radar.route.ts", method: "DELETE", pattern: "/workspaces/:workspaceId/radar/presets/:presetId", cap: "manage_routines", actor: "limited",
    url: (r) => `/workspaces/${r.aWorkspaceId}/radar/presets/${r.aPresetId}` },
  // Reports — write `manage_reports`.
  { file: "reports.route.ts", method: "POST", pattern: "/reports/:reportId/snapshots", cap: "manage_reports", actor: "guest",
    url: (r) => `/reports/${r.aReportId}/snapshots` },
  { file: "reports.route.ts", method: "POST", pattern: "/reports/:reportId/snapshots", cap: "manage_reports", actor: "limited",
    url: (r) => `/reports/${r.aReportId}/snapshots` },
  { file: "reports.route.ts", method: "PUT", pattern: "/reports/:reportId/schedule", cap: "manage_reports", actor: "guest",
    url: (r) => `/reports/${r.aReportId}/schedule`, body: () => ({ frequency: "weekly" }) },
  { file: "reports.route.ts", method: "PUT", pattern: "/reports/:reportId/schedule", cap: "manage_reports", actor: "limited",
    url: (r) => `/reports/${r.aReportId}/schedule`, body: () => ({ frequency: "weekly" }) },
  { file: "reports.route.ts", method: "DELETE", pattern: "/reports/:reportId/schedule", cap: "manage_reports", actor: "guest",
    url: (r) => `/reports/${r.aReportId}/schedule` },
  { file: "reports.route.ts", method: "DELETE", pattern: "/reports/:reportId/schedule", cap: "manage_reports", actor: "limited",
    url: (r) => `/reports/${r.aReportId}/schedule` },
  { file: "reports.route.ts", method: "PUT", pattern: "/reports/:reportId/widgets/layout", cap: "manage_reports", actor: "guest",
    url: (r) => `/reports/${r.aReportId}/widgets/layout`,
    body: (r) => ({ items: [{ widgetId: r.aWidgetId, gridX: 0, gridY: 0, gridW: 6, gridH: 4 }] }) },
  { file: "reports.route.ts", method: "PUT", pattern: "/reports/:reportId/widgets/layout", cap: "manage_reports", actor: "limited",
    url: (r) => `/reports/${r.aReportId}/widgets/layout`,
    body: (r) => ({ items: [{ widgetId: r.aWidgetId, gridX: 0, gridY: 0, gridW: 6, gridH: 4 }] }) },
  // Roles — read `view_members`.
  { file: "roles.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/roles", cap: "view_members", actor: "guest",
    url: (r) => `/workspaces/${r.aWorkspaceId}/roles` },
  { file: "roles.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/roles", cap: "view_members", actor: "limited",
    url: (r) => `/workspaces/${r.aWorkspaceId}/roles` },
  { file: "roles.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/roles/:roleId", cap: "view_members", actor: "guest",
    url: (r) => `/workspaces/${r.aWorkspaceId}/roles/${r.aRoleId}` },
  { file: "roles.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/roles/:roleId", cap: "view_members", actor: "limited",
    url: (r) => `/workspaces/${r.aWorkspaceId}/roles/${r.aRoleId}` },
  // Routines — write `manage_routines`.
  { file: "routines.route.ts", method: "PATCH", pattern: "/routines/:routineId/runs/:runId/tasks/:runTaskId", cap: "manage_routines", actor: "guest",
    url: (r) => `/routines/${r.aRoutineId}/runs/${r.aRunId}/tasks/${r.aRunTaskId}`, body: () => ({ completed: true }) },
  { file: "routines.route.ts", method: "PATCH", pattern: "/routines/:routineId/runs/:runId/tasks/:runTaskId", cap: "manage_routines", actor: "limited",
    url: (r) => `/routines/${r.aRoutineId}/runs/${r.aRunId}/tasks/${r.aRunTaskId}`, body: () => ({ completed: true }) },
  { file: "routines.route.ts", method: "DELETE", pattern: "/routines/:routineId/runs/:runId", cap: "manage_routines", actor: "guest",
    url: (r) => `/routines/${r.aRoutineId}/runs/${r.aRunId}` },
  { file: "routines.route.ts", method: "DELETE", pattern: "/routines/:routineId/runs/:runId", cap: "manage_routines", actor: "limited",
    url: (r) => `/routines/${r.aRoutineId}/runs/${r.aRunId}` },
  // Tags — member other than guest (no capability key).
  { file: "tags.route.ts", method: "POST", pattern: "/tasks/:taskId/tags/:tagId", actor: "guest",
    url: (r) => `/tasks/${r.aTaskId}/tags/${r.aTagId}` },
  // Team pins — member other than guest (no capability key).
  { file: "teams.route.ts", method: "POST", pattern: "/teams/:teamId/pins", actor: "guest",
    url: (r) => `/teams/${r.aTeamId}/pins`, body: (r) => ({ taskId: r.aTaskId }) },
];

describe("rights", () => {
  it.each(RIGHTS_CASES.map((c) => [`[${c.file}] ${c.method} ${c.pattern} (${c.actor}${c.cap ? `, lacks ${c.cap}` : ""})`, c] as const))(
    "%s — forbidden",
    async (_label, c) => {
      const world = await seedTwoWorkspaces(c.cap ? { lacksCapability: c.cap } : {});
      const rows = await seedFamilyRows(world);
      setActingUser(c.actor === "guest" ? world.a.guest : world.a.limited);
      const payload = c.body?.(rows);
      const res = await app.inject({
        method: c.method,
        url: c.url(rows),
        ...(payload !== undefined ? { payload } : {}),
      });
      expectForbidden(res);
    },
  );
});

// ─── c. Controls: the seed and request shapes are valid; the family keeps ────
// ───    working for A's owner and A's plain member. ──────────────────────────

describe("work family — controls (owner and plain member keep access)", () => {
  let world: TwoWorkspaceWorld;
  let rows: FamilyRows;

  beforeEach(async () => {
    world = await seedTwoWorkspaces({ lacksCapability: "manage_reports" });
    rows = await seedFamilyRows(world);
  });

  // Contract §2a (owner decision 2026-12-11): managing a project's members
  // needs a workspace OWNER/ADMIN, the manage_members capability, or the
  // caller's own OWNER/ADMIN role on that project. The member control below
  // therefore runs as a.member holding the project ADMIN role.
  const promoteMemberOnProject = () =>
    prisma.projectMember.update({ where: { id: rows.aProjectMemberId }, data: { role: "ADMIN" } });

  it("[projects.route.ts] POST /projects/:projectId/members — owner + project admin keep access", async () => {
    await promoteMemberOnProject();
    await runControls("add project member", world, async (actor) => {
      // Each actor adds a different A workspace member who is not on the
      // project yet (the owner adds the guest, the member adds the limited
      // member) — the same request shape, no (project, user) duplicate.
      const target = actor.id === world.a.owner.id ? world.a.guest.id : world.a.limited.id;
      return app.inject({
        method: "POST",
        url: `/projects/${rows.aProjectId}/members`,
        payload: { userId: target, role: "MEMBER" },
      });
    });
  });

  it("[projects.route.ts] PATCH /projects/:projectId/members/:memberId — owner + project admin keep access", async () => {
    await promoteMemberOnProject();
    await runControls("update project member role", world, async () =>
      app.inject({
        method: "PATCH",
        url: `/projects/${rows.aProjectId}/members/${rows.aProjectMemberId}`,
        payload: { role: "ADMIN" },
      }),
    );
  });

  it("[projects.route.ts] a plain member with the project MEMBER role cannot add, change or remove project members", async () => {
    // a.member is on the project as MEMBER (the seed) and holds the built-in
    // Member workspace role: no manage_members, not a project owner/admin.
    setActingUser(world.a.member);
    const before = await prisma.projectMember.findMany({
      where: { projectId: rows.aProjectId },
      orderBy: { id: "asc" },
    });

    const add = await app.inject({
      method: "POST",
      url: `/projects/${rows.aProjectId}/members`,
      payload: { userId: world.a.limited.id, role: "MEMBER" },
    });
    expectForbidden(add);

    const selfPromote = await app.inject({
      method: "PATCH",
      url: `/projects/${rows.aProjectId}/members/${rows.aProjectMemberId}`,
      payload: { role: "OWNER" },
    });
    expectForbidden(selfPromote);

    const remove = await app.inject({
      method: "DELETE",
      url: `/projects/${rows.aProjectId}/members/${rows.aProjectMemberId}`,
    });
    expectForbidden(remove);

    const after = await prisma.projectMember.findMany({
      where: { projectId: rows.aProjectId },
      orderBy: { id: "asc" },
    });
    expect(after).toEqual(before);
  });

  it("[projects.route.ts] a plain member who is not on the project cannot add themselves", async () => {
    setActingUser(world.a.limited);
    const res = await app.inject({
      method: "POST",
      url: `/projects/${rows.aProjectId}/members`,
      payload: { userId: world.a.limited.id, role: "OWNER" },
    });
    expectForbidden(res);
    expect(
      await prisma.projectMember.count({ where: { projectId: rows.aProjectId, userId: world.a.limited.id } }),
    ).toBe(0);
  });

  it("[projects.route.ts] DELETE /projects/:projectId/members/:memberId — owner + project admin keep access", async () => {
    await promoteMemberOnProject();
    // DELETE is destructive: each fire removes a membership row created just
    // for it, so the second fire still meets an existing row.
    await runControls("remove project member", world, async () => {
      const pm = await prisma.projectMember.create({
        data: { projectId: rows.aProjectId, userId: rows.aGuestId, role: "MEMBER" },
      });
      return app.inject({ method: "DELETE", url: `/projects/${rows.aProjectId}/members/${pm.id}` });
    });
  });

  it("[radar.route.ts] GET /workspaces/:workspaceId/radar — owner+member keep access", async () => {
    const { owner } = await runControls("read radar", world, () =>
      app.inject({ method: "GET", url: `/workspaces/${rows.aWorkspaceId}/radar` }),
    );
    expect(owner.body).toContain(rows.aRoutineId);
  });

  it("[radar.route.ts] POST /workspaces/:workspaceId/radar/toggle — owner+member keep access", async () => {
    await runControls("toggle radar day", world, () =>
      app.inject({
        method: "POST",
        url: `/workspaces/${rows.aWorkspaceId}/radar/toggle`,
        payload: { routineId: rows.aRoutineId, date: today(), completed: true },
      }),
    );
  });

  it("[radar.route.ts] GET /workspaces/:workspaceId/radar/presets — owner+member keep access", async () => {
    const { owner } = await runControls("list radar presets", world, () =>
      app.inject({ method: "GET", url: `/workspaces/${rows.aWorkspaceId}/radar/presets` }),
    );
    expect(owner.body).toContain(rows.aPresetId);
  });

  it("[radar.route.ts] POST /workspaces/:workspaceId/radar/presets — owner+member keep access", async () => {
    await runControls("create radar preset", world, async (actor) =>
      app.inject({
        method: "POST",
        url: `/workspaces/${rows.aWorkspaceId}/radar/presets`,
        payload: { name: `ctl-${actor.id}-${sfx()}`, config: {} }, // unique per actor — no conflict
      }),
    );
  });

  it("[radar.route.ts] PATCH /workspaces/:workspaceId/radar/presets/:presetId — owner+member keep access", async () => {
    await runControls("update radar preset", world, () =>
      app.inject({
        method: "PATCH",
        url: `/workspaces/${rows.aWorkspaceId}/radar/presets/${rows.aPresetId}`,
        payload: { name: `ctl-preset-${sfx()}` },
      }),
    );
  });

  it("[radar.route.ts] DELETE /workspaces/:workspaceId/radar/presets/:presetId — owner+member keep access", async () => {
    await runControls("delete radar preset", world, async () => {
      const preset = await prisma.radarFilterPreset.create({
        data: {
          workspaceId: rows.aWorkspaceId,
          name: `ctl-${sfx()}`,
          config: await json({}),
          createdById: world.a.owner.id,
        },
      });
      return app.inject({ method: "DELETE", url: `/workspaces/${rows.aWorkspaceId}/radar/presets/${preset.id}` });
    });
  });

  it("[reports.route.ts] GET /workspaces/:workspaceId/report-templates — owner+member keep access", async () => {
    const { owner } = await runControls("list report templates", world, () =>
      app.inject({ method: "GET", url: `/workspaces/${rows.aWorkspaceId}/report-templates` }),
    );
    expect(owner.body).toContain(rows.aReportTemplateId);
  });

  it("[reports.route.ts] GET /reports/:reportId/snapshots — owner+member keep access", async () => {
    const { owner } = await runControls("list report snapshots", world, () =>
      app.inject({ method: "GET", url: `/reports/${rows.aReportId}/snapshots` }),
    );
    expect(owner.body).toContain(rows.aWidgetId);
  });

  it("[reports.route.ts] POST /reports/:reportId/snapshots — owner+member keep access", async () => {
    await runControls("create report snapshot", world, () =>
      app.inject({ method: "POST", url: `/reports/${rows.aReportId}/snapshots` }),
    );
  });

  it("[reports.route.ts] GET /reports/:reportId/snapshots/:widgetId/trend — owner+member keep access", async () => {
    const { owner } = await runControls("widget trend", world, () =>
      app.inject({ method: "GET", url: `/reports/${rows.aReportId}/snapshots/${rows.aWidgetId}/trend` }),
    );
    expect(owner.body).toContain("Historical");
  });

  // R23 (spec 078 T112): the schedule routes answer 410 NOT_AVAILABLE until
  // their worker is real, so "keep access" for entitled members is now the
  // Gone answer rather than a 2xx (the guard still refuses outsiders 404 and
  // capability-stripped members 403 — covered by the attack/rights cases).
  it("[reports.route.ts] PUT /reports/:reportId/schedule — owner+member get 410 NOT_AVAILABLE", async () => {
    for (const actor of [world.a.owner, world.a.member]) {
      setActingUser(actor);
      const res = await app.inject({
        method: "PUT",
        url: `/reports/${rows.aReportId}/schedule`,
        payload: { frequency: "weekly", enabled: true },
      });
      expect(res.statusCode).toBe(410);
      expect(res.json().error.code).toBe("NOT_AVAILABLE");
    }
  });

  it("[reports.route.ts] GET /reports/:reportId/schedule — owner+member get 410 NOT_AVAILABLE", async () => {
    for (const actor of [world.a.owner, world.a.member]) {
      setActingUser(actor);
      const res = await app.inject({ method: "GET", url: `/reports/${rows.aReportId}/schedule` });
      expect(res.statusCode).toBe(410);
      expect(res.json().error.code).toBe("NOT_AVAILABLE");
    }
  });

  it("[reports.route.ts] DELETE /reports/:reportId/schedule — owner+member get 410 NOT_AVAILABLE", async () => {
    for (const actor of [world.a.owner, world.a.member]) {
      setActingUser(actor);
      const res = await app.inject({ method: "DELETE", url: `/reports/${rows.aReportId}/schedule` });
      expect(res.statusCode).toBe(410);
      expect(res.json().error.code).toBe("NOT_AVAILABLE");
    }
  });

  it("[reports.route.ts] PUT /reports/:reportId/widgets/layout — owner+member keep access", async () => {
    // The report is created BY a.member, so the plain member passes today's
    // creator-or-admin canEdit gate; the owner passes via the OWNER role.
    await runControls("batch widget layout", world, () =>
      app.inject({
        method: "PUT",
        url: `/reports/${rows.aReportId}/widgets/layout`,
        payload: { items: [{ widgetId: rows.aWidgetId, gridX: 0, gridY: 0, gridW: 6, gridH: 4 }] },
      }),
    );
  });

  it("[roles.route.ts] GET /workspaces/:workspaceId/roles — owner+member keep access", async () => {
    const { owner } = await runControls("list roles", world, () =>
      app.inject({ method: "GET", url: `/workspaces/${rows.aWorkspaceId}/roles` }),
    );
    expect(owner.body).toContain(rows.aRoleId);
  });

  it("[roles.route.ts] GET /workspaces/:workspaceId/roles/:roleId — owner+member keep access", async () => {
    const { owner } = await runControls("get role", world, () =>
      app.inject({ method: "GET", url: `/workspaces/${rows.aWorkspaceId}/roles/${rows.aRoleId}` }),
    );
    expect(owner.body).toContain(world.secret);
  });

  it("[routines.route.ts] PATCH /routines/:routineId/runs/:runId/tasks/:runTaskId — owner+member keep access", async () => {
    await runControls("complete run task", world, () =>
      app.inject({
        method: "PATCH",
        url: `/routines/${rows.aRoutineId}/runs/${rows.aRunId}/tasks/${rows.aRunTaskId}`,
        payload: { completed: true },
      }),
    );
  });

  it("[routines.route.ts] DELETE /routines/:routineId/runs/:runId — owner keeps access (member holds no ROUTINE DELETE)", async () => {
    // The built-in Member role resolves ROUTINE:EDIT, which is below the
    // DELETE level the route's requirePermission demands — the plain-member
    // half of runControls would be void by design (same situation as
    // create_forms in forms.authz.route.test.ts). Owner-only control.
    // DELETE is destructive: each fire removes a run created just for it.
    await setActingUser(world.a.owner);
    const run = await prisma.routineRun.create({
      data: { routineId: rows.aRoutineId, scheduledAt: new Date(), status: "PENDING" },
    });
    const res = await app.inject({ method: "DELETE", url: `/routines/${rows.aRoutineId}/runs/${run.id}` });
    expect(
      res.statusCode,
      `CONTROL FAILED — "delete routine run": A's OWNER must keep access, got ${res.statusCode} ${res.body.slice(0, 200)}`,
    ).toBe(200);
  });

  it("[tags.route.ts] POST /tasks/:taskId/tags/:tagId — owner+member keep access", async () => {
    const { owner, member } = await runControls("attach tag", world, () =>
      app.inject({ method: "POST", url: `/tasks/${rows.aTaskId}/tags/${rows.aTagId}` }),
    );
    expect(owner.statusCode).toBe(201); // the tag really landed for the owner
    expect(member.statusCode).toBe(201); // the route answers 201 on the idempotent re-attach too
  });

  it("[teams.route.ts] POST /teams/:teamId/pins — owner+member keep access", async () => {
    // Pinning is unique per (team, task): each fire pins a task created just
    // for it. a.member is the team LEAD, a.owner the workspace OWNER — today's
    // lead/admin gate lets both through.
    await runControls("pin task", world, async () => {
      const task = await prisma.task.create({
        data: {
          projectId: rows.aProjectId,
          workspaceId: rows.aWorkspaceId,
          title: `ctl-pin-${sfx()}`,
          status: "todo",
          creatorId: world.a.owner.id,
        },
      });
      return app.inject({ method: "POST", url: `/teams/${rows.aTeamId}/pins`, payload: { taskId: task.id } });
    });
  });

  it("[templates.route.ts] POST /templates/:templateId/instantiate — owner+member keep access", async () => {
    const { owner } = await runControls("instantiate template", world, () =>
      app.inject({
        method: "POST",
        url: `/templates/${rows.aTemplateId}/instantiate`,
        payload: { workspaceId: rows.aWorkspaceId },
      }),
    );
    expect(owner.statusCode).toBe(201);
  });

  it("[templates.route.ts] POST /templates/:templateId/instantiate/preview — owner+member keep access", async () => {
    const { owner } = await runControls("preview template instantiation", world, () =>
      app.inject({
        method: "POST",
        url: `/templates/${rows.aTemplateId}/instantiate/preview`,
        payload: { workspaceId: rows.aWorkspaceId },
      }),
    );
    expect(owner.statusCode).toBe(200);
  });
});
