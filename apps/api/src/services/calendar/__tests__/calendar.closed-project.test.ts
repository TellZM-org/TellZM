/** Spec 086, T022: the calendar holds the dates of open projects and of assigned tasks; sub-calendars take in open projects. */
import { beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS, type Capabilities } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { queryRange, type QueryRangeInput } from "../master-calendar.service.js";
import { listMembershipsForEntity, setMembershipsForEntity } from "../sub-calendar-membership.service.js";

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
  await prisma.task.updateMany({ where: { workspaceId: w.workspaceId, id: { not: w.assignedId } }, data: { dueDate: null } });
  for (const things of [w.a, w.b, w.c]) {
    await prisma.task.update({ where: { id: things.taskId }, data: { dueDate: new Date("2027-03-10") } });
    await prisma.project.update({ where: { id: things.projectId }, data: { startDate: new Date("2027-03-01"), endDate: new Date("2027-03-20") } });
  }
  const template = await prisma.pageTemplate.create({ data: { workspaceId: w.workspaceId, name: "Minutes", authorId: w.olaf.id } });
  const schedule = { workspaceId: w.workspaceId, templateId: template.id, cronExpression: "0 9 * * 1", timezone: "UTC", variableExpressions: {}, createdById: w.olaf.id };
  for (const [name, targetProjectId] of [["ZZOPEN minutes", w.a.projectId], ["ZZCLOSED minutes", w.b.projectId], ["Minutes for all", null]] as const) {
    await prisma.pageSchedule.create({ data: { ...schedule, name, targetProjectId, nextRunAt: new Date("2027-03-15") } });
  }
});

const march = (person: { id: string }, more: Partial<QueryRangeInput> = {}) =>
  queryRange(prisma, { workspaceId: w.workspaceId, callerUserId: person.id, callerRole: "MEMBER", from: "2027-03-01", to: "2027-03-31", ...more });
const titles = async (...args: Parameters<typeof march>) => (await march(...args)).entries.map((entry) => entry.title).sort();

describe("the calendar", () => {
  it("shows open projects with their tasks and page dates, and the assigned task of a closed one", async () => {
    const answer = await march(w.lena);
    expect(answer.entries.map((entry) => entry.title).sort()).toEqual(["Minutes for all", "ZZOPEN", "ZZOPEN minutes", "ZZOPEN task", "ZZTASK"]);
    expect(answer.meta.counts).toMatchObject({ task: 2, project: 1, page: 2 });
    expect(answer.entries.find((entry) => entry.sourceId === w.assignedId)?.link).toBe(`/tasks/${w.assignedId}`);
    const text = JSON.stringify(answer);
    for (const id of w.closedIds) expect(text).not.toContain(id);

    expect((await march(w.olaf)).meta.counts).toMatchObject({ task: 4, project: 3, page: 3 });
    expect(await titles(w.nils)).toEqual(["Minutes for all"]);
  });

  it("a named project narrows it and opens nothing", async () => {
    expect(await titles(w.lena, { projectIds: [w.b.projectId, w.c.projectId] })).toEqual(["ZZTASK"]);
    expect(await titles(w.lena, { projectId: w.c.projectId })).toEqual([]);
    expect(await titles(w.lena, { projectId: w.a.projectId })).toEqual(["ZZOPEN", "ZZOPEN minutes", "ZZOPEN task"]);
  });

  it("does not tell by an assigned task in which calendar its closed project stands", async () => {
    await prisma.subCalendarMembership.create({
      data: { subCalendarId: w.calendarId, entityType: "PROJECT", entityId: w.b.projectId, createdById: w.olaf.id },
    });
    const other = await prisma.subCalendar.create({ data: { workspaceId: w.workspaceId, createdById: w.olaf.id, name: "Other", color: "#444444" } });
    expect(await titles(w.lena, { subCalendars: [other.id], sources: ["task"] })).toEqual(["ZZOPEN task", "ZZTASK"]);
    expect(await titles(w.lena, { subCalendars: [w.calendarId], subCalendarsStrict: true, sources: ["task"] })).toEqual([]);
    expect(await titles(w.olaf, { subCalendars: [other.id], sources: ["task"] })).toEqual(["ZZCLOSED task", "ZZOPEN task"]);
  });
});

