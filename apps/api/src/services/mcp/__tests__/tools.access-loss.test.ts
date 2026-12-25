/** Spec 086 T054: a tool that closes projects to people says so first, and changes nothing before the yes. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { getProjectAccess, openProjectIds } from "../../project-access/index.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { missingToolRight } from "../tool-rights.js";
import { stubToolContext } from "../tool-registry.js";
import { getProjectsTools } from "../tools/projects.tools.js";
import { getTeamsTools } from "../tools/teams.tools.js";
import { getWorkspaceTools } from "../tools/workspace.tools.js";

const tools = [...getProjectsTools(), ...getTeamsTools(), ...getWorkspaceTools()];
let w: AccessWorld;
beforeEach(async () => {
  w = await accessWorld();
});

type Answer = Record<string, unknown>;

async function call(name: string, args: Answer, workspaceId = w.workspaceId, userId = w.owner): Promise<Answer> {
  const tool = tools.find((one) => one.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  const stub = stubToolContext();
  const ctx = { ...stub, prisma, purpose: "change", connection: { ...stub.connection, userId, workspaceId } } as const;
  return (await tool.handler(args, ctx)) as Answer;
}

const sees = async (userId: string) => openProjectIds(prisma, await getProjectAccess(prisma, userId, w.workspaceId));

type Scene = { tool: string; args: Answer; loses: string; project: string; done: Answer };

const SCENES: Record<string, () => Promise<Scene>> = {
  remove_project_member: async () => {
    const lena = await w.person("Lena", { view: "own" });
    const project = await w.project([lena]);
    const member = await prisma.projectMember.findFirstOrThrow({ where: { projectId: project } });
    return { tool: "remove_project_member", args: { projectId: project, memberId: member.id }, loses: lena, project, done: { ok: true } };
  },
  remove_team_member: async () => {
    const [lena, mate] = [await w.person("Lena", { view: "team" }), await w.person("Mate", { view: "own" })];
    const teamId = await w.team([lena, mate]);
    return { tool: "remove_team_member", args: { teamId, userId: lena }, loses: lena, project: await w.project([mate]), done: { deleted: true } };
  },
  delete_team: async () => {
    const [lena, mate] = [await w.person("Lena", { view: "team" }), await w.person("Mate", { view: "own" })];
    const teamId = await w.team([lena, mate]);
    return { tool: "delete_team", args: { teamId }, loses: lena, project: await w.project([mate]), done: { deleted: true } };
  },
  delete_workspace_role: async () => {
    await w.role("own", { name: "Member", isBuiltIn: true });
    const lena = await w.person("Lena");
    const roleId = await w.role("workspace", { name: "Reader" });
    await prisma.workspaceMember.updateMany({ where: { userId: lena }, data: { roleId } });
    return { tool: "delete_workspace_role", args: { role_name: "Reader" }, loses: lena, project: await w.project(), done: { deleted: true, roleName: "Reader" } };
  },
};

describe("tools that can close projects", () => {
  it.each(Object.keys(SCENES))("%s answers with the overview first and needs its confirmation", async (name) => {
    const { tool, args, loses, project, done } = await SCENES[name]!();
    expect(await sees(loses)).toEqual([project]);

    const asked = await call(tool, args);
    expect(asked).toMatchObject({ needsConfirmation: true, people: [{ userId: loses, name: "Lena", closes: [project] }], projects: [{ id: project }] });
    expect(await sees(loses)).toEqual([project]);
    expect(await call(tool, { ...args, confirm_access_loss: "invented" })).toMatchObject({ needsConfirmation: true });

    expect(await call(tool, { ...args, confirm_access_loss: asked["confirm_access_loss"] })).toMatchObject(done);
    expect(await sees(loses)).toEqual([]);
  });

  it("does not ask when nobody loses anything", async () => {
    const lena = await w.person("Lena", { view: "workspace" });
    const projectId = await w.project([lena]);
    const member = await prisma.projectMember.findFirstOrThrow({ where: { projectId } });
    expect(await call("remove_project_member", { projectId, memberId: member.id })).toEqual({ ok: true });
  });
});

describe("a role that people of an agency hold", () => {
  it("opens the client's projects when somebody is added, and asks before it closes them", async () => {
    const lena = await w.person("Lena", { view: "none" });
    const { grantId } = await w.agencyRole(lena, "workspace");
    const { agencyCompanyId } = await prisma.companyAccessGrant.findUniqueOrThrow({ where: { id: grantId } });
    const home = await prisma.workspace.findFirstOrThrow({ where: { companyId: agencyCompanyId } });
    const [chief, project] = [await w.user("Chief"), await w.project()];
    await prisma.workspaceMember.createMany({
      data: [{ workspaceId: home.id, userId: chief, role: "OWNER" }, { workspaceId: home.id, userId: lena, role: "MEMBER" }],
    });
    const args = { role_name: "Consultant", user_id: lena };
    expect(await sees(lena)).toEqual([project]);

    // The chief of the agency does not see the client's project, so it is only counted.
    const asked = await call("remove_user_from_role", args, home.id, chief);
    expect(asked).toMatchObject({ needsConfirmation: true, people: [{ userId: lena, closes: [], closesHidden: 1 }], projects: [], hiddenProjects: 1 });
    expect(await sees(lena)).toEqual([project]);
    expect(await call("remove_user_from_role", { ...args, confirm_access_loss: asked["confirm_access_loss"] }, home.id, chief)).toMatchObject({ removed: true });
    expect(await sees(lena)).toEqual([]);

    expect(await call("add_user_to_role", args, home.id, chief)).toMatchObject({ added: true });
    expect(await sees(lena)).toEqual([project]);
    // Deleting the role closes them, too.
    await prisma.workspaceRole.create({ data: { workspaceId: home.id, name: "Member", isBuiltIn: true, capabilities: {} } });
    expect(await call("delete_workspace_role", { role_name: "Consultant" }, home.id, chief)).toMatchObject({ needsConfirmation: true, hiddenProjects: 1 });
  });
});

it("a new role shows no projects until somebody chooses", async () => {
  await call("create_workspace_role", { name: "activity_owner" });
  const role = await prisma.workspaceRole.findFirstOrThrow({ where: { workspaceId: w.workspaceId, name: "activity_owner" } });
  expect(role.capabilities).toEqual({ view_projects: "none" });
});

it("only people who manage roles change them, and only people who see the members see who holds them", async () => {
  const lena = await w.person("Lena", { view: "workspace" });
  const missing = (tool: string, userId: string) => missingToolRight(prisma, { userId, workspaceId: w.workspaceId }, tool, {});
  for (const tool of ["create_workspace_role", "add_user_to_role", "remove_user_from_role", "delete_workspace_role"]) {
    expect(await missing(tool, lena), tool).toBe("manage_roles");
  }
  expect(await missing("list_workspace_roles", lena)).toBe("view_members");
});
