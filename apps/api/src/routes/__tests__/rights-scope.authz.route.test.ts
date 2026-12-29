/**
 * The scope of a right counts (spec 081, second walk): "own" reaches what its
 * holder made, "team" what a teammate made, "workspace" everything. Before,
 * any scope but "none" was taken for yes, so a member whose role says "manage
 * own work only" could change other people's forms, processes, reports and
 * routines, also through an assistant.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import formsRoute from "../forms.route.js";
import processChecklistsRoute from "../process-checklists.route.js";
import formProcessRoute from "../form-process.route.js";
import reportsRoute from "../reports.route.js";
import routinesRoute from "../routines.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { missingToolRight } from "../../services/mcp/tool-rights.js";
import { getFormProcessTools } from "../../services/mcp/tools/form-process.tools.js";
import { stubToolContext } from "../../services/mcp/tool-registry.js";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { buildAuthzApp, expectForbidden, seedTwoWorkspaces, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, formsRoute, formProcessRoute, processChecklistsRoute, reportsRoute, routinesRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

type Things = { formId: string; submissionId: string; templateId: string; reportId: string; routineId: string };

let world: TwoWorkspaceWorld;
let colleague: UserRow;

async function addPlainMember(label: string): Promise<UserRow> {
  const role = await prisma.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId: world.a.workspace.id, userId: world.a.member.id } },
    select: { roleId: true },
  });
  const s = sfx();
  const user = await prisma.user.create({ data: { clerkId: `c_${label}_${s}`, email: `${label}-${s}@test.local`, name: label } });
  await prisma.workspaceMember.create({
    data: { workspaceId: world.a.workspace.id, userId: user.id, role: "MEMBER", isActive: true, roleId: role.roleId },
  });
  return user;
}

/** A form with an entry, a process, a report and a routine, all made by `maker`. */
async function madeBy(maker: UserRow): Promise<Things> {
  const workspaceId = world.a.workspace.id;
  const s = sfx();
  const table = await prisma.baseTable.create({ data: { workspaceId, name: `Table ${s}`, createdById: maker.id } });
  const form = await prisma.form.create({
    data: {
      workspaceId, slug: `form-${s}`, name: `Form ${s}`, tableId: table.id, status: "draft",
      fields: json([{ key: "title", type: "text", label: "Title", required: false }]),
      fieldMappings: json([]), layout: json([]), settings: json({}), createdById: maker.id,
    },
  });
  const submission = await prisma.formSubmission.create({
    data: { formId: form.id, submitterId: maker.id, values: json({ title: "x" }), targetType: "base_table", targetId: table.id, status: "pending" },
  });
  const template = await prisma.formProcessTemplate.create({
    data: {
      workspaceId, name: `Process ${s}`, triggerFormId: form.id, triggerFormRef: "start", masterTableId: table.id,
      nodes: json([{ ref: "start", formId: form.id, label: "Start", ownerResolver: { type: "user", userId: maker.id } }]),
      edges: json([]), createdById: maker.id,
    },
  });
  const report = await prisma.report.create({ data: { workspaceId, name: `Report ${s}`, createdById: maker.id } });
  const routine = await prisma.routine.create({
    data: { workspaceId, name: `Routine ${s}`, frequency: "DAILY", startDate: new Date(), creatorId: maker.id },
  });
  return { formId: form.id, submissionId: submission.id, templateId: template.id, reportId: report.id, routineId: routine.id };
}

const WRITES: Array<{ name: string; method: "PATCH" | "GET"; url: (t: Things) => string; payload?: Record<string, unknown> }> = [
  { name: "change a form", method: "PATCH", url: (t) => `/forms/${t.formId}`, payload: { description: "changed" } },
  { name: "read a form's entries", method: "GET", url: (t) => `/forms/${t.formId}/submissions` },
  { name: "change an entry", method: "PATCH", url: (t) => `/submissions/${t.submissionId}/values`, payload: { values: { title: "y" } } },
  { name: "change a process", method: "PATCH", url: (t) => `/form-process-templates/${t.templateId}/nodes/start`, payload: { description: "changed" } },
  { name: "change a report", method: "PATCH", url: (t) => `/reports/${t.reportId}`, payload: { name: "Changed" } },
  { name: "change a routine", method: "PATCH", url: (t) => `/routines/${t.routineId}`, payload: { name: "Changed" } },
];