describe("the calendars of a project", () => {
  const read = (projectId: string, person: { id: string }) => listMembershipsForEntity(prisma, "PROJECT", projectId, person.id);
  const set = (projectId: string, person: { id: string }) => setMembershipsForEntity(prisma, "PROJECT", projectId, [w.calendarId], person.id);

  it("are read and changed by those who can open it; a closed one is as missing as an invented id", async () => {
    const missing = await read("clinvented0000", w.lena);
    expect(missing).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect([await read(w.b.projectId, w.lena), await set(w.b.projectId, w.lena), await set("clinvented0000", w.lena)]).toEqual([missing, missing, missing]);
    expect(await prisma.subCalendarMembership.count({ where: { entityType: "PROJECT" } })).toBe(0);

    expect(await set(w.a.projectId, w.gina)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(await set(w.a.projectId, w.lena)).toMatchObject({ ok: true });
    expect(await read(w.a.projectId, w.gina)).toMatchObject({ ok: true, data: [{ subCalendarId: w.calendarId }] });
  });
});

describe("rights to view routines and processes (spec 088)", () => {
  const setRights = (person: { roleId: string }, more: Partial<Capabilities>) =>
    prisma.workspaceRole.update({ where: { id: person.roleId }, data: { capabilities: { ...BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities, view_projects: "own", ...more } } });

  async function routine(name: string, over: { deletedAt?: Date } = {}): Promise<string> {
    const row = await prisma.routine.create({
      data: { workspaceId: w.workspaceId, creatorId: w.olaf.id, name, startDate: new Date("2027-03-02"), endDate: new Date("2027-03-02"), frequency: "DAILY", ...over },
    });
    await prisma.routineRun.create({ data: { routineId: row.id, scheduledAt: new Date("2027-03-02T08:00:00Z") } });
    return row.id;
  }
  async function processRun(assigneeId: string): Promise<string> {
    const { workspaceId, tableId } = w;
    const form = await prisma.form.create({
      data: { workspaceId, slug: `f-${workspaceId}`, name: "Start", tableId, status: "published", fields: [], fieldMappings: [], createdById: w.olaf.id },
    });
    const nodes = [{ ref: "check", formId: form.id, label: "Check", ownerResolver: { type: "user", userId: assigneeId } }];
    const template = await prisma.formProcessTemplate.create({
      data: { workspaceId, name: "Purchase", status: "PUBLISHED", triggerFormId: form.id, triggerFormRef: "start", masterTableId: tableId, nodes, edges: [], createdById: w.olaf.id },
    });
    return (await prisma.formProcessInstance.create({
      data: {
        templateId: template.id, workspaceId, masterRecordId: w.recordId, triggeredById: w.olaf.id, status: "ACTIVE", activeNodeRefs: ["check"], completedNodes: [],
        nodeStates: [{ ref: "check", status: "active", assigneeId, currentRevision: 0, submissions: [] }], transitionLog: [], slaDeadline: new Date("2027-03-05"),
      },
    })).id;
  }

  it("the calendar shows runs only with them, also in the counts, and none of a deleted routine", async () => {
    await routine("Morning round");
    await routine("Old round", { deletedAt: new Date() });
    await processRun(w.olaf.id);
    const seen = async () => {
      const { entries, meta } = await march(w.lena, { sources: ["routine_run", "form_instance"] });
      return { kinds: entries.map((entry) => entry.kind).sort(), routines: meta.counts.routine_run, runs: meta.counts.form_instance, text: JSON.stringify(entries) };
    };
    const all = await seen();
    expect(all).toMatchObject({ kinds: ["form_instance", "routine_run"], routines: 1, runs: 1 });
    expect(all.text).not.toContain("Old round");
    await setRights(w.lena, { view_routines: "none" });
    expect(await seen()).toMatchObject({ kinds: ["form_instance"], routines: 0, runs: 1 });
    await setRights(w.lena, { view_processes: "none" });
    expect(await seen()).toMatchObject({ kinds: ["routine_run"], routines: 1, runs: 0 });
  });

  it("the calendars of a routine or a run open with them, those of a run also for who holds a step", async () => {
    const [routineId, runId] = [await routine("Morning round"), await processRun(w.olaf.id)];
    await setRights(w.lena, { view_routines: "none", view_processes: "none" });
    const missing = { ok: false, error: { code: "NOT_FOUND", message: "Not found" } };
    for (const [type, id] of [["ROUTINE", routineId], ["PROCESS_INSTANCE", runId]] as const) {
      expect(await listMembershipsForEntity(prisma, type, id, w.lena.id)).toEqual(missing);
      expect(await setMembershipsForEntity(prisma, type, id, [w.calendarId], w.lena.id)).toEqual(missing);
      expect(await setMembershipsForEntity(prisma, type, id, [w.calendarId], w.tarek.id)).toMatchObject({ ok: true });
    }
    await prisma.formProcessInstance.update({
      where: { id: runId }, data: { nodeStates: [{ ref: "check", status: "active", assigneeId: w.lena.id, currentRevision: 0, submissions: [] }] },
    });
    expect(await listMembershipsForEntity(prisma, "PROCESS_INSTANCE", runId, w.lena.id)).toMatchObject({ ok: true, data: [{ subCalendarId: w.calendarId }] });
  });

  it("does not name calendars closed to the person, and saving leaves them alone", async () => {
    const personal = await prisma.subCalendar.create({
      data: { workspaceId: w.workspaceId, createdById: w.olaf.id, name: "Private plans", color: "#444444", scope: "PERSONAL" },
    });
    const projectId = w.a.projectId;
    expect(await setMembershipsForEntity(prisma, "PROJECT", projectId, [personal.id, w.calendarId], w.olaf.id)).toMatchObject({ ok: true });
    const ids = async (person: { id: string }) => {
      const result = await listMembershipsForEntity(prisma, "PROJECT", projectId, person.id);
      return result.ok ? result.data.map((row) => row.subCalendarId).sort() : result.error;
    };
    expect(await ids(w.lena)).toEqual([w.calendarId]);
    const saved = await setMembershipsForEntity(prisma, "PROJECT", projectId, [], w.lena.id);
    expect(saved).toEqual({ ok: true, data: [] });
    expect(await ids(w.olaf)).toEqual([personal.id]);
  });
});
