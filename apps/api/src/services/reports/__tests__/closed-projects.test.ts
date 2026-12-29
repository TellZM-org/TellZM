import { beforeEach, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import type { WidgetConfig } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { executeReportQueries } from "../query-engine.js";
import { DAILY_FIGURES_REFUSED } from "../data-sources/processes.source.js";
import { grantProject, projectTile, reportWorld, sfx, tasks, type ReportWorld } from "../snapshots/__tests__/world.js";

// Live figures count the projects that the viewer can open (spec 086, R18). Pat has "Own only": he sees the open project
// and one run of its process. A task assigned to him in a closed run opens that task only and counts in no figure.

let w: ReportWorld;
beforeEach(async () => {
  w = await reportWorld();
  const role = await prisma.workspaceRole.findFirstOrThrow({ where: { workspaceId: w.workspace.id, name: "Member" } });
  await prisma.workspaceRole.update({
    where: { id: role.id },
    data: { capabilities: { ...(role.capabilities as Prisma.JsonObject), view_projects: "own" } },
  });
});

async function figure(viewer: { id: string }, config: object) {
  const { widgets } = await executeReportQueries(prisma, w.workspace.id, viewer.id, [{ widgetId: "t", config: config as WidgetConfig }]);
  return widgets[0]!;
}

async function processWith(projectId: string) {
  const team = await prisma.team.create({ data: { workspaceId: w.workspace.id, name: `Team ${sfx()}` } });
  return prisma.processTemplate.create({
    data: { workspaceId: w.workspace.id, projectId, ownerTeamId: team.id, responsibleUserId: w.owner.id },
  });
}

/** A process in the open project with a finished run that Pat sees and one that is closed; another process in a closed project. */
async function processes() {
  const workspaceId = w.workspace.id;
  const make = (name: string, over: Partial<Prisma.ProjectUncheckedCreateInput> = {}) =>
    prisma.project.create({ data: { workspaceId, name, slug: `p-${sfx()}`, ...over } });
  const shared = await processWith(w.open.id);
  const hidden = await processWith((await make("Other closed")).id);
  const run = { processTemplateId: shared.id, processCompletedAt: new Date() };
  const openRun = await make("Open run", run);
  await grantProject(workspaceId, w.partial.id, openRun.id);
  await prisma.project.update({ where: { id: w.closed.id }, data: run });

  await tasks(workspaceId, openRun.id, w.owner.id, 1);
  await tasks(workspaceId, openRun.id, w.owner.id, 1, { reopenedAt: new Date() });
  await tasks(workspaceId, w.closed.id, w.owner.id, 1, { assigneeId: w.partial.id });
  const report = async (processTemplateId: string, projectId: string, reasonCategory: "MISSING_STEP" | "UNCLEAR_GUIDANCE") => {
    const task = await prisma.task.findFirstOrThrow({ where: { projectId }, orderBy: { assigneeId: "asc" } });
    await prisma.processErrorLog.create({ data: { workspaceId, processTemplateId, taskId: task.id, reasonCategory, reportedById: w.owner.id } });
  };
  await report(shared.id, openRun.id, "MISSING_STEP");
  await report(shared.id, w.closed.id, "UNCLEAR_GUIDANCE");
  for (const process of [shared, hidden]) {
    await prisma.processMetricSnapshot.create({
      data: { processTemplateId: process.id, date: new Date(Date.now() - 86_400_000), instancesCompleted: 4, errorsLogged: 1, slaCompliancePct: 75 },
    });
  }
  return { shared, hidden };
}

const processTile = (metric: string, sourceIds?: string[]) => ({ ...projectTile(metric, sourceIds), sourceKind: "processes" });

it("process figures count the open process with its open runs, for everybody by what they see", async () => {
  await processes();
  const values = async (viewer: { id: string }) => ({
    queue: (await figure(viewer, processTile("queue_depth"))).data,
    completed: (await figure(viewer, processTile("instances_completed"))).data,
    rework: (await figure(viewer, processTile("rework_rate"))).data,
    errors: (await figure(viewer, processTile("top_failure_categories"))).data,
  });
  expect(await values(w.owner)).toMatchObject({
    queue: { value: 2 },
    completed: { value: 2 },
    rework: { value: 2 }, // 1 of 43 tasks
    errors: { series: expect.arrayContaining([{ label: "MISSING_STEP", value: 1 }, { label: "UNCLEAR_GUIDANCE", value: 1 }]) },
  });
  expect(await values(w.partial)).toMatchObject({
    queue: { value: 1 },
    completed: { value: 1 },
    rework: { value: 50 },
    errors: { series: [{ label: "MISSING_STEP", value: 1 }] },
  });
});

it("a process in a closed project answers like one that does not exist", async () => {
  const { hidden } = await processes();
  for (const metric of ["queue_depth", "top_failure_categories", "rework_rate"]) {
    const closed = await figure(w.partial, processTile(metric, [hidden.id]));
    expect(closed).toEqual(await figure(w.partial, processTile(metric, ["missing"])));
  }
});

it.each(["error_rate_trend", "sla_compliance"])("%s is only for people who see every project: its daily sums cannot be split", async (metric) => {
  await processes();
  expect(await figure(w.owner, processTile(metric))).toMatchObject({ status: "ok", data: { series: [{ data: [{}, {}] }] } });
  expect(await figure(w.partial, processTile(metric))).toEqual({ widgetId: "t", status: "error", error: DAILY_FIGURES_REFUSED });
});

it("a field is looked up in the projects of the figure, so a closed project with a field of the same name changes nothing", async () => {
  // The closed project is the older one: a search in the whole workspace finds its field first.
  const late = await prisma.project.create({ data: { workspaceId: w.workspace.id, name: "Late", slug: `late-${sfx()}` } });
  await tasks(w.workspace.id, late.id, w.owner.id, 1);
  await grantProject(w.workspace.id, w.partial.id, late.id);
  for (const [project, amount] of [[w.closed, 900], [late, 7]] as const) {
    const cost = await prisma.customField.create({ data: { projectId: project.id, name: "Cost", type: "NUMBER" } });
    const kind = await prisma.customField.create({ data: { projectId: project.id, name: "Kind", type: "SELECT" } });
    const task = await prisma.task.findFirstOrThrow({ where: { projectId: project.id } });
    await prisma.customFieldValue.createMany({
      data: [{ customFieldId: cost.id, taskId: task.id, value: amount }, { customFieldId: kind.id, taskId: task.id, value: "Rent" }],
    });
  }
  const sum = { ...projectTile("custom_field_sum"), customFieldName: "Cost" };
  expect((await figure(w.partial, sum)).data).toMatchObject({ value: 7 });
  const grouped = { ...projectTile("custom_field_by_group"), customFieldName: "Cost", groupByCustomField: "Kind" };
  expect((await figure(w.partial, grouped)).data).toEqual({ series: [{ label: "Rent", value: 7 }] });
});

it("figures of routines and processes need the right to view them, beside the one for reports (spec 088)", async () => {
  await processes();
  const role = await prisma.workspaceRole.findFirstOrThrow({ where: { workspaceId: w.workspace.id, name: "Member" } });
  const refused = async (right: "view_routines" | "view_processes") => {
    await prisma.workspaceRole.update({ where: { id: role.id }, data: { capabilities: { ...(role.capabilities as Prisma.JsonObject), [right]: "none" } } });
    const routines = await figure(w.partial, { sourceKind: "routines", metric: "runs_completed", timeRange: {} });
    const queue = await figure(w.partial, processTile("queue_depth"));
    return [routines.error ?? null, queue.error ?? null];
  };
  expect(await refused("view_routines")).toEqual(["Your role does not include viewing routines", null]);
  expect(await refused("view_processes")).toEqual([null, "Your role does not include viewing processes"]);
});
