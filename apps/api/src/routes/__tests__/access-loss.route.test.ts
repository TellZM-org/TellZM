/**
 * Spec 086 FR-012 to FR-014: a request that closes projects to somebody answers 409 with the overview and changes
 * nothing, until it is sent again with the number of that overview. Every request of contracts/api.md is here.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AccessLoss } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { getProjectAccess } from "../../services/project-access/index.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import permissionsRoute from "../permissions.route.js";
import projectsRoute from "../projects.route.js";
import rolesRoute from "../roles.route.js";
import teamsRoute from "../teams.route.js";
import { buildAuthzApp, setActingAuthKind, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld } from "./closed-project-world.js";

let app: FastifyInstance;
let w: ClosedProjectWorld;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, rolesRoute, teamsRoute, projectsRoute, permissionsRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  w = await closedProjectWorld();
  await prisma.workspaceRole.create({ data: { workspaceId: w.workspaceId, name: "Member", isBuiltIn: true, capabilities: { view_projects: "own" } } });
  setActingUser(w.olaf);
  setActingAuthKind("clerk");
});

type Change = { method: "PATCH" | "DELETE" | "POST"; url: string; body?: Record<string, unknown> };
type Case = { what: string; prepare: () => Promise<{ change: Change; loses: { id: string }[] }>; audit: string };

const ws = () => `/workspaces/${w.workspaceId}`;
const memberId = async (userId: string) =>
  (await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: w.workspaceId, userId } })).id;
const newRole = async (view: string, name = `R ${view}`) =>
  (await prisma.workspaceRole.create({ data: { workspaceId: w.workspaceId, name, capabilities: { view_projects: view } } })).id;

const CASES: Case[] = [
  {
    what: "the setting of a role",
    prepare: async () => ({ change: { method: "PATCH", url: `${ws()}/roles/${w.tarek.roleId}`, body: { capabilities: { view_projects: "none" } } }, loses: [w.tarek] }),
    audit: "role_updated",
  },
  {
    what: "a role is deleted",
    prepare: async () => ({ change: { method: "DELETE", url: `${ws()}/roles/${w.tarek.roleId}` }, loses: [w.tarek] }),
    audit: "role_deleted",
  },
  {
    what: "the role of a person",
    prepare: async () => ({ change: { method: "PATCH", url: `${ws()}/members/${await memberId(w.tarek.id)}/role`, body: { roleId: await newRole("own") } }, loses: [w.tarek] }),
    audit: "role_assigned_to_member",
  },
  {
    what: "the role of a team",
    prepare: async () => {
      await prisma.team.update({ where: { id: w.teamId }, data: { roleId: await newRole("workspace") } });
      return { change: { method: "PATCH", url: `${ws()}/teams/${w.teamId}/role`, body: { roleId: null } }, loses: [w.lena, w.nils] };
    },
    audit: "role_assigned_to_team",
  },
  {
    what: "a team is deleted",
    prepare: async () => {
      const members = { create: [{ userId: w.lena.id }, { userId: w.nils.id }] };
      const team = await prisma.team.create({ data: { workspaceId: w.workspaceId, name: "Helpers", roleId: await newRole("workspace"), members } });
      return { change: { method: "DELETE", url: `/teams/${team.id}` }, loses: [w.lena, w.nils] };
    },
    audit: "team_deleted",
  },
  {
    what: "a person leaves a team",
    prepare: async () => {
      await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities: { view_projects: "team" } } });
      return { change: { method: "DELETE", url: `/teams/${w.teamId}/members/${w.lena.id}` }, loses: [w.lena] };
    },
    audit: "team_member_removed",
  },
  {
    what: "a person leaves a project",
    prepare: async () => {
      const member = await prisma.projectMember.findFirstOrThrow({ where: { projectId: w.a.projectId, userId: w.gina.id } });
      return { change: { method: "DELETE", url: `/projects/${w.a.projectId}/members/${member.id}` }, loses: [w.gina] };
    },
    audit: "project_member_removed",
  },
  {
    what: "a grant is taken back",
    prepare: async () => {
      const grant = await prisma.permission.create({
        data: { workspaceId: w.workspaceId, subjectType: "USER", subjectId: w.lena.id, resourceType: "PROJECT", resourceId: w.b.projectId, level: "VIEW", grantedBy: w.olaf.id },
      });
      return { change: { method: "DELETE", url: `${ws()}/permissions/${grant.id}` }, loses: [w.lena] };
    },
    audit: "REVOKE",
  },
];

const send = (change: Change, confirm?: string) =>
  app.inject({
    method: change.method,
    url: change.method === "DELETE" && confirm ? `${change.url}?confirmAccessLoss=${confirm}` : change.url,
    ...(change.method === "DELETE" ? {} : { payload: { ...change.body, ...(confirm ? { confirmAccessLoss: confirm } : {}) } }),
  });

const openTo = async () =>
  Object.fromEntries(
    await Promise.all(
      [w.olaf, w.lena, w.tarek, w.gina, w.nils].map(async ({ id }) => {
        const access = await getProjectAccess(prisma, id, w.workspaceId);
        return [id, access.all ? [w.a, w.b, w.c].map((p) => p.projectId).sort() : [...access.projectIds].sort()] as const;
      }),
    ),
  );

const audits = () => prisma.permissionAuditLog.findMany({ where: { workspaceId: w.workspaceId } });

describe("a change that closes projects", () => {
  it.each(CASES)("$what: asks first, then saves", async ({ prepare, audit }) => {
    const { change, loses } = await prepare();
    const before = await openTo();

    const asked = await send(change);
    expect(asked.statusCode, asked.body).toBe(409);
    const { code, details } = asked.json<{ error: { code: string; details: AccessLoss } }>().error;
    expect(code).toBe("ACCESS_LOSS");
    expect(details.people.map((person) => person.userId).sort()).toEqual(loses.map(({ id }) => id).sort());
    expect(await openTo()).toEqual(before);
    expect(await audits()).toEqual([]);

    const wrong = await send(change, "another-overview");
    expect(wrong.statusCode).toBe(409);
    expect(await openTo()).toEqual(before);

    const saved = await send(change, details.fingerprint);
    expect(saved.statusCode, saved.body).toBe(200);
    const after = await openTo();
    for (const person of details.people) {
      expect(before[person.userId]!.filter((id) => !after[person.userId]!.includes(id))).toEqual([...person.closes].sort());
    }
    const [entry, ...more] = await audits();
    expect(more).toEqual([]);
    expect(entry?.roleAction ?? entry?.action).toBe(audit);
    expect(entry?.after).toMatchObject({ closed: { people: loses.length } });
  });

  it("a change that closes nothing is saved at once", async () => {
    const res = await send({ method: "PATCH", url: `${ws()}/roles/${w.lena.roleId}`, body: { capabilities: { view_projects: "workspace" } } });
    expect(res.statusCode, res.body).toBe(200);
    expect((await audits()).map((entry) => entry.after)).toEqual([{ view_projects: "workspace" }]);
  });

  it("a role without a value for projects is stored as none", async () => {
    const res = await app.inject({ method: "POST", url: `${ws()}/roles`, payload: { name: "New", capabilities: { create_tasks: true } } });
    expect(res.statusCode, res.body).toBe(201);
    const { id } = res.json<{ data: { id: string } }>().data;
    expect((await prisma.workspaceRole.findUniqueOrThrow({ where: { id } })).capabilities).toEqual({ create_tasks: true, view_projects: "none" });
  });
});
