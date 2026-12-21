/**
 * Review round R1 (spec 078 T076) — body/query-id and membership-state findings.
 *
 * Unlike the family suites (which attack as an OUTSIDER and are closed by the
 * workspaceGuard), every case here pairs the caller's OWN workspace row in the
 * URL with a victim id in the BODY (or exploits a membership state the guard
 * never sees). The guard only reads URL params, so these must be caught in the
 * service layer:
 *
 *   F1 reports  — a widget drillDown { field: "projectId" | "routineId" } was
 *                 spread AFTER the workspace-scoped `in` filter, overwriting it.
 *   F2 templates— reorderComponents updated by component id alone.
 *   F3 routines — removeDependency deleted by (taskId, dependsOnId) without
 *                 checking either task belongs to the URL routine.
 *   F4 user ids — routine-task assigneeId, team leadId and space-role subjectId
 *                 stored any user id and returned that user's name/email.
 *   F5 checklist— checklist assigneeId accepted a non-member.
 *   F6 spaces   — a member (or external role holder) of a SOFT-DELETED
 *                 workspace kept full space access; the creator shortcut and
 *                 role-holder paths in checkSpaceAccess ignored the workspace's
 *                 deletedAt.
 *
 * Each attack is paired with a control: the SAME request carrying an id from
 * the caller's own workspace must still succeed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import reportsRoute from "../reports.route.js";
import routinesRoute from "../routines.route.js";
import templatesRoute from "../templates.route.js";
import teamsRoute from "../teams.route.js";
import tasksRoute from "../tasks.route.js";
import spacesRoute from "../spaces.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([
    permissionPlugin,
    reportsRoute,
    routinesRoute,
    templatesRoute,
    teamsRoute,
    tasksRoute,
    spacesRoute,
  ]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

// ─── Seeding ─────────────────────────────────────────────────────────────────

const sfx = (): string => Math.random().toString(36).slice(2, 9);

async function json(v: unknown): Promise<Prisma.InputJsonValue> {
  return JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
}

type SeededRows = {
  a: {
    projectId: string;
    taskId: string;
    routineId: string;
    routineTask1Id: string;
    routineTask2Id: string;
    dependencyId: string;
    runId: string;
    templateId: string;
    childTemplateId: string;
    componentId: string;
    teamId: string;
    spaceId: string;
  };
  b: {
    projectId: string;
    taskId: string;
    reportId: string;
    routineId: string;
    routineTask1Id: string;
    routineTask2Id: string;
    routineTask3Id: string;
    dependencyId: string;
    templateId: string;
    childTemplateId: string;
    componentId: string;
    teamId: string;
    spaceId: string;
  };
};

/**
 * One world per test (the suite truncates the DB before every test). A's rows
 * carry the secret / victim users so any leak is detectable; B's rows are the
 * attacker's own.
 */
