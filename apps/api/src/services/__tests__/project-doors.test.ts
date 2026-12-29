/**
 * Spec 086: ways past the rule that are no reading of a project. Somebody who sees only some projects does not open more
 * by bringing in an account, taking a role or adding a teammate, and nobody gets old projects back unseen.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { applyProviderAccountClosure } from "../account/account-closure.service.js";
import { executeTemplateActions } from "../page/page-template-action.service.js";
import { acceptInvite } from "../invite.service.js";
import { getProjectAccess } from "../project-access/index.js";
import { setProjectAccessListener } from "../project-access/changes.js";
import { accessWorld, type AccessWorld } from "../project-access/__tests__/world.js";
import { assignRoleToMember, assignRoleToTeam, updateRole } from "../role.service.js";
import { addMember, removeMember } from "../team.service.js";
import { inviteWorkspaceMember, removeWorkspaceMember, transferWorkspaceOwnership } from "../workspace.service.js";

let w: AccessWorld;
beforeEach(async () => { w = await accessWorld(); });

const membership = (userId: string) => prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: w.workspaceId, userId } });
const allow = async (userId: string, view: string, ...rights: string[]) =>
  prisma.workspaceRole.update({
    where: { id: (await membership(userId)).roleId! },
    data: { capabilities: { view_projects: view, ...Object.fromEntries(rights.map((right) => [right, true])) } },
  });
const seen = async (userId: string) => {
  const access = await getProjectAccess(prisma, userId, w.workspaceId);
  return access.all ? "all" : access.projectIds;
};

describe("a page template that adds people", () => {
  const colleague = async (name: string) => {
    const userId = await w.user(name);
    await prisma.companyMember.create({ data: { companyId: w.company.id, userId } });
    return userId;
  };
  const run = (actorId: string, userId: string) =>
    executeTemplateActions(prisma, [{ type: "add_members", config: { userIds: [userId] }, order: 0 }], {}, actorId, w.workspaceId);

  it("needs the right to invite or to manage members", async () => {
    await w.role("own", { name: "Member", isBuiltIn: true });
    const [lena, second] = [await w.person("Lena", { view: "own" }), await colleague("Second account")];
    expect(await run(lena, second)).toMatchObject([{ status: "error" }]);
    expect(await prisma.workspaceMember.count({ where: { userId: second } })).toBe(0);
    for (const right of ["invite_members", "manage_members"]) {
      await allow(lena, "own", right);
      expect(await run(lena, await colleague(right))).toMatchObject([{ status: "ok", output: { addedCount: 1 } }]);
    }
  });

  it("gives them the role Member with its setting", async () => {
    const memberRole = await w.role("own", { name: "Member", isBuiltIn: true });
    const nora = await colleague("Nora");
    await allow(w.owner, "workspace", "manage_members");
    await run(w.owner, nora);
    expect(await membership(nora)).toMatchObject({ role: "MEMBER", roleId: memberRole });
  });
});

it("somebody removed and invited again as a guest sees only the chosen project", async () => {
  await w.role("own", { name: "Guest", isBuiltIn: true });
  const tarek = await w.person("Tarek", { view: "workspace" });
  const mate = await w.person("Mate", { view: "own" });
  const team = await w.team([tarek, mate]);
  await prisma.team.update({ where: { id: team }, data: { leadId: tarek } });
  const [old, granted, ofTeam, chosen] = [await w.project([tarek]), await w.project(), await w.project(), await w.project()];
  await w.grant({ user: tarek }, granted);
  await w.grant({ team }, ofTeam);
  await prisma.workspaceRoleMember.create({ data: { workspaceId: w.workspaceId, roleId: await w.role("workspace"), userId: tarek } });
  const elsewhere = await accessWorld();
  const kept = await elsewhere.project([tarek]);

  await removeWorkspaceMember(prisma, { workspaceId: w.workspaceId, memberId: (await membership(tarek)).id, userId: tarek, actorId: w.owner });
  const { email } = await prisma.user.findUniqueOrThrow({ where: { id: tarek } });
  const invited = await inviteWorkspaceMember(prisma, w.workspaceId, { email, role: "GUEST", projectIds: [chosen] }, w.owner);
  if (!("data" in invited)) throw new Error(JSON.stringify(invited));
  expect(await acceptInvite(prisma, invited.data.token, { id: tarek, email })).toMatchObject({ ok: true });

  expect(await seen(tarek)).toEqual([chosen]);
  expect(await prisma.projectMember.count({ where: { projectId: old } })).toBe(0);
  expect(await prisma.team.findUniqueOrThrow({ where: { id: team }, include: { members: true } })).toMatchObject({ leadId: null, members: [{ userId: mate }] });
  expect(await prisma.projectMember.count({ where: { projectId: kept, userId: tarek } }), "other workspaces stay").toBe(1);
});

it("the name of a built-in role stays, everything else of it can change", async () => {
  const member = await w.role("workspace", { name: "Member", isBuiltIn: true });
  const change = (data: Parameters<typeof updateRole>[3]) => updateRole(prisma, member, w.workspaceId, data, w.owner);
  expect(await change({ name: "Staff" })).toMatchObject({ error: "FORBIDDEN" });
  expect(await change({ name: "Member", description: "Everybody", capabilities: { view_projects: "own" } })).toMatchObject({ data: { description: "Everybody" } });
  const own = await w.role("own");
  expect(await updateRole(prisma, own, w.workspaceId, { name: "Staff" }, w.owner)).toMatchObject({ data: { name: "Staff" } });
});

describe("a role that shows more than one's own", () => {
  it("is not given by somebody who only manages members or teams", async () => {
    const lena = await w.person("Lena", { view: "own" });
    const [mate, team] = [await w.person("Mate", { view: "none" }), await w.team([lena])];
    await allow(lena, "own", "manage_members", "manage_teams");
    const [wide, ofTeam, same] = [await w.role("workspace"), await w.role("team"), await w.role("own")];
    const give = async (userId: string, roleId: string) => assignRoleToMember(prisma, (await membership(userId)).id, roleId, w.workspaceId, lena);

    for (const roleId of [wide, ofTeam]) {
      expect(await give(lena, roleId)).toMatchObject({ error: "FORBIDDEN" });
      expect(await give(mate, roleId)).toMatchObject({ error: "FORBIDDEN" });
      expect(await assignRoleToTeam(prisma, team, roleId, w.workspaceId, lena)).toMatchObject({ error: "FORBIDDEN" });
    }
    expect(await give(mate, same)).toHaveProperty("data");
    expect(await assignRoleToTeam(prisma, team, same, w.workspaceId, lena)).toHaveProperty("data");
  });

  it("is given by a person with this role, and not by whoever may only change roles (spec 088)", async () => {
    const [ada, tarek] = [await w.person("Ada", { type: "ADMIN", view: "own" }), await w.person("Tarek", { view: "workspace" })];
    await allow(ada, "own", "manage_members", "manage_roles");
    await allow(tarek, "workspace", "manage_members");
    const wide = await w.role("workspace");
    const { id } = await membership(await w.person("Mia", { view: "own" }));
    expect(await assignRoleToMember(prisma, id, wide, w.workspaceId, ada)).toMatchObject({ error: "FORBIDDEN" });
    expect(await assignRoleToMember(prisma, id, wide, w.workspaceId, tarek)).toHaveProperty("data");
  });
});

describe("the lead of a team with the setting team", () => {
  async function scene() {
    const [lead, mate, busy, idle] = [
      await w.person("Lead", { view: "team" }), await w.person("Mate", { view: "own" }),
      await w.person("Busy", { view: "own" }), await w.person("Idle", { view: "own" }),
    ];
    const team = await w.team([lead, mate]);
    await prisma.team.update({ where: { id: team }, data: { leadId: lead } });
    const [shared, closed] = [await w.project([mate, idle]), await w.project([busy])];
    return { lead, mate, busy, idle, team, shared, closed };
  }

  it("adds nobody who would open closed projects to them", async () => {
    const { lead, busy, idle, team, shared } = await scene();
    expect(await addMember(prisma, team, lead, { userId: busy, role: "MEMBER" })).toMatchObject({ error: "FORBIDDEN" });
    expect(await seen(lead)).toEqual([shared]);
    expect(await addMember(prisma, team, lead, { userId: idle, role: "MEMBER" })).toHaveProperty("data");
  });

  it("does it with the right to manage teams, and an admin does it for them", async () => {
    const { lead, busy, team, shared, closed } = await scene();
    await allow(lead, "team", "manage_teams");
    expect(await addMember(prisma, team, lead, { userId: busy, role: "MEMBER" })).toHaveProperty("data");
    expect(await seen(lead)).toEqual([shared, closed].sort());
    const second = await scene();
    expect(await addMember(prisma, second.team, w.owner, { userId: second.busy, role: "MEMBER" })).toHaveProperty("data");
  });

  it("changes nothing as a guest", async () => {
    const { lead, mate, idle, team } = await scene();
    await prisma.workspaceMember.update({ where: { id: (await membership(lead)).id }, data: { role: "GUEST" } });
    expect(await addMember(prisma, team, lead, { userId: idle, role: "MEMBER" })).toMatchObject({ error: "FORBIDDEN" });
    expect(await removeMember(prisma, team, lead, mate)).toMatchObject({ error: "FORBIDDEN" });
  });
});

it("an owner who hands over is asked when the role Admin shows them fewer projects", async () => {
  await w.role("own", { name: "Admin", isBuiltIn: true });
  const project = await w.project();
  const tarek = await w.person("Tarek", { view: "workspace" });
  const asked = await transferWorkspaceOwnership(prisma, w.workspaceId, w.owner, tarek);
  if (!("details" in asked)) throw new Error("expected an overview");
  expect(asked).toMatchObject({ error: "ACCESS_LOSS", details: { people: [{ userId: w.owner, closes: [project] }] } });
  expect(await membership(w.owner)).toMatchObject({ role: "OWNER" });
  expect(await transferWorkspaceOwnership(prisma, w.workspaceId, w.owner, tarek, asked.details.fingerprint)).toEqual({ data: { ok: true } });
  expect([(await membership(w.owner)).role, (await membership(tarek)).role]).toEqual(["ADMIN", "OWNER"]);
});

it("a closed account tells the open screens of the others", async () => {
  const lena = await w.person("Lena", { view: "own" });
  const told = vi.fn(async () => undefined);
  setProjectAccessListener(told);
  try {
    await applyProviderAccountClosure(prisma, lena);
  } finally {
    setProjectAccessListener(null);
  }
  expect(told).toHaveBeenCalledWith({ workspaceId: w.workspaceId });
});
