import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { getWorkflowRunDetail, listWorkflowRuns } from "../run.service.js";
import { closedProjectsWorld, type ClosedProjectsWorld } from "./closed-projects-world.js";

// The run history shows names and values only to people who can open the item (spec 086, T037). The run itself stays.

let w: ClosedProjectsWorld;
let ruleOf: { workflowId: string; ruleId: string };
beforeEach(async () => {
  w = await closedProjectsWorld();
  ruleOf = await w.workflow(w.owner, []);
});

async function run(item: { kind: string; id: string | null }, projectId: string | null, stepDetails: Prisma.InputJsonObject = {}) {
  const row = await prisma.workflowRun.create({
    data: {
      ...ruleOf,
      status: "PARTIAL",
      eventType: "task.created",
      itemKind: item.kind,
      itemId: item.id,
      actorId: w.owner,
      input: { projectId, item },
      conditionResults: [{ conditionId: "c1", field: "task.title", op: "contains", expected: "ZZ", actual: "ZZCLOSED task", passed: true }],
      steps: [
        { stepId: "s1", kind: "action", type: "page.create", status: "succeeded", plainReason: null, details: stepDetails },
        { stepId: "s2", kind: "action", type: "task.set_due_date", status: "failed", plainReason: "ZZCLOSED task is not a date", details: null },
      ],
      startedAt: new Date(),
      completedAt: new Date(),
    },
  });
  return row.id;
}

async function list(userId: string) {
  const result = await listWorkflowRuns(prisma, ruleOf.workflowId, userId, { statuses: [], page: 1, pageSize: 50 });
  if ("error" in result) throw new Error(result.message);
  return result;
}

async function detail(runId: string, userId: string) {
  const result = await getWorkflowRunDetail(prisma, runId, userId);
  if ("error" in result) throw new Error(result.message);
  return result.data;
}