async function seedWorld(): Promise<{ world: TwoWorkspaceWorld; rows: SeededRows }> {
  const world = await seedTwoWorkspaces();
  const a = world.a;
  const b = world.b;
  const secret = world.secret;

  // ── A (victim) ──
  const aProject = await prisma.project.create({
    data: { workspaceId: a.workspace.id, name: `${secret}-PROJECT`, slug: `pr-a-${sfx()}` },
  });
  const aTask = await prisma.task.create({
    data: {
      projectId: aProject.id,
      workspaceId: a.workspace.id,
      title: `${secret}-TASK`,
      status: "done",
      creatorId: a.owner.id,
      assigneeId: a.member.id, // A's member name/email are the leak targets
    },
  });
  const aRoutine = await prisma.routine.create({
    data: {
      workspaceId: a.workspace.id,
      creatorId: a.owner.id,
      name: `${secret}-ROUTINE`,
      frequency: "WEEKLY",
      startDate: new Date(),
    },
  });
  const aRoutineTask1 = await prisma.routineTask.create({
    data: { routineId: aRoutine.id, title: `${secret}-RTASK-1` },
  });
  const aRoutineTask2 = await prisma.routineTask.create({
    data: { routineId: aRoutine.id, title: `${secret}-RTASK-2` },
  });
  const aDependency = await prisma.routineTaskDependency.create({
    data: { taskId: aRoutineTask1.id, dependsOnId: aRoutineTask2.id },
  });
  const aRun = await prisma.routineRun.create({
    data: {
      routineId: aRoutine.id,
      scheduledAt: new Date(),
      status: "COMPLETED",
      completedAt: new Date(),
    },
  });
  const aTemplate = await prisma.template.create({
    data: { workspaceId: a.workspace.id, name: `${secret}-TEMPLATE`, structure: await json({ sections: [] }) },
  });
  const aChildTemplate = await prisma.template.create({
    data: { workspaceId: a.workspace.id, name: `${secret}-CHILD`, structure: await json({ sections: [] }) },
  });
  const aComponent = await prisma.templateComponent.create({
    data: {
      parentTemplateId: aTemplate.id,
      childTemplateId: aChildTemplate.id,
      key: `comp-${sfx()}`,
      label: `${secret}-COMPONENT`,
      variableBindings: [],
    },
  });
  const aTeam = await prisma.team.create({
    data: { workspaceId: a.workspace.id, name: `${secret}-TEAM` },
  });
  const aTable = await prisma.baseTable.create({
    data: { workspaceId: a.workspace.id, name: `${secret}-TABLE`, createdById: a.owner.id },
  });
  const aSpace = await prisma.space.create({
    data: {
      workspaceId: a.workspace.id,
      tableId: aTable.id,
      name: `${secret}-SPACE`,
      slug: `sp-a-${sfx()}`,
      createdById: a.owner.id,
    },
  });

  // ── B (attacker's own) ──
  const bProject = await prisma.project.create({
    data: { workspaceId: b.workspace.id, name: `B project ${sfx()}`, slug: `pr-b-${sfx()}` },
  });
  const bTask = await prisma.task.create({
    data: {
      projectId: bProject.id,
      workspaceId: b.workspace.id,
      title: `B task ${sfx()}`,
      status: "todo",
      creatorId: b.owner.id,
      assigneeId: b.owner.id, // B's own member — the control's legit assignee
    },
  });
  const bReport = await prisma.report.create({
    data: { workspaceId: b.workspace.id, name: `B report ${sfx()}`, createdById: b.owner.id },
  });
  const bRoutine = await prisma.routine.create({
    data: {
      workspaceId: b.workspace.id,
      creatorId: b.owner.id,
      name: `B routine ${sfx()}`,
      frequency: "WEEKLY",
      startDate: new Date(),
    },
  });
  const bRoutineTask1 = await prisma.routineTask.create({
    data: { routineId: bRoutine.id, title: `B rtask 1` },
  });
  const bRoutineTask2 = await prisma.routineTask.create({
    data: { routineId: bRoutine.id, title: `B rtask 2` },
  });
  const bRoutineTask3 = await prisma.routineTask.create({
    data: { routineId: bRoutine.id, title: `B rtask 3` },
  });
  const bDependency = await prisma.routineTaskDependency.create({
    data: { taskId: bRoutineTask1.id, dependsOnId: bRoutineTask2.id },
  });
  const bTemplate = await prisma.template.create({
    data: { workspaceId: b.workspace.id, name: `B template ${sfx()}`, structure: await json({ sections: [] }) },
  });
  const bChildTemplate = await prisma.template.create({
    data: { workspaceId: b.workspace.id, name: `B child ${sfx()}`, structure: await json({ sections: [] }) },
  });
  const bComponent = await prisma.templateComponent.create({
    data: {
      parentTemplateId: bTemplate.id,
      childTemplateId: bChildTemplate.id,
      key: `comp-${sfx()}`,
      label: `B component`,
      variableBindings: [],
    },
  });
  const bTeam = await prisma.team.create({
    data: { workspaceId: b.workspace.id, name: `B team ${sfx()}` },
  });
  const bTable = await prisma.baseTable.create({
    data: { workspaceId: b.workspace.id, name: `B table ${sfx()}`, createdById: b.owner.id },
  });
  const bSpace = await prisma.space.create({
    data: {
      workspaceId: b.workspace.id,
      tableId: bTable.id,
      name: `B space ${sfx()}`,
      slug: `sp-b-${sfx()}`,
      createdById: b.owner.id,
    },
  });

  return {
    world,
    rows: {
      a: {
        projectId: aProject.id,
        taskId: aTask.id,
        routineId: aRoutine.id,
        routineTask1Id: aRoutineTask1.id,
        routineTask2Id: aRoutineTask2.id,
        dependencyId: aDependency.id,
        runId: aRun.id,
        templateId: aTemplate.id,
        childTemplateId: aChildTemplate.id,
        componentId: aComponent.id,
        teamId: aTeam.id,
        spaceId: aSpace.id,
      },
      b: {
        projectId: bProject.id,
        taskId: bTask.id,
        reportId: bReport.id,
        routineId: bRoutine.id,
        routineTask1Id: bRoutineTask1.id,
        routineTask2Id: bRoutineTask2.id,
        routineTask3Id: bRoutineTask3.id,
        dependencyId: bDependency.id,
        templateId: bTemplate.id,
        childTemplateId: bChildTemplate.id,
        componentId: bComponent.id,
        teamId: bTeam.id,
        spaceId: bSpace.id,
      },
    },
  };
}

