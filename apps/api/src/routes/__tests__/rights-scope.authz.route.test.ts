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
import formProcessRoute from "../form-process.route.js";
import reportsRoute from "../reports.route.js";
import routinesRoute from "../routines.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { missingToolRight } from "../../services/mcp/tool-rights.js";
import { buildAuthzApp, expectForbidden, seedTwoWorkspaces, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, formsRoute, formProcessRoute, reportsRoute, routinesRoute]);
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
