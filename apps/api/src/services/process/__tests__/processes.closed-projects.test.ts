import { beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { getDashboard, getQueue } from "../dashboard.service.js";
import { listErrorLogs } from "../error-log.service.js";
import { getResponsibilityMatrix } from "../matrix.service.js";
import {
  cloneTemplate, createTemplate, deleteTemplate, getTemplate, listChangelog, listOwnerHistory, listTemplates, updateTemplate,
} from "../template.service.js";

// Processes are as open as the project they were made from; their figures count open projects only.
let w: ClosedProjectWorld;

function ok<T>(result: { data: T } | { error: string; message: string }): NonNullable<T> {
  if ("error" in result) throw new Error(`${result.error}: ${result.message}`);
  if (result.data == null) throw new Error("No answer");
  return result.data;
}

const MISSING = { error: "NOT_FOUND", message: "Process template not found" };

beforeEach(async () => {
  w = await closedProjectWorld();
});

describe("a process of a closed project", () => {
  it("is not in the list or the matrix", async () => {
    const names = async (userId: string) => ok(await listTemplates(prisma, w.workspaceId, userId)).map((row) => row.project.name);
    expect(await names(w.lena.id)).toEqual(["ZZOPEN"]);
    expect(await names(w.nils.id)).toEqual([]);
    expect(await names(w.tarek.id)).toHaveLength(3);
    const matrix = async (userId: string) => ok(await getResponsibilityMatrix(prisma, w.workspaceId, userId)).processes.map((row) => row.name);
    expect(await matrix(w.lena.id)).toEqual(["ZZOPEN"]);
    expect(await matrix(w.tarek.id)).toHaveLength(3);
  });

  it("answers like a process that does not exist, whatever is asked", async () => {
    const calls = (id: string) => [
      getTemplate(prisma, id, w.lena.id),
      getDashboard(prisma, id, w.lena.id),
      getQueue(prisma, id, w.lena.id),
      listErrorLogs(prisma, id, w.lena.id),
      listOwnerHistory(prisma, id, w.lena.id),
      listChangelog(prisma, id, w.lena.id, { limit: 10, offset: 0 }),
      updateTemplate(prisma, id, w.lena.id, { slaHours: 1 }),
      deleteTemplate(prisma, id, w.lena.id),
      cloneTemplate(prisma, id, w.lena.id),
    ];
    for (const answer of await Promise.all(calls(w.b.processId))) expect(answer).toEqual(MISSING);
    for (const answer of await Promise.all(calls("no-such-process"))) expect(answer).toEqual(MISSING);
    expect(ok(await getTemplate(prisma, w.a.processId, w.lena.id)).project.name).toBe("ZZOPEN");
    expect(await prisma.processTemplate.count({ where: { id: w.b.processId, slaHours: { not: 1 } } })).toBe(1);
  });

  it("is closed to everybody whose role does not include viewing processes, also in an open project (spec 088)", async () => {
    await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities: { ...BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities, view_processes: "none" } } });
    const id = w.a.processId;
    const reads = [
      getTemplate(prisma, id, w.lena.id), getDashboard(prisma, id, w.lena.id), getQueue(prisma, id, w.lena.id),
      listErrorLogs(prisma, id, w.lena.id), listOwnerHistory(prisma, id, w.lena.id), listChangelog(prisma, id, w.lena.id, { limit: 10, offset: 0 }),
    ];
    for (const answer of await Promise.all(reads)) expect(answer).toEqual(MISSING);
  });

  it("cannot be made from a closed project", async () => {
    await prisma.processTemplate.deleteMany({ where: { id: { in: [w.a.processId, w.c.processId] } } });
    const make = (projectId: string) =>
      createTemplate(prisma, w.workspaceId, w.lena.id, { projectId, ownerTeamId: w.teamId, responsibleUserId: w.olaf.id, cadence: "AD_HOC", slaHours: 24 });
    const missing = { error: "NOT_FOUND", message: "Project not found in workspace" };
    // B is a process already: that, too, must not be told.
    for (const id of [w.b.projectId, w.c.projectId, w.deletedProjectId, "no-such-project"]) expect(await make(id)).toEqual(missing);
    expect(await make(w.a.projectId)).toHaveProperty("data");
  });
});