/** Victim-side identity markers: the secret plus every A person/id a leak could carry. */
function victimMarkers(world: TwoWorkspaceWorld, rows: SeededRows): string[] {
  return [
    world.secret,
    rows.a.projectId,
    rows.a.routineId,
    rows.a.componentId,
    world.a.owner.id,
    world.a.owner.email,
    world.a.member.id,
    world.a.member.email,
  ];
}

/** Loose shape of the POST /reports/:reportId/data success body. */
type SeriesResponse = {
  data: {
    widgets: Array<{
      widgetId: string;
      data: { series?: Array<{ label: string; value: number }>; value?: number };
    }>;
  };
};

// ─── F1: report widget drillDown overwrites the workspace filter ─────────────

const F1_PROJECT_CONFIG = (aProjectId: string) => ({
  sourceKind: "projects" as const,
  metric: "tasks_by_assignee",
  timeRange: { preset: "365d" },
  drillDown: { field: "projectId", value: aProjectId },
});

describe("F1 — report drillDown must narrow, not overwrite, the workspace filter", () => {
  it("attack: POST /reports/:bReportId/data with a foreign projectId drillDown leaks A's assignees", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "POST",
      url: `/reports/${rows.b.reportId}/data`,
      payload: { widgetConfigs: [{ widgetId: "w1", config: F1_PROJECT_CONFIG(rows.a.projectId) }] },
    });

    expect(res.statusCode).toBe(200);
    // The series must be empty (value outside the allowed set → empty result),
    // and nothing of A's may appear.
    expectNoLeak(res, world.secret, victimMarkers(world, rows));
    const body = res.json() as { data: { widgets: Array<{ widgetId: string; data: { series: unknown[] } }> } };
    const w1 = body.data.widgets.find((w) => w.widgetId === "w1");
    expect(w1?.data.series ?? []).toEqual([]);
  });

  it("attack: the same foreign drillDown saved on B's widget leaks through the CSV export", async () => {
    const { world, rows } = await seedWorld();
    await prisma.reportWidget.create({
      data: {
        reportId: rows.b.reportId,
        title: `B widget ${sfx()}`,
        widgetType: "BAR_CHART",
        config: await json(F1_PROJECT_CONFIG(rows.a.projectId)),
      },
    });
    setActingUser(world.b.owner);

    const res = await app.inject({ method: "POST", url: `/reports/${rows.b.reportId}/export/csv` });

    expect(res.statusCode).toBe(200);
    expectNoLeak(res, world.secret, victimMarkers(world, rows));
    // No data row beyond the header survived the narrowing.
    const files = (res.json() as { data: { files: Array<{ content: string }> } }).data.files;
    for (const f of files) {
      expect(f.content.split("\n").filter((l) => l.trim() !== "").length).toBeLessThanOrEqual(1);
    }
  });

  it("attack (routines source): a foreign routineId drillDown counts A's runs", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "POST",
      url: `/reports/${rows.b.reportId}/data`,
      payload: {
        widgetConfigs: [{
          widgetId: "w1",
          config: {
            sourceKind: "routines" as const,
            metric: "runs_completed",
            timeRange: { preset: "365d" },
            drillDown: { field: "routineId", value: rows.a.routineId },
          },
        }],
      },
    });

    expect(res.statusCode).toBe(200);
    expectNoLeak(res, world.secret, victimMarkers(world, rows));
    // An empty result, not an error — the scalar shape carries value 0, the
    // early-exit shape carries an empty series.
    const body = res.json() as SeriesResponse;
    const w1 = body.data.widgets.find((w) => w.widgetId === "w1");
    if (w1?.data.value !== undefined) {
      expect(w1.data.value).toBe(0);
    } else {
      expect(w1?.data.series ?? []).toEqual([]);
    }
  });

  it("control: the same requests with B's OWN project/routine still return B's data", async () => {
    const { world, rows } = await seedWorld();
    await prisma.routineRun.create({
      data: {
        routineId: rows.b.routineId,
        scheduledAt: new Date(),
        status: "COMPLETED",
        completedAt: new Date(),
      },
    });
    setActingUser(world.b.owner);

    const projects = await app.inject({
      method: "POST",
      url: `/reports/${rows.b.reportId}/data`,
      payload: { widgetConfigs: [{ widgetId: "w1", config: F1_PROJECT_CONFIG(rows.b.projectId) }] },
    });
    expect(projects.statusCode).toBe(200);
    // B's own assignee still shows (series label is the assignee's name ?? email).
    const projectsBody = projects.json() as SeriesResponse;
    const series = projectsBody.data.widgets.find((w) => w.widgetId === "w1")?.data.series ?? [];
    expect(series).toHaveLength(1);
    expect(series[0]?.value).toBe(1);
    expect(series[0]?.label).toBe(world.b.owner.name);

    const routines = await app.inject({
      method: "POST",
      url: `/reports/${rows.b.reportId}/data`,
      payload: {
        widgetConfigs: [{
          widgetId: "w1",
          config: {
            sourceKind: "routines" as const,
            metric: "runs_completed",
            timeRange: { preset: "365d" },
            drillDown: { field: "routineId", value: rows.b.routineId },
          },
        }],
      },
    });
    expect(routines.statusCode).toBe(200);
    const body = routines.json() as { data: { widgets: Array<{ widgetId: string; data: { value: number } }> } };
    expect(body.data.widgets.find((w) => w.widgetId === "w1")?.data.value).toBe(1);
  });
});

