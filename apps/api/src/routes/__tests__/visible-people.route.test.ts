/**
 * Spec 086 US4, scenario 2: a guest does not get the whole staff. Every request and assistant tool that lists people of
 * a workspace or company is asked by a guest and by a member. The guest reads of themselves, the owner, the
 * administrator and the colleague in their project, and no address but their own; the member still reads of everybody.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import { getWorkspaceTools } from "../../services/mcp/tools/workspace.tools.js";
import { getTeamsTools } from "../../services/mcp/tools/teams.tools.js";
import type { ToolContext } from "../../services/mcp/tools/types.js";
import appsRoute from "../apps.route.js";
import companiesRoute from "../companies.route.js";
import optionSourcesRoute from "../option-sources.route.js";
import projectsRoute from "../projects.route.js";
import spacesRoute from "../spaces.route.js";
import teamsRoute from "../teams.route.js";
import workspacesRoute from "../workspaces.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildAuthzApp(
    [permissionPlugin, workspacesRoute, companiesRoute, teamsRoute, projectsRoute, spacesRoute, appsRoute, optionSourcesRoute],
    { withAdminAuth: true },
  );
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

let w: AccessWorld;
let people: Record<"olaf" | "ada" | "kim" | "sven" | "mia" | "gina" | "pia", string>;
let ids: { company: string; project: string; team: string; space: string; app: string; source: string };

beforeEach(async () => {
  w = await accessWorld();
  const { workspaceId, owner } = w;
  people = {
    olaf: owner,
    ada: await w.person("Ada", { type: "ADMIN" }),
    kim: await w.person("Kim", { view: "own" }),
    sven: await w.person("Sven", { view: "workspace" }),
    mia: await w.person("Mia", { view: "workspace" }),
    gina: await w.person("Gina", { type: "GUEST", view: "own" }),
    pia: await w.person("Pia", { view: "own" }),
  };
  // Every right, so that no list is refused for another reason. The type GUEST alone must keep the staff back.
  const rights = BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities;
  await prisma.workspaceRole.updateMany({ where: { workspaceId }, data: { capabilities: { ...rights, view_projects: "own" } } });
  await prisma.workspaceRole.updateMany({
    where: { members: { some: { userId: people.mia } } },
    data: { capabilities: { ...rights, view_projects: "workspace" } },
  });
  const project = await w.project([people.gina, people.kim, people.pia]);
  await w.project([people.sven]);
  // Pia has not answered her invitation yet.
  await prisma.workspaceMember.updateMany({ where: { userId: people.pia }, data: { inviteTokenHash: `hash-${people.pia}`, invitedAt: new Date() } });

  const { companyId: company } = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const everybody = Object.values(people);
  await prisma.companyMember.createMany({
    data: everybody.map((userId) => ({ companyId: company, userId, role: userId === owner ? ("OWNER" as const) : ("MEMBER" as const) })),
  });
  // A personal workspace of her own does not make her one of the staff.
  await prisma.workspace.create({
    data: { name: "Gina's own", slug: `gina-${company}`, companyId: company, isPersonal: true, members: { create: { userId: people.gina, role: "OWNER" } } },
  });
  const team = await w.team(everybody);
  await prisma.team.update({ where: { id: team }, data: { leadId: people.sven } });
  const table = await prisma.baseTable.create({ data: { workspaceId, name: "Entries", createdById: owner } });
  const space = await prisma.space.create({ data: { workspaceId, tableId: table.id, name: "Deck", slug: `deck-${company}`, createdById: owner } });
  await prisma.spaceRole.createMany({ data: everybody.map((subjectId) => ({ spaceId: space.id, subjectType: "user", subjectId, role: "viewer" })) });
  const appRow = await prisma.app.create({ data: { workspaceId, name: "Desk", slug: `desk-${company}`, color: "#000000", createdById: owner, useScope: "MEMBERS" } });
  await prisma.appPermission.createMany({ data: everybody.map((userId) => ({ appId: appRow.id, userId, level: "USE" as const, grantedById: owner })) });
  const source = await prisma.optionSource.create({ data: { workspaceId, name: "People", type: "entity_list", entityType: "members", createdById: owner } });
  const holders = await w.role("own", { name: "Holders" });
  await prisma.workspaceRoleMember.createMany({ data: everybody.map((userId) => ({ workspaceId, roleId: holders, userId })) });
  ids = { company, project, team, space: space.id, app: appRow.id, source: source.id };
});

async function get(viewer: string, url: string): Promise<string> {
  setActingUser({ id: viewer });
  const res = await app.inject({ method: "GET", url });
  if (res.statusCode !== 200) throw new Error(`${url}: ${res.statusCode} ${res.body}`);
  return res.body;
}
async function tool(viewer: string, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const found = [...getWorkspaceTools(), ...getTeamsTools()].find((one) => one.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  const connection = { userId: viewer, workspaceId: w.workspaceId } as ToolContext["connection"];
  return JSON.stringify(await found.handler(args, { prisma, connection } as ToolContext));
}

const lists: Record<string, (viewer: string) => Promise<string>> = {
  "members of the workspace": (viewer) => get(viewer, `/workspaces/${w.workspaceId}/members`),
  "members of the company": (viewer) => get(viewer, `/companies/${ids.company}/members`),
  "teams with their leads": (viewer) => get(viewer, `/workspaces/${w.workspaceId}/teams`),
  "a team": (viewer) => get(viewer, `/teams/${ids.team}`),
  "figures of a team": (viewer) => get(viewer, `/teams/${ids.team}/dashboard`),
  "analysis of a team": (viewer) => get(viewer, `/teams/${ids.team}/analytics`),
  "members of a project": (viewer) => get(viewer, `/projects/${ids.project}/members`),
  "roles in a space": (viewer) => get(viewer, `/spaces/${ids.space}/roles`),
  "members of a space": (viewer) => get(viewer, `/spaces/${ids.space}/members`),
  "choices of a form": (viewer) => get(viewer, `/option-sources/${ids.source}/resolve`),
  "tool list_workspace_members": (viewer) => tool(viewer, "list_workspace_members"),
  "tool list_workspace_roles": (viewer) => tool(viewer, "list_workspace_roles"),
  "tool list_teams": (viewer) => tool(viewer, "list_teams"),
  "tool get_team": (viewer) => tool(viewer, "get_team", { teamId: ids.team }),
};

const named = (body: string) => Object.entries(people).filter(([, id]) => body.includes(id)).map(([name]) => name);

describe.each(Object.keys(lists))("%s", (name) => {
  const list = (viewer: string) => {
    const one = lists[name];
    if (!one) throw new Error(name);
    return one(viewer);
  };

  it("a guest reads neither of the staff nor of open invitations, and no address but their own", async () => {
    const body = await list(people.gina);
    expect(named(body).filter((person) => ["sven", "mia", "pia"].includes(person))).toEqual([]);
    expect(body).not.toMatch(/Sven|Mia|Pia/);
    expect((body.match(/[a-z0-9.-]+@test\.local/gi) ?? []).filter((address) => !address.startsWith("Gina-"))).toEqual([]);
  });

  it("a member reads what they read before", async () => {
    expect(await list(people.mia)).toMatch(/Sven|Pia/);
  });
});

it("who has an own right in an app is read only by people who may edit it (spec 088)", async () => {
  const url = `/apps/${ids.app}/permissions`;
  for (const viewer of [people.gina, people.mia]) await expect(get(viewer, url)).rejects.toThrow("403");
  expect(named(await get(people.olaf, url))).toContain("sven");
});

it("the guest does read of themselves, whom to ask, and the colleagues in their projects", async () => {
  for (const name of ["members of the workspace", "tool list_workspace_members", "a team", "choices of a form"]) {
    expect(named(await lists[name]!(people.gina)).sort()).toEqual(["ada", "gina", "kim", "olaf"]);
  }
  const body = await get(people.gina, `/workspaces/${w.workspaceId}/members`);
  expect(body).toMatch(/"email":"Gina-/);
});

it("somebody without a name is Somebody for a guest, and their address for a member", async () => {
  await prisma.user.update({ where: { id: people.kim }, data: { name: null } });
  const label = async (viewer: string) => {
    const { data }: { data: { value: string; label: string }[] } = JSON.parse(await get(viewer, `/option-sources/${ids.source}/resolve`));
    return data.find(({ value }) => value === people.kim)?.label;
  };
  expect(await label(people.gina)).toBe("Somebody");
  expect(await label(people.mia)).toMatch(/^Kim-.*@test\.local$/);
});

describe("a member whose role does not include \"View Members\" (spec 088)", () => {
  let nora: string;
  beforeEach(async () => {
    nora = await w.person("Nora", { view: "workspace" });
    await prisma.workspaceRole.updateMany({
      where: { members: { some: { userId: nora } } },
      data: { capabilities: { ...BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities, view_members: "none" } },
    });
    await prisma.user.updateMany({ where: { id: { in: [people.sven, nora] } }, data: { phone: "+15550100" } });
  });

  type Row = { userId: string; role: string | null; roleId?: string; user: { name: string; email: string; phone: string | null } };

  it("reads the names of all, whom to ask, and everything only of themselves", async () => {
    const body = await get(nora, `/workspaces/${w.workspaceId}/members`);
    const rows = (JSON.parse(body) as { data: Row[] }).data;
    expect(rows.map((row) => row.user.name).sort()).toEqual(["Ada", "Gina", "Kim", "Mia", "Nora", "Olaf", "Sven"]);
    const of = (id: string) => rows.find((row) => row.userId === id);
    expect(of(nora)).toMatchObject({ role: "MEMBER", roleId: expect.any(String), user: { email: expect.stringMatching(/^Nora-/), phone: "+15550100" } });
    expect(of(people.olaf)).toMatchObject({ role: "OWNER" });
    expect(of(people.ada)).toMatchObject({ role: "ADMIN" });
    expect(Object.keys(of(people.sven)!).sort()).toEqual(["id", "isActive", "role", "status", "user", "userId"]);
    expect(of(people.sven)).toMatchObject({ role: null, user: { email: "", phone: null } });
    expect((body.match(/[a-z0-9.-]+@test\.local/gi) ?? []).filter((address) => !address.startsWith("Nora-"))).toEqual([]);
  });

  it("gets the same from the assistant", async () => {
    const answer = JSON.parse(await tool(nora, "list_workspace_members")) as { items?: unknown[]; members?: unknown[] };
    const rows = (answer.members ?? answer.items ?? []) as { userId: string; role: string | null; joinedAt: string | null }[];
    expect(rows.map((row) => row.userId).sort()).toEqual([...Object.entries(people).filter(([name]) => name !== "pia").map(([, id]) => id), nora].sort());
    expect(rows.find((row) => row.userId === people.sven)).toMatchObject({ role: null, joinedAt: null });
    expect(rows.find((row) => row.userId === people.olaf)).toMatchObject({ role: "OWNER" });
    expect(rows.find((row) => row.userId === nora)).toMatchObject({ role: "MEMBER", joinedAt: expect.any(String) });
  });

  it("finds no address in any other list either", async () => {
    for (const [name, list] of Object.entries(lists)) {
      if (name === "members of the company" || name === "members of a project") continue;
      const body = await list(nora);
      expect((body.match(/[a-z0-9.-]+@test\.local/gi) ?? []).filter((address) => !address.startsWith("Nora-")), name).toEqual([]);
    }
  });
});