async function call(actor: UserRow, w: (typeof WRITES)[number], t: Things) {
  setActingUser(actor);
  return app.inject({ method: w.method, url: w.url(t), ...(w.payload ? { payload: w.payload } : {}) });
}

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  colleague = await addPlainMember("colleague");
});

describe("a right of scope own", () => {
  it.each(WRITES.map((w) => [w.name, w] as const))("%s: allowed on one's own, refused on a colleague's and nothing changes", async (_n, w) => {
    const mine = await madeBy(world.a.member);
    const theirs = await madeBy(colleague);

    const own = await call(world.a.member, w, mine);
    expect(own.statusCode, own.body).toBeLessThan(300);

    const before = await prisma.form.findUniqueOrThrow({ where: { id: theirs.formId } });
    expectForbidden(await call(world.a.member, w, theirs));
    expect(await prisma.form.findUniqueOrThrow({ where: { id: theirs.formId } })).toEqual(before);
  });

  it.each(WRITES.map((w) => [w.name, w] as const))("%s: the workspace's owner still may on anybody's", async (_n, w) => {
    const theirs = await madeBy(colleague);
    const res = await call(world.a.owner, w, theirs);
    expect(res.statusCode, res.body).toBeLessThan(300);
  });

  it("reading and starting stay open to every member who may read or start", async () => {
    const theirs = await madeBy(colleague);
    setActingUser(world.a.member);
    for (const url of [`/forms/${theirs.formId}`, `/reports/${theirs.reportId}`, `/routines/${theirs.routineId}`, `/form-process-templates/${theirs.templateId}`]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
    }
  });
});

describe("a right of scope team", () => {
  async function teamRole(): Promise<void> {
    const role = await prisma.workspaceRole.create({
      data: {
        workspaceId: world.a.workspace.id, name: `Lead ${sfx()}`,
        capabilities: json({ view_forms: "workspace", edit_forms: "team", manage_form_submissions: "team", view_reports: "workspace", manage_reports: "team" }),
      },
    });
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: world.a.workspace.id, userId: world.a.member.id } },
      data: { roleId: role.id },
    });
  }

  it("reaches what a teammate made, not what somebody outside the team made", async () => {
    await teamRole();
    const team = await prisma.team.create({ data: { workspaceId: world.a.workspace.id, name: `Team ${sfx()}` } });
    await prisma.teamMember.createMany({ data: [{ teamId: team.id, userId: world.a.member.id }, { teamId: team.id, userId: colleague.id }] });
    const stranger = await addPlainMember("stranger");
    const mate = await madeBy(colleague);
    const other = await madeBy(stranger);

    for (const w of WRITES.filter((x) => /form|entr|report/.test(x.name))) {
      expect((await call(world.a.member, w, mate)).statusCode, w.name).toBeLessThan(300);
      expectForbidden(await call(world.a.member, w, other));
    }
  });

  it("report templates are everybody's, so changing them needs the right to manage all reports", async () => {
    const workspaceId = world.a.workspace.id;
    const remove = async (maker: UserRow) => {
      const { id } = await prisma.reportTemplate.create({ data: { workspaceId, name: "Template", widgetConfigs: json([]), createdById: maker.id } });
      const res = await app.inject({ method: "DELETE", url: `/workspaces/${workspaceId}/report-templates/${id}` });
      return { status: res.statusCode, left: await prisma.reportTemplate.count({ where: { id } }) };
    };
    await teamRole();
    setActingUser(world.a.member);
    expect(await remove(world.a.member)).toEqual({ status: 403, left: 1 });
    const all = await prisma.workspaceRole.create({
      data: { workspaceId, name: `Reports ${sfx()}`, capabilities: json({ view_reports: "workspace", manage_reports: "workspace" }) },
    });
    await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId, userId: world.a.member.id } }, data: { roleId: all.id } });
    expect(await remove(colleague)).toEqual({ status: 200, left: 0 });
  });
});