// ─── F2: reorderComponents updates by component id alone ─────────────────────

describe("F2 — template component reorder must stay inside the URL template", () => {
  it("attack: reorder B's template with A's component id updates A's row", async () => {
    const { world, rows } = await seedWorld();
    const snap = await snapshotRows({
      component: () => prisma.templateComponent.findUniqueOrThrow({ where: { id: rows.a.componentId } }),
    });
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "POST",
      url: `/templates/${rows.b.templateId}/components/reorder`,
      payload: { components: [{ id: rows.a.componentId, sortOrder: 4242 }] },
    });

    expectRefused(res);
    expectNoLeak(res, world.secret, [rows.a.componentId, rows.a.templateId]);
    await expectUnchanged(snap);
  });

  it("control: reordering B's own component still succeeds", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "POST",
      url: `/templates/${rows.b.templateId}/components/reorder`,
      payload: { components: [{ id: rows.b.componentId, sortOrder: 7 }] },
    });

    expect(res.statusCode).toBe(200);
    expect(
      (await prisma.templateComponent.findUniqueOrThrow({ where: { id: rows.b.componentId } })).sortOrder,
    ).toBe(7);
  });
});

// ─── F3: routine dependency remove ignores the routine ───────────────────────

describe("F3 — routine task dependencies must belong to the URL routine", () => {
  it("attack: DELETE via B's routine removes A's dependency edge", async () => {
    const { world, rows } = await seedWorld();
    const snap = await snapshotRows({
      dependency: () => prisma.routineTaskDependency.findUniqueOrThrow({ where: { id: rows.a.dependencyId } }),
    });
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "DELETE",
      url: `/routines/${rows.b.routineId}/tasks/${rows.a.routineTask1Id}/dependencies/${rows.a.routineTask2Id}`,
    });

    expectRefused(res);
    await expectUnchanged(snap);
  });

  it("attack: POST via B's routine must not add a dependency on A's task", async () => {
    const { world, rows } = await seedWorld();
    const snap = await snapshotRows({
      count: () => prisma.routineTaskDependency.count({ where: { task: { routineId: rows.a.routineId } } }),
    });
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "POST",
      url: `/routines/${rows.b.routineId}/tasks/${rows.b.routineTask1Id}/dependencies`,
      payload: { dependsOnId: rows.a.routineTask1Id },
    });

    expectRefused(res);
    await expectUnchanged(snap);
  });

  it("control: removing and adding B's own dependency still works", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    // Add an acyclic pair that is not already seeded (the seeded b1→b2 edge
    // exists, so adding b3→b1 is the clean control).
    const add = await app.inject({
      method: "POST",
      url: `/routines/${rows.b.routineId}/tasks/${rows.b.routineTask3Id}/dependencies`,
      payload: { dependsOnId: rows.b.routineTask1Id },
    });
    expect(add.statusCode).toBe(201);

    // Remove the SEEDED b1→b2 edge and the freshly added b3→b1 edge.
    const del1 = await app.inject({
      method: "DELETE",
      url: `/routines/${rows.b.routineId}/tasks/${rows.b.routineTask1Id}/dependencies/${rows.b.routineTask2Id}`,
    });
    expect(del1.statusCode).toBe(200);
    expect(await prisma.routineTaskDependency.count({ where: { id: rows.b.dependencyId } })).toBe(0);

    const del2 = await app.inject({
      method: "DELETE",
      url: `/routines/${rows.b.routineId}/tasks/${rows.b.routineTask3Id}/dependencies/${rows.b.routineTask1Id}`,
    });
    expect(del2.statusCode).toBe(200);
    expect(
      await prisma.routineTaskDependency.count({ where: { task: { routineId: rows.b.routineId } } }),
    ).toBe(0);
  });
});

