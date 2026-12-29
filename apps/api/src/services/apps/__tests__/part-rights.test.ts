/**
 * Spec 088: using or editing an app gives no right to the things behind it. Each part asks what its own screen asks, to
 * be seen, to become a part, and to be deleted with the app or the record.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { BUILT_IN_ROLE_DEFAULTS, type Capabilities } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import appsRoute from "../../../routes/apps.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "../../../routes/__tests__/authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { stubToolContext } from "../../mcp/tool-registry.js";
import { getAppsTools } from "../../mcp/tools/apps.tools.js";

vi.mock("../../../lib/instrument.js", () => ({ reportError: vi.fn() }));

// Olaf (owner) made everything here. Tarek is a Member who may edit the app; Gina is a guest who may use it.
let server: FastifyInstance;
let w: ClosedProjectWorld;
let appId: string;
let formId: string;
let processId: string;
let sharedId: string;
let personalId: string;

const setRights = (person: { roleId: string }, rights: Partial<Capabilities>, base: Capabilities) =>
  prisma.workspaceRole.update({ where: { id: person.roleId }, data: { capabilities: { ...base, view_projects: "workspace", ...rights } } });
const MEMBER = BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities;
const GUEST = BUILT_IN_ROLE_DEFAULTS.GUEST.capabilities;

const makeForm = (makerId: string, name = "Survey") =>
  prisma.form.create({
    data: { workspaceId: w.workspaceId, createdById: makerId, name, slug: `f-${Math.random().toString(36).slice(2)}`, tableId: w.tableId, fields: [], fieldMappings: [] },
  });
const makeCalendar = (name: string, scope: "WORKSPACE" | "PERSONAL", makerId = w.olaf.id) =>
  prisma.subCalendar.create({ data: { workspaceId: w.workspaceId, createdById: makerId, name, color: "#444444", scope } });
const makeEvent = (subCalendarId: string, title: string, deletedAt: Date | null = null) =>
  prisma.calendarEvent.create({ data: { subCalendarId, createdById: w.olaf.id, title, startDate: new Date("2027-02-01"), deletedAt } });
const makeAnswer = (form: string, submitterId: string, word: string) =>
  prisma.formSubmission.create({ data: { formId: form, submitterId, values: { note: word }, targetType: "table", targetId: w.tableId } });

beforeEach(async () => {
  w = await closedProjectWorld();
  await setRights(w.tarek, {}, MEMBER);
  await setRights(w.gina, {}, GUEST);
  appId = (
    await prisma.app.create({
      data: { workspaceId: w.workspaceId, slug: `requests-${w.appId}`, name: "Requests", color: "#444444", createdById: w.olaf.id, editScope: "ANYONE", useScope: "MEMBERS_AND_GUESTS" },
    })
  ).id;
  formId = (await makeForm(w.olaf.id)).id;
  processId = (await prisma.formProcessTemplate.create({ data: { workspaceId: w.workspaceId, createdById: w.olaf.id, name: "Check", triggerFormId: formId, triggerFormRef: "one", masterTableId: w.tableId, nodes: [], edges: [] } })).id;
  sharedId = (await makeCalendar("Everybody", "WORKSPACE")).id;
  personalId = (await makeCalendar("Doctor", "PERSONAL")).id;
  server ??= await buildAuthzApp([appsRoute]);
});
afterAll(async () => {
  await server.close();
  await teardownAuthzHarness();
});

type Method = "GET" | "POST" | "DELETE";
async function ask(person: { id: string }, method: Method, path: string, body?: object) {
  setActingUser(person);
  const res = await server.inject({ method, url: `/apps/${appId}${path}`, ...(body === undefined ? {} : { payload: body }) });
  const { data, error } = res.json<{ data?: unknown; error?: { code: string; message: string } }>();
  return { status: res.statusCode, data, error, text: res.body };
}
async function tool(person: { id: string }, name: string, args: object) {
  const found = getAppsTools().find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  const stub = stubToolContext();
  return found.handler({ appId, ...args }, { ...stub, prisma, connection: { ...stub.connection, userId: person.id, workspaceId: w.workspaceId } });
}
const addPart = (kind: "FORM" | "PROCESS" | "SUB_CALENDAR" | "WORKFLOW", primitiveId: string, label: string) =>
  prisma.appComponent.create({ data: { appId, kind, primitiveId, label } });
const makeRecord = (over: { formSubmissionId?: string; processInstanceId?: string; calendarEventIds?: string[] }, name = "Request of Olaf") =>
  prisma.appInstanceRecord.create({ data: { appId, name, metadata: { topic: "Salary" }, createdById: w.olaf.id, ...over } });
const makeRun = (assigneeId: string) =>
  prisma.formProcessInstance.create({
    data: { workspaceId: w.workspaceId, templateId: processId, masterRecordId: w.recordId, triggeredById: w.olaf.id, nodeStates: [{ ref: "one", assigneeId, status: "ACTIVE" }] },
  });

describe("deleting an app", () => {
  const noRight = "Stays, because your role does not include deleting it.";

  it("leaves what the person may not delete, and says so before and after", async () => {
    await addPart("FORM", formId, "Survey");
    await addPart("PROCESS", processId, "Check");
    await addPart("SUB_CALENDAR", sharedId, "Everybody");
    await addPart("SUB_CALENDAR", personalId, "Doctor");
    await addPart("WORKFLOW", w.workflowId, "Reminder");
    const own = await makeForm(w.tarek.id, "Mine");
    await addPart("FORM", own.id, "Mine");
    const kept = [
      { kind: "FORM", id: formId, message: noRight },
      { kind: "PROCESS", id: processId, message: noRight },
      { kind: "SUB_CALENDAR", id: sharedId, message: noRight },
      { kind: "SUB_CALENDAR", id: null, closed: true, message: noRight },
      { kind: "WORKFLOW", id: w.workflowId, message: "Stays: it is never deleted with the app." },
    ];
    const preview = { deleted: [{ kind: "FORM", id: own.id }], kept };

    const sorted = (data: unknown) => {
      const { deleted, kept: stays } = data as typeof preview;
      return { deleted, kept: [...stays].sort((a, b) => a.kind.localeCompare(b.kind) || String(b.id).localeCompare(String(a.id))) };
    };
    const expected = sorted(preview);
    const before = await ask(w.tarek, "GET", "/deletion-preview?cascadePrimitives=all");
    expect(sorted(before.data)).toEqual(expected);
    expect(before.text).not.toContain(personalId);
    expect(sorted(await tool(w.tarek, "delete_app", { cascadePrimitives: "all", dryRun: true }))).toEqual(expected);
    expect(await prisma.app.findUniqueOrThrow({ where: { id: appId } })).toMatchObject({ deletedAt: null });

    const done = (await ask(w.tarek, "DELETE", "?cascadePrimitives=all")).data as { deletedPrimitives: object[]; keptPrimitives: object[] };
    expect(sorted({ deleted: done.deletedPrimitives, kept: done.keptPrimitives })).toEqual(expected);
    expect((await prisma.app.findUniqueOrThrow({ where: { id: appId } })).deletedAt).not.toBeNull();
    expect((await prisma.form.findUniqueOrThrow({ where: { id: formId } })).deletedAt).toBeNull();
    expect((await prisma.form.findUniqueOrThrow({ where: { id: own.id } })).deletedAt).not.toBeNull();
    expect((await prisma.formProcessTemplate.findUniqueOrThrow({ where: { id: processId } })).status).not.toBe("ARCHIVED");
    expect(await prisma.subCalendar.count({ where: { id: { in: [sharedId, personalId] }, deletedAt: null } })).toBe(2);
  });

  it("of an owner takes everything with it, a calendar with its events", async () => {
    await addPart("FORM", formId, "Survey");
    await addPart("PROCESS", processId, "Check");
    await addPart("SUB_CALENDAR", sharedId, "Everybody");
    const event = await makeEvent(sharedId, "Shift");
    expect(await ask(w.olaf, "DELETE", "?cascadePrimitives=all")).toMatchObject({ status: 200, data: { keptPrimitives: [] } });
    expect((await prisma.form.findUniqueOrThrow({ where: { id: formId } })).deletedAt).not.toBeNull();
    expect(await prisma.formProcessTemplate.findUniqueOrThrow({ where: { id: processId } })).toMatchObject({ status: "ARCHIVED", archivedAt: expect.any(Date) });
    expect((await prisma.calendarEvent.findUniqueOrThrow({ where: { id: event.id } })).deletedAt).not.toBeNull();
  });

  it("without the parts lists nothing; only an editor may ask", async () => {
    await addPart("FORM", formId, "Survey");
    expect((await ask(w.tarek, "GET", "/deletion-preview")).data).toEqual({ deleted: [], kept: [] });
    expect(await ask(w.gina, "GET", "/deletion-preview")).toMatchObject({ status: 403 });
    await prisma.app.update({ where: { id: appId }, data: { useScope: "MEMBERS" } });
    expect(await ask(w.gina, "GET", "/deletion-preview")).toMatchObject({ status: 404, error: { message: "App not found" } });
  });
});

describe("a part of an app", () => {
  it("is added only by somebody who sees it; a closed one answers like a missing one", async () => {
    await setRights(w.tarek, { view_processes: "none", view_forms: "none" }, MEMBER);
    for (const [kind, primitiveId] of [["SUB_CALENDAR", personalId], ["PROCESS", processId], ["FORM", formId]] as const) {
      const refused = await ask(w.tarek, "POST", "/components", { kind, primitiveId, label: "New" });
      expect(refused, kind).toMatchObject({
        status: 400,
        error: { code: "BROKEN_PRIMITIVE_REFERENCE", message: `${kind} primitive ${primitiveId} not found in this workspace` },
      });
    }
    expect(await ask(w.tarek, "POST", "/components", { kind: "SUB_CALENDAR", primitiveId: sharedId, label: "New" })).toMatchObject({ status: 201 });
    expect(await ask(w.olaf, "POST", "/components", { kind: "SUB_CALENDAR", primitiveId: personalId, label: "New" })).toMatchObject({ status: 201 });
  });

  it("is shown as closed to whoever does not see it", async () => {
    const form = await addPart("FORM", formId, "ZZFORM");
    const seen = await ask(w.gina, "GET", "");
    expect(seen.data).toMatchObject({ components: [{ id: form.id, kind: "FORM", primitiveId: null, label: null, closed: true }] });
    expect(seen.text).not.toContain("ZZFORM");
    expect(seen.text).not.toContain(formId);
    expect((await ask(w.tarek, "GET", "")).data).toMatchObject({ components: [{ primitiveId: formId, label: "ZZFORM" }] });
  });
});

describe("a record of an app", () => {
  it("shows the answer, the run and the events only to people who see them elsewhere", async () => {
    const answer = await makeAnswer(formId, w.olaf.id, "ZZANSWER");
    const run = await makeRun(w.olaf.id);
    const [open, closed, gone] = [await makeEvent(sharedId, "Shift"), await makeEvent(personalId, "ZZDOCTOR"), await makeEvent(sharedId, "ZZGONE", new Date())];
    const record = await makeRecord({ formSubmissionId: answer.id, processInstanceId: run.id, calendarEventIds: [open.id, closed.id, gone.id] });

    const one = await ask(w.gina, "GET", `/instances/${record.id}`);
    expect(one.data).toMatchObject({
      instance: { name: null, metadata: {}, formSubmissionId: null, processInstanceId: null, closed: true, closedKinds: ["FORM_SUBMISSION", "PROCESS_INSTANCE", "CALENDAR_EVENT"] },
      primitives: { formSubmission: null, processInstance: null, calendarEvents: [{ id: open.id, title: "Shift" }] },
    });
    const list = await ask(w.gina, "GET", "/instances");
    expect(list.data).toMatchObject({ items: [{ id: record.id, name: null, closed: true }] });
    for (const { text } of [one, list, { text: JSON.stringify(await tool(w.gina, "get_app_instance", { instanceId: record.id })) }]) {
      for (const word of ["ZZANSWER", "ZZDOCTOR", "ZZGONE", "Request of Olaf", "Salary", answer.id, run.id, closed.id]) expect(text).not.toContain(word);
    }
    expect((await ask(w.gina, "GET", "/instances?search=olaf")).data).toMatchObject({ items: [] });

    const olafs = await ask(w.olaf, "GET", `/instances/${record.id}`);
    expect(olafs.data).toMatchObject({ instance: { name: "Request of Olaf" }, primitives: { formSubmission: { id: answer.id }, processInstance: { id: run.id } } });
    expect(olafs.data).not.toHaveProperty("instance.closedKinds");
    expect(olafs.text).toContain("ZZDOCTOR");
    expect(olafs.text).not.toContain("ZZGONE");
  });

  it("shows people their own answer and the run they hold a step of", async () => {
    const answer = await makeAnswer(formId, w.gina.id, "ZZMINE");
    const run = await makeRun(w.gina.id);
    const record = await makeRecord({ formSubmissionId: answer.id, processInstanceId: run.id });
    const seen = await ask(w.gina, "GET", `/instances/${record.id}`);
    expect(seen.data).toMatchObject({ instance: { name: "Request of Olaf" }, primitives: { formSubmission: { values: { note: "ZZMINE" } }, processInstance: { id: run.id } } });
  });

  it("shows a Member with the reach \"own\" the answers to their own forms", async () => {
    const mine = await makeForm(w.tarek.id, "Mine");
    const [open, closed] = [await makeAnswer(mine.id, w.olaf.id, "open"), await makeAnswer(formId, w.olaf.id, "closed")];
    await makeRecord({ formSubmissionId: open.id }, "Open one");
    await makeRecord({ formSubmissionId: closed.id }, "Closed one");
    const { items } = (await ask(w.tarek, "GET", "/instances")).data as { items: { name: string | null }[] };
    expect(items.map((item) => item.name)).toEqual([null, "Open one"]);
  });

  it("takes no answer, run or event that is closed to the person who attaches it", async () => {
    await setRights(w.tarek, { view_processes: "none" }, MEMBER);
    const answer = await makeAnswer(formId, w.olaf.id, "ZZANSWER");
    const run = await makeRun(w.olaf.id);
    const [event, gone, open] = [await makeEvent(personalId, "Doctor"), await makeEvent(sharedId, "Gone", new Date()), await makeEvent(sharedId, "Shift")];
    const record = await makeRecord({});
    const attach = (field: string, primitiveId: string) => ask(w.tarek, "POST", `/instances/${record.id}/attach`, { field, primitiveId });
    for (const [field, id] of [["formSubmissionId", answer.id], ["processInstanceId", run.id], ["calendarEventIds", event.id], ["calendarEventIds", gone.id]] as const) {
      const refused = await attach(field, id);
      expect(refused, field).toMatchObject({ status: 400, error: { code: "INSTANCE_POINTER_INVALID" } });
      expect(refused.error).toEqual((await attach(field, "missing")).error);
    }
    expect(await prisma.appInstanceRecord.findUniqueOrThrow({ where: { id: record.id } })).toMatchObject({ formSubmissionId: null, processInstanceId: null, calendarEventIds: [] });
    expect(await attach("calendarEventIds", open.id)).toMatchObject({ status: 200, data: { calendarEventIds: [open.id] } });
  });

  it("deleted with its things, leaves the answer to somebody else's form", async () => {
    const own = await makeAnswer((await makeForm(w.tarek.id, "Mine")).id, w.olaf.id, "mine");
    const foreign = await makeAnswer(formId, w.tarek.id, "foreign");
    const run = await makeRun(w.olaf.id);
    const [first, second] = [await makeRecord({ formSubmissionId: own.id }), await makeRecord({ formSubmissionId: foreign.id, processInstanceId: run.id })];
    const kept = [{ kind: "FORM_SUBMISSION", id: foreign.id }, { kind: "PROCESS_INSTANCE", id: run.id }];
    expect((await ask(w.tarek, "GET", `/instances/${second.id}/deletion-preview?cascadePrimitives=all`)).data).toMatchObject({ deleted: [], kept });
    expect(await tool(w.tarek, "delete_app_instance", { instanceId: second.id, cascadePrimitives: "all", dryRun: true })).toMatchObject({ deleted: [], kept });
    expect(await prisma.appInstanceRecord.count({ where: { appId, deletedAt: null } })).toBe(2);

    expect((await ask(w.tarek, "DELETE", `/instances/${second.id}?cascadePrimitives=all`)).data).toMatchObject({ deletedPrimitives: [], keptPrimitives: kept });
    expect((await ask(w.tarek, "DELETE", `/instances/${first.id}?cascadePrimitives=all`)).data).toMatchObject({ deletedPrimitives: [{ kind: "FORM_SUBMISSION", id: own.id }] });
    expect((await prisma.formSubmission.findMany({ where: { id: { in: [own.id, foreign.id] } } })).map((row) => row.id)).toEqual([foreign.id]);
  });
});

describe("a copy of an app", () => {
  it("leaves out what is closed and every step the person may not save, and names it", async () => {
    await setRights(w.tarek, { create_projects: false }, MEMBER);
    const calendar = await addPart("SUB_CALENDAR", personalId, "Doctor");
    const wire = (over: object) =>
      prisma.appWire.create({ data: { appId, sourceEvent: "task.created", targetAction: "notification.send", ...over } });
    const [open, hanging, notAllowed] = [await wire({}), await wire({ sourceComponentId: calendar.id }), await wire({ targetAction: "project.create_from_template" })];
    const { data } = await ask(w.tarek, "POST", "/duplicate", {});
    expect(data).toMatchObject({
      leftOut: {
        components: [{ id: calendar.id, kind: "SUB_CALENDAR" }],
        wires: [{ id: hanging.id, reason: "This belongs to something you cannot open" }, { id: notAllowed.id, reason: expect.any(String) }],
      },
    });
    const copy = await prisma.app.findUniqueOrThrow({ where: { id: (data as { id: string }).id }, include: { components: true, wires: true } });
    expect(copy.components).toEqual([]);
    expect(copy.wires).toMatchObject([{ targetAction: open.targetAction, savedById: w.tarek.id }]);
  });
});

describe("the steps of an app", () => {
  type Step = { id: string; savedByName?: string | null; stopped?: string };
  const steps = async (person: { id: string }) => ((await ask(person, "GET", "")).data as { wires: Step[] }).wires;
  const step = (over: object) =>
    prisma.appWire.create({ data: { appId, sourceEvent: "task.created", targetAction: "notification.send", savedById: w.tarek.id, ...over } });

  it("name who saved them last, and why they do not run", async () => {
    await setRights(w.tarek, { create_projects: false, edit_tasks: "own" }, MEMBER);
    await prisma.user.update({ where: { id: w.tarek.id }, data: { name: "Tarek" } });
    const runs = await step({});
    // Whether a step reaches a task depends on the task, so that is no reason beforehand.
    const onTask = await step({ targetAction: "task.set_priority", actionConfig: { priority: "HIGH" } });
    const noRight = await step({ targetAction: "project.create_from_template" });
    const off = await step({ targetAction: "project.create_from_template", enabled: false });
    const old = await step({ savedById: null });
    const byId = new Map((await steps(w.olaf)).map((wire) => [wire.id, wire]));
    expect(byId.get(runs.id)).toMatchObject({ savedByName: "Tarek" });
    expect(byId.get(old.id)).toMatchObject({ savedByName: null });
    for (const { id } of [runs, onTask, off, old]) expect(byId.get(id)).not.toHaveProperty("stopped");
    expect(byId.get(noRight.id)).toMatchObject({ stopped: "The person who last changed this step does not hold create projects" });

    await prisma.workspaceMember.updateMany({ where: { userId: w.tarek.id }, data: { isActive: false } });
    expect((await steps(w.olaf)).find((wire) => wire.id === runs.id)).toMatchObject({
      stopped: "The person who last changed this step is not an active member of this workspace",
    });
  });

  it("say so only to whoever may change them", async () => {
    await setRights(w.tarek, { create_projects: false }, MEMBER);
    await step({ targetAction: "project.create_from_template" });
    const [seen] = await steps(w.gina);
    expect(seen).not.toHaveProperty("stopped");
    expect(seen).not.toHaveProperty("savedByName");
  });
});

describe("the list of permissions and the preview of steps", () => {
  const paths = ["/permissions", "/wires/dispatch-preview?sourceEvent=task.created"];
  it.each(paths)("%s is for editors; a closed or deleted app is missing", async (path) => {
    expect(await ask(w.tarek, "GET", path)).toMatchObject({ status: 200 });
    await prisma.app.update({ where: { id: appId }, data: { editScope: "CREATOR_ONLY" } });
    expect(await ask(w.tarek, "GET", path)).toMatchObject({ status: 403, error: { message: "You don't have permission to edit this app" } });
    expect(await ask(w.gina, "GET", path)).toMatchObject({ status: 403 });
    await prisma.app.update({ where: { id: appId }, data: { useScope: "MEMBERS" } });
    expect(await ask(w.gina, "GET", path)).toMatchObject({ status: 404, error: { message: "App not found" } });
    await prisma.app.update({ where: { id: appId }, data: { deletedAt: new Date() } });
    expect(await ask(w.olaf, "GET", path)).toMatchObject({ status: 404 });
  });
});