describe("the figures of an open process", () => {
  // Two runs of the process of A: one that Lena can open and one that is closed to her, each with a task and an error.
  beforeEach(async () => {
    const run = async (name: string, memberIds: string[]) => {
      const project = await prisma.project.create({
        data: {
          workspaceId: w.workspaceId, name, slug: `run-${Math.random().toString(36).slice(2)}`, processTemplateId: w.a.processId,
          members: { create: memberIds.map((userId) => ({ userId })) },
        },
      });
      const task = await prisma.task.create({
        data: { workspaceId: w.workspaceId, projectId: project.id, title: `${name} task`, status: "todo", creatorId: w.olaf.id, assigneeId: w.olaf.id },
      });
      await prisma.processErrorLog.create({
        data: { workspaceId: w.workspaceId, processTemplateId: w.a.processId, taskId: task.id, reasonCategory: "MISSING_STEP", reasonNote: `${name} error`, reportedById: w.olaf.id },
      });
      return project;
    };
    await run("ZZOPEN run", [w.lena.id]);
    await run("ZZCLOSED run", []);
    await prisma.processMetricSnapshot.create({
      data: { processTemplateId: w.a.processId, date: new Date(Date.now() - 24 * 60 * 60 * 1000), instancesCreated: 3 },
    });
  });

  it("count open runs only, in the list, the dashboard, the queue and the errors", async () => {
    const figures = async (userId: string) => {
      const row = ok(await listTemplates(prisma, w.workspaceId, userId)).find((item) => item.id === w.a.processId);
      const dashboard = ok(await getDashboard(prisma, w.a.processId, userId));
      return {
        runs: row?.activeInstanceCount,
        tasks: row?.totalTasks,
        queueDepth: dashboard.current.queueDepth,
        errors: dashboard.topFailureCategories.reduce((sum, item) => sum + item.count, 0),
        trend: dashboard.trend.length,
        queue: ok(await getQueue(prisma, w.a.processId, userId, "all")).map((item) => item.name).sort(),
        log: ok(await listErrorLogs(prisma, w.a.processId, userId)).map((item) => item.reasonNote).sort(),
      };
    };
    const [lena, olaf] = [await figures(w.lena.id), await figures(w.olaf.id)];
    expect(lena).toMatchObject({ runs: 2, queueDepth: 2, queue: ["ZZOPEN", "ZZOPEN run"], log: ["ZZOPEN error", "ZZOPEN run error"], errors: 2 });
    expect(olaf).toMatchObject({ runs: 3, queueDepth: 3, queue: ["ZZCLOSED run", "ZZOPEN", "ZZOPEN run"], errors: 3 });
    expect((olaf.tasks ?? 0) - (lena.tasks ?? 0)).toBe(1);
    // The saved daily figures count every run.
    expect([lena.trend, olaf.trend]).toEqual([0, 1]);
  });

  it("the matrix counts the tasks of open runs only", async () => {
    const cell = async (userId: string) =>
      ok(await getResponsibilityMatrix(prisma, w.workspaceId, userId)).processes.find((row) => row.id === w.a.processId)?.cells[w.teamId]?.taskCount;
    await prisma.teamMember.upsert({
      where: { teamId_userId: { teamId: w.teamId, userId: w.olaf.id } }, create: { teamId: w.teamId, userId: w.olaf.id }, update: {},
    });
    await prisma.task.updateMany({ where: { project: { processTemplateId: w.a.processId } }, data: { assigneeId: w.olaf.id } });
    expect((await cell(w.olaf.id) ?? 0) - (await cell(w.lena.id) ?? 0)).toBe(1);
  });
});