// ─── F4: a user id from the body must be an active member of that workspace ──

describe("F4 — body user ids must be active members of the owning workspace", () => {
  it("attack: routine task assigneeId of a non-member stores and returns A's owner", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "POST",
      url: `/routines/${rows.b.routineId}/tasks`,
      payload: { title: "B step", assigneeId: world.a.owner.id },
    });

    expectRefused(res);
    expectNoLeak(res, world.secret, [world.a.owner.id, world.a.owner.email]);
    expect(
      await prisma.routineTask.count({ where: { routineId: rows.b.routineId, assigneeId: world.a.owner.id } }),
    ).toBe(0);
  });

  it("control: routine task assigneeId of B's own member still succeeds", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "POST",
      url: `/routines/${rows.b.routineId}/tasks`,
      payload: { title: "B step", assigneeId: world.b.owner.id },
    });

    expect(res.statusCode).toBe(201);
    expect((res.json() as { data: { assignee: { email: string } } }).data.assignee.email).toBe(
      world.b.owner.email,
    );
  });

  it("attack: PATCH /teams/:teamId with a foreign leadId returns A's owner name/email", async () => {
    const { world, rows } = await seedWorld();
    const snap = await snapshotRows({
      team: () => prisma.team.findUniqueOrThrow({ where: { id: rows.b.teamId } }),
    });
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "PATCH",
      url: `/teams/${rows.b.teamId}`,
      payload: { leadId: world.a.owner.id },
    });

    expectRefused(res);
    expectNoLeak(res, world.secret, [world.a.owner.id, world.a.owner.email]);
    await expectUnchanged(snap);
  });

  it("control: PATCH /teams/:teamId with B's own member as lead still succeeds", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "PATCH",
      url: `/teams/${rows.b.teamId}`,
      payload: { leadId: world.b.owner.id },
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { lead: { email: string } } }).data.lead.email).toBe(world.b.owner.email);
  });

  it("attack: PUT stores the foreign subject and GET /members then leaks A's owner", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const put = await app.inject({
      method: "PUT",
      url: `/spaces/${rows.b.spaceId}/roles`,
      payload: { subjectType: "user", subjectId: world.a.owner.id, role: "viewer" },
    });
    expectRefused(put);
    expectNoLeak(put, world.secret, [world.a.owner.id, world.a.owner.email]);

    // The second half of the chain: with the PUT refused, nothing was stored,
    // so the members endpoint cannot disclose A's owner either.
    const members = await app.inject({ method: "GET", url: `/spaces/${rows.b.spaceId}/members` });
    expect(members.statusCode).toBe(200);
    expectNoLeak(members, world.secret, [world.a.owner.id, world.a.owner.email]);
    expect(
      await prisma.spaceRole.count({ where: { spaceId: rows.b.spaceId, subjectId: world.a.owner.id } }),
    ).toBe(0);
  });

  it("control: PUT /spaces/:spaceId/roles with B's own member still succeeds", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "PUT",
      url: `/spaces/${rows.b.spaceId}/roles`,
      payload: { subjectType: "user", subjectId: world.b.owner.id, role: "viewer" },
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { subjectId: string } }).data.subjectId).toBe(world.b.owner.id);
  });
});