describe("runs belong to somebody too (spec 088)", () => {
  async function become(role: "TEAM_LEADER" | "SUPERVISOR"): Promise<void> {
    const { id } = await prisma.workspaceRole.findUniqueOrThrow({
      where: { workspaceId_name: { workspaceId: world.a.workspace.id, name: BUILT_IN_ROLE_DEFAULTS[role].name } },
    });
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: world.a.workspace.id, userId: world.a.member.id } },
      data: { roleId: id },
    });
  }

  async function runOf(templateId: string, starter: UserRow): Promise<string> {
    const { masterTableId } = await prisma.formProcessTemplate.findUniqueOrThrow({ where: { id: templateId } });
    const record = await prisma.baseRecord.create({ data: { tableId: masterTableId, createdById: starter.id, values: json({}) } });
    const run = await prisma.formProcessInstance.create({
      data: {
        templateId, workspaceId: world.a.workspace.id, masterRecordId: record.id, triggeredById: starter.id, status: "ACTIVE",
        activeNodeRefs: json(["start"]), completedNodes: json([]), transitionLog: json([]),
        nodeStates: json([{ ref: "start", status: "active", assigneeId: starter.id, currentRevision: 0, submissions: [] }]),
      },
    });
    return run.id;
  }

  const statusOf = async (id: string) => (await prisma.formProcessInstance.findUniqueOrThrow({ where: { id } })).status;
  const cancel = (id: string) => app.inject({ method: "POST", url: `/form-process-instances/${id}/cancel` });

  async function runs() {
    const team = await prisma.team.create({ data: { workspaceId: world.a.workspace.id, name: `Team ${sfx()}` } });
    await prisma.teamMember.createMany({ data: [world.a.member, colleague].map(({ id }) => ({ teamId: team.id, userId: id })) });
    const outsider = await addPlainMember("outsider");
    const [ofMate, ofOutsider] = [await madeBy(colleague), await madeBy(outsider)];
    return {
      outside: await runOf(ofOutsider.templateId, outsider),
      startedByMate: await runOf(ofOutsider.templateId, colleague),
      processOfMate: await runOf(ofMate.templateId, outsider),
    };
  }

  it("a team leader cancels a run that a teammate started or whose process a teammate made, no other", async () => {
    await become("TEAM_LEADER");
    const { outside, startedByMate, processOfMate } = await runs();
    setActingUser(world.a.member);
    expectForbidden(await cancel(outside));
    expect(await statusOf(outside)).toBe("ACTIVE");
    for (const id of [startedByMate, processOfMate]) {
      const res = await cancel(id);
      expect(res.statusCode, res.body).toBe(200);
      expect(await statusOf(id)).toBe("CANCELLED");
    }
  });

  it("a supervisor goes on cancelling every run; a member none", async () => {
    const { outside, startedByMate } = await runs();
    setActingUser(world.a.member);
    expectForbidden(await cancel(startedByMate));
    await become("SUPERVISOR");
    expect((await cancel(outside)).statusCode).toBe(200);
  });

  it("the assistant's two ways to cancel ask the same", async () => {
    await become("TEAM_LEADER");
    const { outside, startedByMate, processOfMate } = await runs();
    const stub = stubToolContext();
    const ctx = { ...stub, prisma, connection: { ...stub.connection, userId: world.a.member.id, workspaceId: world.a.workspace.id } };
    const tool = (name: string) => getFormProcessTools().find((t) => t.name === name)!;
    const ways = [
      (id: string) => tool("cancel_form_process_instance").handler({ instance_id: id }, ctx),
      (id: string) => tool("transition_form_process_instance").handler({ instance_id: id, node_ref: "start", action: "cancel" }, ctx),
    ];
    for (const [way, open] of [[ways[0]!, startedByMate], [ways[1]!, processOfMate]] as const) {
      await expect(way(outside)).rejects.toThrow(/your team/);
      expect(await statusOf(outside)).toBe("ACTIVE");
      await way(open);
      expect(await statusOf(open)).toBe("CANCELLED");
    }
  });

  // The service still asks for an admin by type, so the reach shows on an admin whose role is narrower.
  it("changing and deleting a checklist asks \"Edit Processes\" and \"Delete Processes\" for its maker", async () => {
    const checklist = await prisma.processChecklistTemplate.create({ data: { workspaceId: world.a.workspace.id, name: "Checklist", createdById: colleague.id } });
    const role = async (edit: string, del: string) => {
      const { id } = await prisma.workspaceRole.create({
        data: { workspaceId: world.a.workspace.id, name: `Role ${sfx()}`, capabilities: { view_processes: "workspace", edit_processes: edit, delete_processes: del } },
      });
      await prisma.workspaceMember.updateMany({ where: { workspaceId: world.a.workspace.id, userId: world.a.member.id }, data: { role: "ADMIN", roleId: id } });
    };
    const url = `/process-checklists/${checklist.id}`;
    const patch = () => app.inject({ method: "PATCH", url, payload: { name: "Changed" } });
    const remove = () => app.inject({ method: "DELETE", url });

    setActingUser(world.a.member);
    await role("own", "workspace");
    expectForbidden(await patch());
    await role("workspace", "own");
    expect((await patch()).statusCode).toBe(200);
    expectForbidden(await remove());
    await role("none", "workspace");
    expect((await remove()).statusCode).toBe(204);
  });

  it("a member starts, skips and deletes no run of a colleague's routine, and does so for their own", async () => {
    const [mine, theirs] = [await madeBy(world.a.member), await madeBy(colleague)];
    for (const { routineId } of [mine, theirs]) await prisma.routineTask.create({ data: { routineId, title: "Step", sortOrder: 0 } });
    const run = await prisma.routineRun.create({ data: { routineId: theirs.routineId, scheduledAt: new Date(), status: "IN_PROGRESS" } });

    setActingUser(world.a.member);
    expectForbidden(await app.inject({ method: "POST", url: `/routines/${theirs.routineId}/runs` }));
    expectForbidden(await app.inject({ method: "POST", url: `/routines/${theirs.routineId}/runs/${run.id}/skip` }));
    expectForbidden(await app.inject({ method: "DELETE", url: `/routines/${theirs.routineId}/runs/${run.id}` }));
    expect(await prisma.routineRun.findMany({ where: { routineId: theirs.routineId } })).toEqual([run]);

    const started = await app.inject({ method: "POST", url: `/routines/${mine.routineId}/runs` });
    expect(started.statusCode, started.body).toBe(201);
    const { id } = (started.json() as { data: { id: string } }).data;
    expect((await app.inject({ method: "POST", url: `/routines/${mine.routineId}/runs/${id}/skip` })).statusCode).toBe(200);
  });
});

