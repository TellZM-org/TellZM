import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS, type Capabilities, type workflowV2 } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { appReader } from "../../services/apps/parts.js";
import { createWire, listWires, updateWire } from "../../services/apps/wire.service.js";
import { handleAppWireJob } from "../workflow-rule.worker.js";

// Spec 088: a wire acts as the app's creator, but only as far as the person who saved it last could go themselves. And it
// reacts only to answers, runs and events of calendars that both of them see.

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
});

const setRights = (person: { roleId: string }, rights: Partial<Capabilities>) =>
  prisma.workspaceRole.update({
    where: { id: person.roleId },
    data: { capabilities: { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, view_projects: "workspace", ...rights } },
  });
const makeApp = (createdById: string) =>
  prisma.app.create({
    data: { workspaceId: w.workspaceId, slug: `app-${Math.random().toString(36).slice(2)}`, name: "App", color: "#7C6FF7", createdById, editScope: "ANYONE" },
  });

async function run(wire: { id: string; appId: string }, type: workflowV2.TriggerType, item: workflowV2.WorkflowEvent["item"]) {
  const result = await handleAppWireJob(
    prisma,
    {
      kind: "app_wire", wireId: wire.id, appId: wire.appId, workspaceId: w.workspaceId, actorId: w.olaf.id, triggerEvent: type, triggerPayload: {}, depth: 0,
      ...(item.kind === "task" && item.id !== null ? { taskId: item.id } : {}),
      event: { eventId: `ev-${Math.random()}`, type, workspaceId: w.workspaceId, projectId: item.kind === "task" ? w.a.projectId : null, actorId: w.olaf.id, item, data: {} },
    },
    Date.now(),
  );
  return { ...result, records: await prisma.appInstanceRecord.count({ where: { appId: wire.appId } }) };
}
const onTask = (wire: { id: string; appId: string }, id = w.a.taskId) => run(wire, "task.created", { kind: "task", id });
const priorityOf = async (id: string) => (await prisma.task.findUniqueOrThrow({ where: { id } })).priority;

describe("the person who saved a wire last", () => {
  const settings = { sourceEvent: "task.created", targetAction: "task.set_priority", actionConfig: { priority: "HIGH" }, isPrimaryActionWire: true } as const;
  async function save(person: { id: string }): Promise<{ id: string; appId: string }> {
    const app = await makeApp(w.olaf.id);
    const result = await createWire(prisma, null, app.id, settings, { userId: person.id, role: "MEMBER" });
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  }

  it("who edits only their own tasks changes nobody else's through the owner's app", async () => {
    await setRights(w.tarek, { edit_tasks: "own" });
    const wire = await save(w.tarek);
    expect(await onTask(wire)).toMatchObject({
      status: "error",
      details: { reason: "not_allowed", message: "The person who last changed this step cannot change this task" },
      records: 0,
    });
    expect(await priorityOf(w.a.taskId)).toBe("MEDIUM");

    const own = await prisma.task.create({ data: { workspaceId: w.workspaceId, projectId: w.a.projectId, title: "Mine", status: "todo", creatorId: w.tarek.id } });
    expect(await onTask(wire, own.id)).toMatchObject({ status: "executed" });
    expect(await priorityOf(own.id)).toBe("HIGH");
  });

  it("counts after a change too, and the last one who saved it is the one who counts", async () => {
    await setRights(w.tarek, { edit_tasks: "own" });
    const wire = await save(w.olaf);
    const change = (person: { id: string }) => updateWire(prisma, null, wire.appId, wire.id, { enabled: true }, { userId: person.id, role: "MEMBER" });
    expect(await change(w.tarek)).toMatchObject({ ok: true, data: { savedById: w.tarek.id } });
    expect(await onTask(wire)).toMatchObject({ status: "error" });
    expect(await change(w.olaf)).toMatchObject({ ok: true, data: { savedById: w.olaf.id } });
    expect(await onTask(wire)).toMatchObject({ status: "executed" });
  });

  it("who left the workspace stops it", async () => {
    const wire = await save(w.tarek);
    await prisma.workspaceMember.updateMany({ where: { userId: w.tarek.id }, data: { isActive: false } });
    expect(await onTask(wire)).toMatchObject({ status: "skipped", details: { reason: "saver_not_member" }, records: 0 });
    expect(await priorityOf(w.a.taskId)).toBe("MEDIUM");
  });

  it("is nobody for a wire from before: then the creator alone counts", async () => {
    const wire = await save(w.olaf);
    await prisma.appWire.update({ where: { id: wire.id }, data: { savedById: null } });
    expect(await onTask(wire)).toMatchObject({ status: "executed" });
  });

  it("who administers the workspace does not stop a wire that runs the creator's workflow; anybody else does", async () => {
    const app = await makeApp(w.lena.id);
    const workflow = await prisma.workflow.create({ data: { workspaceId: w.workspaceId, name: "Mine", createdById: w.lena.id, ownerId: w.lena.id } });
    const wire = await prisma.appWire.create({
      data: { appId: app.id, sourceEvent: "task.created", targetAction: "workflow.run", actionConfig: { workflowId: workflow.id }, savedById: w.tarek.id },
    });
    expect(await onTask(wire)).toMatchObject({ details: { reason: "not_allowed", message: "This workflow can only run workflows with the same owner" } });
    await prisma.appWire.update({ where: { id: wire.id }, data: { savedById: w.olaf.id } });
    expect((await onTask(wire)).details).not.toMatchObject({ reason: "not_allowed" });
  });
});