// ─── F5: checklist assigneeId must be an active member ───────────────────────

describe("F5 — checklist assigneeId must be an active member of the task's workspace", () => {
  it("attack: POST checklist with a foreign assigneeId stores A's owner", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "POST",
      url: `/tasks/${rows.b.taskId}/checklist`,
      payload: { title: "B item", assigneeId: world.a.owner.id },
    });

    // The service answers NOT_FOUND "User not found"; the POST checklist route
    // maps every service error to 403 (its only pre-existing refusal shape —
    // even a missing task is a 403 there), so accept 403 with the NOT_FOUND
    // envelope here instead of the strict 404.
    expect(res.statusCode === 403 || res.statusCode === 404).toBe(true);
    const env = res.json() as { success: boolean; error?: { code: string; message: string } };
    expect(env.success).toBe(false);
    expect(env.error?.code).toBe("NOT_FOUND");
    expect(env.error?.message).toBe("User not found");
    expectNoLeak(res, world.secret, [world.a.owner.id, world.a.owner.email]);
    expect(
      await prisma.checklistItem.count({ where: { taskId: rows.b.taskId, assigneeId: world.a.owner.id } }),
    ).toBe(0);
  });

  it("attack: PATCH checklist with a foreign assigneeId reassigns the item to A's owner", async () => {
    const { world, rows } = await seedWorld();
    const item = await prisma.checklistItem.create({
      data: { taskId: rows.b.taskId, title: "B item", sortOrder: 0 },
    });
    const snap = await snapshotRows({
      item: () => prisma.checklistItem.findUniqueOrThrow({ where: { id: item.id } }),
    });
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "PATCH",
      url: `/tasks/${rows.b.taskId}/checklist/${item.id}`,
      payload: { assigneeId: world.a.owner.id },
    });

    expectRefused(res);
    expectNoLeak(res, world.secret, [world.a.owner.id, world.a.owner.email]);
    await expectUnchanged(snap);
  });

  it("control: checklist assigneeId of B's own member still succeeds", async () => {
    const { world, rows } = await seedWorld();
    setActingUser(world.b.owner);

    const res = await app.inject({
      method: "POST",
      url: `/tasks/${rows.b.taskId}/checklist`,
      payload: { title: "B item", assigneeId: world.b.owner.id },
    });

    expect(res.statusCode).toBe(201);
    expect((res.json() as { data: { assigneeId: string } }).data.assigneeId).toBe(world.b.owner.id);
  });
});

// ─── F6: a soft-deleted workspace must leave nobody with space access ────────

