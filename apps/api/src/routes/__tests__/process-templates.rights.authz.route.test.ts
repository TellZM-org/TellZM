/**
 * Spec 081, proof walk: a member without the "manage processes" right could
 * change and unmark the owner's project process; the service only refused
 * guests. Now: the right, or a workspace admin, or a member of the process's
 * owner team. The single form and process-template answers name their maker,
 * so the screens can follow an "own" scope.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { BUILT_IN_ROLE_DEFAULTS, type Capabilities } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import processTemplatesRoute from "../process-templates.route.js";
import formsRoute from "../forms.route.js";
import formProcessRoute from "../form-process.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { buildAuthzApp, expectForbidden, seedTwoWorkspaces, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

let app: FastifyInstance;
let world: TwoWorkspaceWorld;
const sfx = (): string => Math.random().toString(36).slice(2, 9);

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, processTemplatesRoute, formsRoute, formProcessRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  world = await seedTwoWorkspaces();
});

async function projectProcess(ownerTeamMemberIds: string[] = []): Promise<string> {
  const s = sfx();
  const workspaceId = world.a.workspace.id;
  const project = await prisma.project.create({ data: { workspaceId, name: `Process ${s}`, slug: `process-${s}` } });
  const team = await prisma.team.create({ data: { workspaceId, name: `Team ${s}` } });
  await prisma.teamMember.createMany({ data: [world.a.owner.id, ...ownerTeamMemberIds].map((userId) => ({ teamId: team.id, userId })) });
  const t = await prisma.processTemplate.create({
    data: { workspaceId, projectId: project.id, ownerTeamId: team.id, responsibleUserId: world.a.owner.id },
  });
  return t.id;
}

describe("project processes: change and unmark", () => {
  it("a member outside the owner team, without the right, is refused; nothing changes", async () => {
    const id = await projectProcess();
    setActingUser(world.a.member);
    expectForbidden(await app.inject({ method: "PATCH", url: `/process-templates/${id}`, payload: { archivedAt: "2026-12-20T00:00:00.000Z" } }));
    expectForbidden(await app.inject({ method: "DELETE", url: `/process-templates/${id}` }));
    const row = await prisma.processTemplate.findUnique({ where: { id }, select: { archivedAt: true } });
    expect(row, "the process must still be there").not.toBeNull();
    expect(row?.archivedAt ?? null).toBeNull();
  });

  it("the owner may; so may a member of the process's owner team", async () => {
    const id = await projectProcess([world.a.member.id]);
    setActingUser(world.a.member);
    const asTeam = await app.inject({ method: "PATCH", url: `/process-templates/${id}`, payload: { archivedAt: "2026-12-20T00:00:00.000Z" } });
    expect(asTeam.statusCode, asTeam.body).toBe(200);
    setActingUser(world.a.owner);
    const asOwner = await app.inject({ method: "PATCH", url: `/process-templates/${id}`, payload: { archivedAt: null } });
    expect(asOwner.statusCode, asOwner.body).toBe(200);
    const del = await app.inject({ method: "DELETE", url: `/process-templates/${id}` });
    expect(del.statusCode, del.body).toBe(200);
  });
});

describe("the reach of the rights (spec 088)", () => {
  async function give(capabilities: Partial<Capabilities>): Promise<void> {
    const role = await prisma.workspaceRole.create({
      data: { workspaceId: world.a.workspace.id, name: `Role ${sfx()}`, capabilities: { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, ...capabilities } },
    });
    await prisma.workspaceMember.updateMany({ where: { workspaceId: world.a.workspace.id, userId: world.a.member.id }, data: { roleId: role.id } });
  }

  it("unmarking a process asks \"Delete Processes\" too", async () => {
    const id = await projectProcess([world.a.member.id]);
    await give({ delete_processes: "none" });
    setActingUser(world.a.member);
    const refused = await app.inject({ method: "DELETE", url: `/process-templates/${id}` });
    expectForbidden(refused);
    expect(refused.body).toContain("Your role does not include deleting processes");
    expect(await prisma.processTemplate.count({ where: { id } })).toBe(1);
    await give({ delete_processes: "own" });
    expect((await app.inject({ method: "DELETE", url: `/process-templates/${id}` })).statusCode).toBe(200);
  });

  it("\"Manage Processes: team\" reaches the processes a teammate is responsible for, no other", async () => {
    const id = await projectProcess();
    await give({ manage_processes: "team" });
    setActingUser(world.a.member);
    const change = () => app.inject({ method: "PATCH", url: `/process-templates/${id}`, payload: { slaHours: 5 } });
    const mayChange = async () => {
      const one = (await app.inject({ method: "GET", url: `/process-templates/${id}` })).json() as { data: { mayChange: boolean } };
      const all = (await app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/process-templates` })).json() as { data: { id: string; mayChange: boolean }[] };
      return [one.data.mayChange, all.data.find((t) => t.id === id)?.mayChange];
    };
    expectForbidden(await change());
    expect(await mayChange()).toEqual([false, false]);

    const team = await prisma.team.create({ data: { workspaceId: world.a.workspace.id, name: `Team ${sfx()}` } });
    await prisma.teamMember.createMany({ data: [world.a.owner.id, world.a.member.id].map((userId) => ({ teamId: team.id, userId })) });
    expect((await change()).statusCode).toBe(200);
    expect(await mayChange()).toEqual([true, true]);
  });
});

describe("the answers say whether the person may change a process", () => {
  it("mayChange: false for a member outside the owner team, true for the owner and for a team member", async () => {
    const outside = await projectProcess();
    const inTeam = await projectProcess([world.a.member.id]);
    const list = async () => {
      const res = await app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/process-templates` });
      expect(res.statusCode, res.body).toBe(200);
      const rows = (res.json() as { data: { id: string; mayChange: boolean }[] }).data;
      return new Map(rows.map((r) => [r.id, r.mayChange]));
    };
    const one = async (id: string) =>
      ((await app.inject({ method: "GET", url: `/process-templates/${id}` })).json() as { data: { mayChange: boolean } }).data.mayChange;

    setActingUser(world.a.member);
    const asMember = await list();
    expect(asMember.get(outside)).toBe(false);
    expect(asMember.get(inTeam)).toBe(true);
    expect(await one(outside)).toBe(false);
    expect(await one(inTeam)).toBe(true);

    setActingUser(world.a.owner);
    const asOwner = await list();
    expect(asOwner.get(outside)).toBe(true);
    expect(await one(outside)).toBe(true);
  });
});

describe("the maker is in the answer", () => {
  it("GET /forms/:formId and GET /form-process-templates/:templateId carry createdById", async () => {
    const s = sfx();
    const workspaceId = world.a.workspace.id;
    const table = await prisma.baseTable.create({ data: { workspaceId, name: `T ${s}`, createdById: world.a.member.id } });
    const form = await prisma.form.create({
      data: { workspaceId, slug: `f-${s}`, name: `F ${s}`, tableId: table.id, status: "draft", fields: [], fieldMappings: [], createdById: world.a.member.id },
    });
    const tpl = await prisma.formProcessTemplate.create({
      data: {
        workspaceId, name: `P ${s}`, triggerFormId: form.id, triggerFormRef: "start", masterTableId: table.id,
        nodes: [{ ref: "start", formId: form.id, label: "Start" }], edges: [], createdById: world.a.member.id,
      },
    });
    setActingUser(world.a.owner);
    const f = await app.inject({ method: "GET", url: `/forms/${form.id}` });
    expect(f.statusCode, f.body).toBe(200);
    expect(f.json().data.createdById).toBe(world.a.member.id);
    const t = await app.inject({ method: "GET", url: `/form-process-templates/${tpl.id}` });
    expect(t.statusCode, t.body).toBe(200);
    expect(t.json().data.createdById).toBe(world.a.member.id);
  });
});
