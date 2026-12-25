import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import {
  PROJECT_METRICS_BY_WIDGET,
  WIDGET_TYPES,
  type ProjectMetric,
  type WidgetType,
} from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { queryProjectMetric } from "../data-sources/projects.source.js";

const sfx = () => Math.random().toString(36).slice(2, 9);

async function seedProjectWorkspace() {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `u_${s}`, email: `u${s}@local`, name: "Owner", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: `Co ${s}`, slug: `co-${s}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: ws.id, userId: user.id, role: "OWNER", isActive: true },
  });
  const project = await prisma.project.create({
    data: {
      workspaceId: ws.id,
      name: "Seed project",
      slug: `pr-${s}`,
      updatedAt: new Date(),
    },
  });
  const section = await prisma.section.create({
    data: { projectId: project.id, name: "Backlog", sortOrder: 0 },
  });
  await prisma.task.createMany({
    data: [
      {
        projectId: project.id,
        workspaceId: ws.id,
        sectionId: section.id,
        title: "Done task",
        status: "done",
        priority: "MEDIUM",
        creatorId: user.id,
        assigneeId: user.id,
        sortOrder: 0,
      },
      {
        projectId: project.id,
        workspaceId: ws.id,
        sectionId: section.id,
        title: "Open task",
        status: "todo",
        priority: "HIGH",
        creatorId: user.id,
        sortOrder: 1,
        dueDate: new Date(Date.now() - 86400000),
      },
    ] as Prisma.TaskCreateManyInput[],
  });
  return { userId: user.id, workspaceId: ws.id, projectId: project.id };
}

type Answer = Record<string, unknown>;

const number = (d: Answer) => typeof d.value === "number";
const lists = (d: Answer, key: string, ...fields: string[]) =>
  Array.isArray(d[key]) && d[key].length > 0 && d[key].every((line: Answer) => fields.every((f) => f in line));
const lines = (d: Answer) => lists(d, "series", "label", "value");
const curves = (d: Answer) => lists(d, "series", "name", "data");

/** What each kind of widget can draw (WidgetRenderer in the web). */
const DRAWABLE: Record<WidgetType, (d: Answer) => boolean> = {
  NUMBER_TILE: number,
  CALCULATED: number,
  GOAL_TRACKER: number,
  PROGRESS_BAR: number,
  BAR_CHART: lines,
  PIE_CHART: lines,
  DATA_TABLE: lines,
  PIVOT_TABLE: lines,
  LINE_CHART: curves,
  CALCULATION_TREND: curves,
  BURNDOWN: curves,
  STACKED_BAR: (d) => lists(d, "stacks", "label", "values") && Array.isArray(d.categories) && d.categories.length > 0,
  HEATMAP: (d) => lists(d, "cells", "day", "hour", "value"),
  LEADERBOARD: (d) => lists(d, "entries", "name", "value"),
};

describe("project metrics of the report editor", () => {
  let seed: Awaited<ReturnType<typeof seedProjectWorkspace>>;
  beforeEach(async () => {
    seed = await seedProjectWorkspace();
  });

  const compute = (metric: ProjectMetric) =>
    queryProjectMetric(prisma, seed.workspaceId, seed.userId, {
      sourceKind: "projects",
      metric,
      sourceIds: [seed.projectId],
      timeRange: { preset: "30d" },
    });

  it.each(WIDGET_TYPES)("%s can draw every metric it offers", async (kind) => {
    expect(PROJECT_METRICS_BY_WIDGET[kind].length).toBeGreaterThan(0);
    for (const metric of PROJECT_METRICS_BY_WIDGET[kind]) {
      const answer = (await compute(metric)) as Answer;
      expect(DRAWABLE[kind](answer), `${metric}: ${JSON.stringify(answer)}`).toBe(true);
    }
  });

  it("leaves deleted tasks out of the overdue figure and of its comparison", async () => {
    const month = 30 * 86400000;
    const live = await prisma.task.findFirstOrThrow({ where: { projectId: seed.projectId, status: "todo" } });
    const { id: _id, ...copy } = live;
    await prisma.task.create({
      data: { ...copy, title: "Deleted", dueDate: new Date(Date.now() - 2 * month), deletedAt: new Date() } as Prisma.TaskUncheckedCreateInput,
    });
    expect(await compute("tasks_overdue")).toMatchObject({ value: 1, previousValue: 0 });
  });

  it("counts tasks without a person as unassigned", async () => {
    expect(await compute("tasks_by_assignee")).toEqual({
      series: expect.arrayContaining([
        { label: "Owner", value: 1, userId: seed.userId },
        { label: "Unassigned", value: 1 },
      ]),
    });
  });
});