describe("F6 — spaces in a soft-deleted workspace", () => {
  it("attack: A's active member keeps listing/creating/editing/deleting spaces after the workspace is soft-deleted", async () => {
    const { world, rows } = await seedWorld();
    await prisma.workspace.update({ where: { id: world.a.workspace.id }, data: { deletedAt: new Date() } });
    setActingUser(world.a.member);

    const list = await app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/spaces` });
    expectRefused(list);
    expectNoLeak(list, world.secret, [rows.a.spaceId]);

    const create = await app.inject({
      method: "POST",
      url: `/workspaces/${world.a.workspace.id}/spaces`,
      payload: { name: "planted after delete" },
    });
    expectRefused(create);
    expect(await prisma.space.count({ where: { workspaceId: world.a.workspace.id } })).toBe(1);

    const patch = await app.inject({
      method: "PATCH",
      url: `/spaces/${rows.a.spaceId}`,
      payload: { name: "defaced" },
    });
    expectRefused(patch);
    expect((await prisma.space.findUniqueOrThrow({ where: { id: rows.a.spaceId } })).name).toContain(
      world.secret,
    );

    const del = await app.inject({ method: "DELETE", url: `/spaces/${rows.a.spaceId}` });
    expectRefused(del);
    expect((await prisma.space.findUniqueOrThrow({ where: { id: rows.a.spaceId } })).deletedAt).toBeNull();
  });

  it("attack: the space's CREATOR keeps access after their workspace is soft-deleted", async () => {
    const { world, rows } = await seedWorld();
    await prisma.workspace.update({ where: { id: world.a.workspace.id }, data: { deletedAt: new Date() } });
    setActingUser(world.a.owner);

    const list = await app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/spaces` });
    expectRefused(list);
    const entries = await app.inject({ method: "GET", url: `/spaces/${rows.a.spaceId}/entries` });
    expectRefused(entries);
    expectNoLeak(entries, world.secret, [rows.a.spaceId]);
  });

  it("attack: an external role holder keeps access after the workspace is soft-deleted", async () => {
    const { world, rows } = await seedWorld();
    const s = sfx();
    const external = await prisma.user.create({
      data: { clerkId: `x_${s}`, email: `ext-${s}@local`, name: "external" },
    });
    // NO membership row — a direct space role only.
    await prisma.spaceRole.create({
      data: { spaceId: rows.a.spaceId, subjectType: "user", subjectId: external.id, role: "contributor" },
    });
    await prisma.workspace.update({ where: { id: world.a.workspace.id }, data: { deletedAt: new Date() } });
    setActingUser(external);

    const get = await app.inject({ method: "GET", url: `/spaces/${rows.a.spaceId}` });
    expectRefused(get);
    const entries = await app.inject({ method: "GET", url: `/spaces/${rows.a.spaceId}/entries` });
    expectRefused(entries);
    expectNoLeak(entries, world.secret, [rows.a.spaceId]);
  });

  it("control: with a LIVE workspace the member, creator and external role holder keep their access", async () => {
    const { world, rows } = await seedWorld();
    const s = sfx();
    const external = await prisma.user.create({
      data: { clerkId: `x_${s}`, email: `ext-${s}@local`, name: "external" },
    });
    await prisma.spaceRole.create({
      data: { spaceId: rows.a.spaceId, subjectType: "user", subjectId: external.id, role: "contributor" },
    });

    setActingUser(world.a.member);
    const list = await app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/spaces` });
    expect(list.statusCode).toBe(200);
    const entries = await app.inject({ method: "GET", url: `/spaces/${rows.a.spaceId}/entries` });
    expect(entries.statusCode).toBe(200);

    setActingUser(world.a.owner);
    const create = await app.inject({
      method: "POST",
      url: `/workspaces/${world.a.workspace.id}/spaces`,
      payload: { name: "second space" },
    });
    expect(create.statusCode).toBe(201);
    expect(await prisma.space.count({ where: { workspaceId: world.a.workspace.id } })).toBe(2);

    setActingUser(external);
    const extGet = await app.inject({ method: "GET", url: `/spaces/${rows.a.spaceId}` });
    expect(extGet.statusCode).toBe(200);
    const extList = await app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/spaces` });
    expect(extList.statusCode).toBe(200);
    expect(extList.body).toContain(rows.a.spaceId);
  });
});