describe("a run about something closed to the reader", () => {
  it("stays in the list and in the count, without names and values", async () => {
    const task = await w.task(w.closed, { title: "ZZCLOSED task" });
    const deleted = await w.task(w.closed, { title: "ZZCLOSED gone", deletedAt: new Date() });
    const page = (await prisma.page.create({ data: { workspaceId: w.workspaceId, projectId: w.closed, ownerId: w.owner, title: "ZZCLOSED page" } })).id;
    const items = [
      { kind: "task", id: task },
      { kind: "task", id: deleted },
      { kind: "task", id: "deleted-for-good" },
      { kind: "project", id: w.closed },
      { kind: "page", id: page },
    ];
    for (const item of items) await run(item, w.closed, { title: "ZZCLOSED page" });

    const seen = await list(w.lena);
    expect(seen.meta.total).toBe(items.length);
    for (const row of seen.data) {
      expect(row.item).toMatchObject({ closed: true, id: null, title: null, projectId: null, projectSlug: null });
      expect(row).toMatchObject({ status: "PARTIAL", actor: { name: "Olaf" } });
      const one = await detail(row.id, w.lena);
      expect(one.conditionResults).toEqual([]);
      expect(one.steps).toMatchObject([
        { label: "Create page", status: "succeeded", plainReason: null, details: null },
        { status: "failed", plainReason: null, details: null },
      ]);
      expect(JSON.stringify(one)).not.toContain("ZZCLOSED");
    }

    const olafs = await list(w.owner);
    expect(olafs.data.every((row) => row.item.closed === undefined)).toBe(true);
    expect(olafs.data.find((row) => row.item.id === task)?.item).toMatchObject({ title: "ZZCLOSED task", projectId: w.closed });
  });

  it("an answer to a form and an entry of a private calendar are closed like a closed project, also to somebody who sees every project (spec 088)", async () => {
    const place = { workspaceId: w.workspaceId, createdById: w.owner };
    const table = await prisma.baseTable.create({ data: { ...place, name: "Table" } });
    const form = await prisma.form.create({ data: { ...place, name: "Form", slug: "answers", tableId: table.id, fields: [], fieldMappings: {} } });
    const answer = await prisma.formSubmission.create({ data: { formId: form.id, values: {}, targetType: "none", targetId: "" } });
    const record = await prisma.baseRecord.create({ data: { tableId: table.id, values: {}, createdById: w.owner } });
    const calendar = await prisma.subCalendar.create({ data: { ...place, name: "Private", color: "#112233", scope: "PERSONAL" } });
    const entry = await prisma.calendarEvent.create({
      data: { subCalendarId: calendar.id, title: "ZZCLOSED entry", allDay: true, startDate: new Date(), createdById: w.owner },
    });
    const closed = [
      await run({ kind: "submission", id: answer.id }, null),
      await run({ kind: "event", id: entry.id }, null),
      await run({ kind: "form_submission", id: "a kind nobody knows" }, null),
    ];
    const open = await run({ kind: "record", id: record.id }, null, { eventId: entry.id, subCalendarId: calendar.id });
    const mia = await w.person("Mia", { view: "workspace" });
    await prisma.workspaceRole.updateMany({
      where: { members: { some: { userId: mia } } },
      data: { capabilities: { view_projects: "workspace", manage_workflows: true } },
    });
    for (const reader of [w.lena, mia]) {
      for (const id of closed) expect(await detail(id, reader)).toMatchObject({ item: { closed: true, id: null }, conditionResults: [] });
      const one = await detail(open, reader);
      expect(one.item.closed).toBeUndefined();
      expect(one.steps[0]?.details, "a step that made an entry in a private calendar").toBeNull();
    }
    const olafs = await list(w.owner);
    expect(olafs.data.filter((row) => row.item.closed === true)).toHaveLength(1);
    expect((await detail(open, w.owner)).steps[0]?.details).toEqual({ eventId: entry.id, subCalendarId: calendar.id });
  });

  it("an open item, an assigned task and an item without a project keep everything", async () => {
    const open = await run({ kind: "task", id: await w.task(w.open, { title: "Open task" }) }, w.open);
    const assigned = await run({ kind: "task", id: await w.task(w.closed, { title: "My task", assigneeId: w.lena }) }, w.closed);
    const schedule = await run({ kind: "none", id: null }, null);
    expect((await detail(open, w.lena)).item).toMatchObject({ title: "Open task", projectId: w.open });
    expect((await detail(assigned, w.lena)).item).toMatchObject({ title: "My task" });
    for (const id of [open, assigned, schedule]) {
      const one = await detail(id, w.lena);
      expect(one.item.closed).toBeUndefined();
      expect(one.conditionResults).toHaveLength(1);
      expect(one.steps[1]?.plainReason).toBe("ZZCLOSED task is not a date");
    }
  });

  it("a step of an open run that made something in a closed project does not name it", async () => {
    const item = { kind: "task", id: await w.task(w.open) };
    const place = { workspaceId: w.workspaceId, ownerId: w.owner };
    const hidden = await prisma.page.create({ data: { ...place, projectId: w.closed, title: "Hidden" } });
    const shown = await prisma.page.create({ data: { ...place, projectId: w.open, title: "Shown" } });
    const details = async (made: Prisma.InputJsonObject) => (await detail(await run(item, w.open, made), w.lena)).steps[0]?.details;
    expect(await details({ pageId: hidden.id, title: "Hidden" })).toBeNull();
    expect(await details({ projectId: w.closed, name: "ZZCLOSED project" })).toBeNull();
    expect(await details({ taskId: await w.task(w.closed) })).toBeNull();
    const mine = { taskId: await w.task(w.closed, { assigneeId: w.lena }) };
    expect(await details(mine)).toEqual(mine);
    expect(await details({ pageId: shown.id, title: "Shown" })).toEqual({ pageId: shown.id, title: "Shown" });
  });
});