describe("the assistant asks the same", () => {
  const person = () => ({ userId: world.a.member.id, workspaceId: world.a.workspace.id });

  it("names the right a member lacks for a colleague's things, and none for their own", async () => {
    const mine = await madeBy(world.a.member);
    const theirs = await madeBy(colleague);
    const cases: Array<[string, (t: Things) => Record<string, unknown>, string]> = [
      ["forms_update_metadata", (t) => ({ form_id: t.formId, name: "x" }), "edit_forms"],
      ["forms_delete", (t) => ({ form_id: t.formId }), "delete_forms"],
      ["submissions_get", (t) => ({ submission_id: t.submissionId }), "manage_form_submissions"],
      ["add_form_process_node", (t) => ({ template_id: t.templateId }), "edit_processes"],
      ["update_report", (t) => ({ reportId: t.reportId }), "manage_reports"],
      ["update_routine", (t) => ({ routineId: t.routineId }), "manage_routines"],
    ];
    for (const [tool, args, capability] of cases) {
      expect(await missingToolRight(prisma, person(), tool, args(theirs)), tool).toBe(capability);
      expect(await missingToolRight(prisma, person(), tool, args(mine)), tool).toBeNull();
    }
  });

  it("names a right the role lacks altogether, also for something new", async () => {
    expect(await missingToolRight(prisma, person(), "forms_create", { name: "x" })).toBe("create_forms");
    expect(await missingToolRight(prisma, { userId: world.a.owner.id, workspaceId: world.a.workspace.id }, "forms_create", {})).toBeNull();
  });
});