describe("a wire without a source", () => {
  const makeWire = (appId: string, sourceEvent: string, over: Partial<Prisma.AppWireUncheckedCreateInput> = {}) =>
    prisma.appWire.create({
      data: { appId, sourceEvent, targetAction: "page.create", actionConfig: { title: "Made by a wire" }, isPrimaryActionWire: true, ...over },
    });

  it("does not react to an answer, a run or an event that the app's creator does not see", async () => {
    await setRights(w.tarek, { view_processes: "none" });
    const form = (makerId: string) =>
      prisma.form.create({ data: { workspaceId: w.workspaceId, createdById: makerId, name: "Survey", slug: `f-${Math.random()}`, tableId: w.tableId, fields: [], fieldMappings: [] } });
    const answer = async (makerId: string) =>
      (await prisma.formSubmission.create({ data: { formId: (await form(makerId)).id, submitterId: w.olaf.id, values: {}, targetType: "table", targetId: w.tableId } })).id;
    const template = await prisma.formProcessTemplate.create({
      data: { workspaceId: w.workspaceId, createdById: w.olaf.id, name: "Check", triggerFormId: (await form(w.olaf.id)).id, triggerFormRef: "one", masterTableId: w.tableId, nodes: [], edges: [] },
    });
    const process = await prisma.formProcessInstance.create({
      data: { workspaceId: w.workspaceId, templateId: template.id, masterRecordId: w.recordId, triggeredById: w.olaf.id },
    });
    const personal = await prisma.subCalendar.create({ data: { workspaceId: w.workspaceId, createdById: w.olaf.id, name: "Doctor", color: "#444444", scope: "PERSONAL" } });
    const event = await prisma.calendarEvent.create({ data: { subCalendarId: personal.id, createdById: w.olaf.id, title: "Doctor", startDate: new Date("2027-02-01") } });
    const app = await makeApp(w.tarek.id);

    for (const [type, item] of [
      ["form.submitted", { kind: "submission", id: await answer(w.olaf.id) }],
      ["form_process.instance_completed", { kind: "process", id: process.id }],
      ["calendar.event_created", { kind: "event", id: event.id }],
    ] as const) {
      const skipped = await run(await makeWire(app.id, type), type, item);
      expect(skipped, type).toMatchObject({ status: "skipped", details: { reason: "creator_cannot_open_item" }, records: 0 });
      await prisma.appWire.deleteMany({ where: { appId: app.id } });
    }
    expect(await prisma.page.count({ where: { title: "Made by a wire" } })).toBe(0);

    // The answer to Tarek's own form reaches his app; saved by Lena, who does not see that answer, it stops again.
    await setRights(w.lena, {});
    const wire = await makeWire(app.id, "form.submitted");
    const own = { kind: "submission", id: await answer(w.tarek.id) } as const;
    expect(await run(wire, "form.submitted", own)).toMatchObject({ status: "executed", records: 1 });
    await prisma.appWire.update({ where: { id: wire.id }, data: { savedById: w.lena.id } });
    expect(await run(wire, "form.submitted", own)).toMatchObject({ status: "skipped", details: { reason: "saver_cannot_open_item" }, records: 1 });
  });
});

describe("a wire that stopped", () => {
  it("says so in the list of the app and tells the two people behind it, once", async () => {
    const form = await prisma.form.create({
      data: { workspaceId: w.workspaceId, createdById: w.tarek.id, name: "Survey", slug: `f-${Math.random()}`, tableId: w.tableId, fields: [], fieldMappings: [] },
    });
    const answer = await prisma.formSubmission.create({ data: { formId: form.id, submitterId: w.olaf.id, values: {}, targetType: "table", targetId: w.tableId } });
    const app = await makeApp(w.olaf.id);
    const source = await prisma.appComponent.create({ data: { appId: app.id, kind: "FORM", primitiveId: form.id, label: "Survey" } });
    const wire = await prisma.appWire.create({
      data: { appId: app.id, sourceEvent: "form.submitted", sourceComponentId: source.id, targetAction: "page.create", actionConfig: { title: "Made by a wire" }, isPrimaryActionWire: true, savedById: w.lena.id },
    });
    const listed = async () => (await listWires(prisma, app.id, await appReader(prisma, w.olaf.id, w.workspaceId), true))[0]?.stopped;
    const told = async () => (await prisma.notification.findMany({ where: { type: "app.step_stopped" }, select: { userId: true } })).map((row) => row.userId).sort();

    await setRights(w.lena, { manage_form_submissions: "workspace" });
    expect(await listed()).toBeUndefined();

    await setRights(w.lena, { manage_form_submissions: "none" });
    expect(await listed()).toBe("The person who last changed this step cannot open what starts it");
    const event = { kind: "submission", id: answer.id } as const;
    await Promise.all([run(wire, "form.submitted", event), run(wire, "form.submitted", event)]);
    expect(await run(wire, "form.submitted", event)).toMatchObject({ status: "skipped", details: { reason: "saver_cannot_open_item" } });
    expect(await told()).toEqual([w.lena.id, w.olaf.id].sort());
  });

  it("one event that is closed to them is no reason to tell anybody", async () => {
    await setRights(w.tarek, { edit_tasks: "own" });
    const app = await makeApp(w.olaf.id);
    const wire = await prisma.appWire.create({
      data: { appId: app.id, sourceEvent: "task.created", targetAction: "task.set_priority", actionConfig: { priority: "HIGH" }, savedById: w.tarek.id },
    });
    expect(await onTask(wire)).toMatchObject({ status: "error" });
    expect(await prisma.notification.count({ where: { type: "app.step_stopped" } })).toBe(0);
  });
});
