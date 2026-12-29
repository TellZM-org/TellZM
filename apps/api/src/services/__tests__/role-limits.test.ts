/** Spec 088, story 1: nobody gives, takes or keeps more rights than they have. */
import { beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS, UpdateRoleSchema, type Capabilities, type CapabilityValue } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { getEffectiveCapabilities, hasCapability } from "../permission-resolver.service.js";
import { rightBeyond, rightsOfPerson, rightsOfRole } from "../role-limits.js";
import {
  addPersonToRole,
  assignRoleToMember,
  assignRoleToTeam,
  createRole,
  deleteRole,
  listRoles,
  removePersonFromRole,
  updateRole,
} from "../role.service.js";
import { updateMemberProfile } from "../member-profile.service.js";
import { executeTemplateActions } from "../page/page-template-action.service.js";
import { addMember, deleteTeam, removeMember, updateTeam } from "../team.service.js";
import { inviteWorkspaceMember, reactivateWorkspaceMember } from "../workspace.service.js";

type RoleKey = keyof typeof BUILT_IN_ROLE_DEFAULTS;
const KEYS = Object.keys(BUILT_IN_ROLE_DEFAULTS) as RoleKey[];
const TYPE = { OWNER: "OWNER", ADMIN: "ADMIN", SUPERVISOR: "MEMBER", TEAM_LEADER: "MEMBER", MEMBER: "MEMBER", GUEST: "GUEST" } as const;
/** Weakest first. Each of these roles holds everything of the ones before it. */
const LADDER: RoleKey[] = ["GUEST", "MEMBER", "TEAM_LEADER", "SUPERVISOR", "ADMIN", "OWNER"];
const atMost = (giver: RoleKey, given: RoleKey) => given !== "OWNER" && LADDER.indexOf(given) <= LADDER.indexOf(giver);

let n = 0;
let workspaceId: string;
let roleIds: Record<RoleKey, string>;

async function person(type: "OWNER" | "ADMIN" | "MEMBER" | "GUEST", roleId: string | null, isActive = true) {
  n += 1;
  const user = await prisma.user.create({ data: { clerkId: `c_limits_${n}`, email: `limits-${n}@example.test`, name: `Person ${n}` } });
  const member = await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: type, roleId, isActive } });
  return { userId: user.id, memberId: member.id };
}
const holder = (key: RoleKey) => person(TYPE[key], roleIds[key]);
const customRole = async (name: string, caps: Partial<Record<keyof Capabilities, CapabilityValue>>) =>
  (await prisma.workspaceRole.create({ data: { workspaceId, name, capabilities: caps } })).id;
const team = async (roleId: string | null, userIds: string[] = [], leadId?: string) =>
  (await prisma.team.create({
    data: { workspaceId, name: `Team ${(n += 1)}`, roleId, leadId: leadId ?? null, members: { create: userIds.map((userId) => ({ userId })) } },
  })).id;
const roleOf = async (memberId: string) => (await prisma.workspaceMember.findUniqueOrThrow({ where: { id: memberId } })).roleId;

beforeEach(async () => {
  n += 1;
  const company = await prisma.company.create({ data: { name: `Co ${n}`, slug: `limits-co-${n}`, effectivePlanKey: "ENTERPRISE" } });
  const workspace = await prisma.workspace.create({ data: { name: `W ${n}`, slug: `limits-w-${n}`, companyId: company.id } });
  workspaceId = workspace.id;
  const made = await Promise.all(
    KEYS.map(async (key) => {
      const { name, capabilities } = BUILT_IN_ROLE_DEFAULTS[key];
      const role = await prisma.workspaceRole.create({ data: { workspaceId, name, isBuiltIn: true, capabilities } });
      return [key, role.id] as const;
    }),
  );
  roleIds = Object.fromEntries(made) as Record<RoleKey, string>;
});

describe("the whole table: every built-in role gives every built-in role", () => {
  it("to a person, to a team and in the list of roles: only what goes no further than its own rights", async () => {
    for (const giver of KEYS) {
      const actor = await holder(giver);
      const list = (await listRoles(prisma, workspaceId, actor.userId)).data;
      for (const given of KEYS) {
        const allowed = atMost(giver, given);
        const target = await holder("GUEST");
        const byPerson = await assignRoleToMember(prisma, target.memberId, roleIds[given], workspaceId, actor.userId, { confirmSeatCharge: true });
        expect("data" in byPerson, `${giver} gives a person ${given}`).toBe(allowed);
        expect(await roleOf(target.memberId)).toBe(roleIds[allowed ? given : "GUEST"]);

        const teamId = await team(null, [actor.userId]);
        const before = await rightsOfPerson(prisma, { workspaceId, actorId: actor.userId });
        const byTeam = await assignRoleToTeam(prisma, teamId, roleIds[given], workspaceId, actor.userId);
        expect("data" in byTeam, `${giver} gives a team ${given}`).toBe(allowed);
        expect(rightBeyond(before, await rightsOfPerson(prisma, { workspaceId, actorId: actor.userId }))).toBeNull();
        await prisma.team.delete({ where: { id: teamId } });

        expect(list.find((role) => role.id === roleIds[given])?.mayGive, `${giver} is offered ${given}`).toBe(allowed);
      }
    }
  });
});

describe("a person", () => {
  it("with Manage Members and little else gives neither themselves nor others more, but gives what they have", async () => {
    const hr = await person("MEMBER", await customRole("HR", { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, manage_members: true }));
    const colleague = await holder("GUEST");
    for (const memberId of [hr.memberId, colleague.memberId]) {
      expect(await assignRoleToMember(prisma, memberId, roleIds.ADMIN, workspaceId, hr.userId)).toMatchObject({
        error: "FORBIDDEN",
        message: expect.stringContaining('The role "Admin" goes further than your own rights') as string,
      });
    }
    expect(await assignRoleToMember(prisma, colleague.memberId, roleIds.MEMBER, workspaceId, hr.userId, { confirmSeatCharge: true })).toHaveProperty("data");
  });

  it("does not take the role of somebody who has more", async () => {
    const hr = await person("MEMBER", await customRole("HR", { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, manage_members: true }));
    const admin = await holder("ADMIN");
    expect(await assignRoleToMember(prisma, admin.memberId, roleIds.MEMBER, workspaceId, hr.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await roleOf(admin.memberId)).toBe(roleIds.ADMIN);
  });

  it("keeps Manage Roles from being a way round", async () => {
    const roles = await person("MEMBER", await customRole("Roles", { manage_roles: true, manage_members: true, view_projects: "own" }));
    expect(await assignRoleToMember(prisma, roles.memberId, roleIds.SUPERVISOR, workspaceId, roles.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await createRole(prisma, workspaceId, { name: "Big", capabilities: { manage_integrations: true } }, roles.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await createRole(prisma, workspaceId, { name: "Wide", capabilities: { view_projects: "workspace" } }, roles.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await createRole(prisma, workspaceId, { name: "Small", capabilities: { view_projects: "own" } }, roles.userId)).toHaveProperty("data");
  });
});

describe("an owner", () => {
  it("has every right with a weak role stored, and nobody but the transfer changes the role", async () => {
    const owner = await person("OWNER", roleIds.GUEST);
    const { capabilities } = await getEffectiveCapabilities(prisma, owner.userId, workspaceId);
    expect(capabilities).toEqual(BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities);

    const good = await holder("OWNER");
    const admin = await holder("ADMIN");
    for (const actor of [admin, owner]) {
      expect(await assignRoleToMember(prisma, good.memberId, roleIds.MEMBER, workspaceId, actor.userId)).toMatchObject({ error: "FORBIDDEN" });
    }
    expect(await assignRoleToMember(prisma, admin.memberId, roleIds.OWNER, workspaceId, good.userId)).toMatchObject({ error: "FORBIDDEN" });
    // The weak role is put right by an owner only.
    expect(await assignRoleToMember(prisma, owner.memberId, roleIds.OWNER, workspaceId, admin.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await assignRoleToMember(prisma, owner.memberId, roleIds.OWNER, workspaceId, good.userId)).toHaveProperty("data");
  });

  it("who was deactivated has nothing", async () => {
    const gone = await person("OWNER", roleIds.OWNER, false);
    expect(await hasCapability(prisma, gone.userId, workspaceId, "manage_roles")).toBe(false);
    const target = await holder("GUEST");
    expect(await assignRoleToMember(prisma, target.memberId, roleIds.GUEST, workspaceId, gone.userId)).toMatchObject({ error: "FORBIDDEN" });
  });
});

describe("a team", () => {
  it("with a stronger role takes nobody in from its lead, but from an admin, and the log says so", async () => {
    const lead = await holder("MEMBER");
    const teamId = await team(roleIds.SUPERVISOR, [], lead.userId);
    const friend = await holder("MEMBER");
    for (const userId of [lead.userId, friend.userId]) {
      expect(await addMember(prisma, teamId, lead.userId, { userId, role: "MEMBER" })).toMatchObject({ error: "FORBIDDEN" });
    }
    expect(await hasCapability(prisma, lead.userId, workspaceId, "manage_teams")).toBe(false);

    const admin = await holder("ADMIN");
    expect(await addMember(prisma, teamId, admin.userId, { userId: friend.userId, role: "MEMBER" })).toHaveProperty("data");
    const entry = await prisma.permissionAuditLog.findFirstOrThrow({ where: { workspaceId, roleAction: "team_member_added" } });
    expect(entry).toMatchObject({ actorId: admin.userId, targetId: teamId, roleId: roleIds.SUPERVISOR, after: { userId: friend.userId } });
  });

  it("without a role, or with a weaker one, takes people in from its lead", async () => {
    const lead = await holder("TEAM_LEADER");
    for (const roleId of [null, roleIds.MEMBER, roleIds.TEAM_LEADER]) {
      const teamId = await team(roleId, [], lead.userId);
      expect(await addMember(prisma, teamId, lead.userId, { userId: (await holder("MEMBER")).userId, role: "MEMBER" })).toHaveProperty("data");
    }
  });

  it("does not lose a stronger role to somebody who has less", async () => {
    const supervisor = await holder("SUPERVISOR");
    const teamId = await team(roleIds.ADMIN);
    for (const roleId of [null, roleIds.MEMBER]) {
      expect(await assignRoleToTeam(prisma, teamId, roleId, workspaceId, supervisor.userId)).toMatchObject({ error: "FORBIDDEN" });
    }
    const admin = await holder("ADMIN");
    expect(await assignRoleToTeam(prisma, teamId, null, workspaceId, admin.userId)).toHaveProperty("data");
  });

  it("gives its people what they may pass on", async () => {
    const member = await holder("MEMBER");
    await team(roleIds.SUPERVISOR, [member.userId]);
    const other = await team(null);
    expect(await assignRoleToTeam(prisma, other, roleIds.TEAM_LEADER, workspaceId, member.userId)).toHaveProperty("data");
    expect(await assignRoleToTeam(prisma, other, roleIds.ADMIN, workspaceId, member.userId)).toMatchObject({ error: "FORBIDDEN" });
  });
});

describe("a team is not a way round", () => {
  it("deleting it or taking people out needs the rights of its role; its lead may take people out, and everybody themselves", async () => {
    const limited = await person("ADMIN", roleIds.SUPERVISOR);
    const [lead, x, y] = [await holder("MEMBER"), await holder("MEMBER"), await holder("MEMBER")];
    const teamId = await team(roleIds.ADMIN, [x.userId, y.userId, limited.userId], lead.userId);
    await prisma.teamMember.deleteMany({ where: { teamId, userId: limited.userId } });
    expect(await deleteTeam(prisma, teamId, limited.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await removeMember(prisma, teamId, limited.userId, x.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await updateTeam(prisma, teamId, limited.userId, { leadId: limited.userId })).toMatchObject({ error: "FORBIDDEN" });
    expect(await updateTeam(prisma, teamId, limited.userId, { name: "Another name", leadId: lead.userId })).toHaveProperty("data");
    expect(await removeMember(prisma, teamId, lead.userId, x.userId)).toHaveProperty("data");
    expect(await deleteTeam(prisma, teamId, (await holder("ADMIN")).userId)).toHaveProperty("data");
  });
});

describe("a role that stands for more at a client", () => {
  it("is given by an owner only", async () => {
    const roleId = await customRole("Contractor", { view_projects: "own" });
    const { companyId } = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    const client = await prisma.company.create({ data: { name: "Client", slug: `limits-client-${n}` } });
    const at = await prisma.workspace.create({ data: { name: "Client", slug: `limits-client-w-${n}`, companyId: client.id } });
    const there = await prisma.workspaceRole.create({ data: { workspaceId: at.id, name: "Admin", isBuiltIn: true, capabilities: BUILT_IN_ROLE_DEFAULTS.ADMIN.capabilities } });
    const [admin, other, owner] = [await holder("ADMIN"), await holder("MEMBER"), await holder("OWNER")];
    await prisma.companyAccessGrant.create({
      data: { clientCompanyId: client.id, agencyCompanyId: companyId!, workspaceId: at.id, roleMappings: { [roleId]: there.id } },
    });
    expect(await addPersonToRole(prisma, workspaceId, "Contractor", admin.userId, admin.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await addPersonToRole(prisma, workspaceId, "Contractor", other.userId, admin.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await addPersonToRole(prisma, workspaceId, "Contractor", other.userId, owner.userId)).toHaveProperty("data");
    expect(await addPersonToRole(prisma, workspaceId, "Contractor", owner.userId, owner.userId)).toHaveProperty("data");
  });
});

describe("two changes at the same moment", () => {
  it("a role change does not undo a transfer of ownership that came first", async () => {
    const admin = await holder("ADMIN");
    const next = await holder("ADMIN");
    const slow = prisma.$extends({
      query: { workspaceMember: { async findUnique({ args, query }) {
        const row = await query(args);
        if (args.where.id === next.memberId) await prisma.workspaceMember.update({ where: { id: next.memberId }, data: { role: "OWNER", roleId: roleIds.OWNER } });
        return row;
      } } },
    }) as unknown as typeof prisma;
    expect(await assignRoleToMember(slow, next.memberId, roleIds.MEMBER, workspaceId, admin.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await prisma.workspaceMember.findUniqueOrThrow({ where: { id: next.memberId } })).toMatchObject({ role: "OWNER", roleId: roleIds.OWNER });
  });
});

describe("the same choice sent twice", () => {
  it("is saved, and the second answer is no error", async () => {
    const admin = await holder("ADMIN");
    const { memberId } = await holder("MEMBER");
    const twice = await Promise.all([0, 1].map(() => assignRoleToMember(prisma, memberId, roleIds.TEAM_LEADER, workspaceId, admin.userId)));
    for (const result of twice) expect(result).toHaveProperty("data");
    expect(await roleOf(memberId)).toBe(roleIds.TEAM_LEADER);
  });
});

describe("a changed role", () => {
  const editor = async (more: Partial<Record<keyof Capabilities, CapabilityValue>> = {}) => {
    const roleId = await customRole(`Editor ${(n += 1)}`, { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, manage_roles: true, ...more });
    return { roleId, ...(await person("MEMBER", roleId)) };
  };

  it("is refused for the own role, also through a team", async () => {
    const { userId, roleId } = await editor();
    const more = { capabilities: { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, manage_roles: true, manage_integrations: true } };
    expect(await updateRole(prisma, roleId, workspaceId, more, userId)).toMatchObject({ error: "FORBIDDEN" });
    const ofTeam = await customRole("Of the team", { view_projects: "own" });
    await team(ofTeam, [userId]);
    expect(await updateRole(prisma, ofTeam, workspaceId, { capabilities: { view_projects: "team" } }, userId)).toMatchObject({ error: "FORBIDDEN" });
  });

  it("changes only rights the person has, up and down, and leaves others as they are", async () => {
    const { userId } = await editor();
    const id = await customRole("Other", { view_projects: "own", manage_integrations: true });
    const change = (capabilities: Partial<Record<keyof Capabilities, CapabilityValue>>) => updateRole(prisma, id, workspaceId, { capabilities }, userId);
    expect(await change({ view_projects: "own", manage_integrations: true, access_settings: true })).toMatchObject({ error: "FORBIDDEN" });
    expect(await change({ view_projects: "own", manage_integrations: false })).toMatchObject({ error: "FORBIDDEN" });
    expect(await change({ view_projects: "workspace", manage_integrations: true })).toHaveProperty("data");
    expect(await updateRole(prisma, id, workspaceId, { description: "New words" }, userId)).toHaveProperty("data");
    // Processes find their people by the name of a role.
    expect(await updateRole(prisma, id, workspaceId, { name: "Old name free" }, userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await updateRole(prisma, id, workspaceId, { name: "Renamed" }, (await holder("ADMIN")).userId)).toHaveProperty("data");
  });

  it("a right that is left out counts as taken away: nobody empties Admin or Supervisor that way", async () => {
    const { userId } = await editor();
    for (const [roleId, actorId] of [[roleIds.ADMIN, (await holder("ADMIN")).userId], [roleIds.SUPERVISOR, userId]] as const) {
      const before = await prisma.workspaceRole.findUniqueOrThrow({ where: { id: roleId } });
      expect(await updateRole(prisma, roleId, workspaceId, { capabilities: { view_projects: "workspace" } }, actorId)).toMatchObject({ error: "FORBIDDEN" });
      expect(await prisma.workspaceRole.findUniqueOrThrow({ where: { id: roleId } })).toEqual(before);
    }
  });

  it("Admin is for owners", async () => {
    const less = { capabilities: { ...BUILT_IN_ROLE_DEFAULTS.ADMIN.capabilities, manage_integrations: false } };
    expect(await updateRole(prisma, roleIds.ADMIN, workspaceId, less, (await holder("ADMIN")).userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await updateRole(prisma, roleIds.ADMIN, workspaceId, less, (await holder("OWNER")).userId)).toHaveProperty("data");
  });

  it("is deleted only by somebody who has its rights and those of Member, which its people get", async () => {
    const tight = await person("MEMBER", await customRole("Tight", { manage_roles: true }));
    expect(await deleteRole(prisma, (await roleOf(tight.memberId))!, workspaceId, tight.userId)).toMatchObject({ error: "FORBIDDEN" });
    const { userId } = await editor();
    expect(await deleteRole(prisma, await customRole("Strong", { manage_integrations: true }), workspaceId, userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await deleteRole(prisma, await customRole("Weak", { view_projects: "own" }), workspaceId, userId)).toHaveProperty("data");
  });

  it("held besides the own one follows the same rule", async () => {
    const { userId } = await editor();
    expect(await addPersonToRole(prisma, workspaceId, "Admin", userId, userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await removePersonFromRole(prisma, workspaceId, "Admin", userId, userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await addPersonToRole(prisma, workspaceId, "Member", userId, userId)).toHaveProperty("data");
    // Owner has no more rights than Admin, and still goes only with the ownership.
    expect(await addPersonToRole(prisma, workspaceId, "Owner", userId, (await holder("ADMIN")).userId)).toMatchObject({ error: "FORBIDDEN" });
  });
});

describe("invitations and people who come back", () => {
  const invite = (role: "ADMIN" | "MEMBER" | "GUEST", actorId: string) =>
    inviteWorkspaceMember(prisma, workspaceId, { email: `new-${(n += 1)}@example.test`, role, confirmSeatCharge: true }, actorId);

  it("an admin with a limited role invites as Member, not as Admin", async () => {
    const limited = await person("ADMIN", roleIds.SUPERVISOR);
    expect(await invite("ADMIN", limited.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await invite("MEMBER", limited.userId)).toHaveProperty("data");
    expect(await invite("ADMIN", (await holder("ADMIN")).userId)).toHaveProperty("data");
  });

  it("where the role Admin is missing, the invitation counts as one with all rights", async () => {
    const limited = await person("ADMIN", roleIds.SUPERVISOR);
    await prisma.workspaceRole.delete({ where: { id: roleIds.ADMIN } });
    expect(await invite("ADMIN", limited.userId)).toMatchObject({ error: "FORBIDDEN" });
  });

  it("somebody who is still in a stronger team since an earlier invitation is not invited by somebody weaker", async () => {
    const limited = await person("ADMIN", roleIds.SUPERVISOR);
    const { id, email } = await prisma.user.create({ data: { clerkId: `placeholder_${(n += 1)}`, email: `again-${n}@example.test`, name: "Again" } });
    await team(roleIds.ADMIN, [id]);
    const again = (actorId: string) => inviteWorkspaceMember(prisma, workspaceId, { email, role: "GUEST" }, actorId);
    expect(await again(limited.userId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await again((await holder("ADMIN")).userId)).toHaveProperty("data");
  });

  it("a page template adds people with the role Member only for somebody who has its rights, and says nothing when nobody is new", async () => {
    const weak = await person("MEMBER", await customRole("Inviter", { invite_members: true }));
    const outside = await prisma.user.create({ data: { clerkId: `c_out_${(n += 1)}`, email: `out-${n}@example.test`, name: "Out" } });
    const { companyId } = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    await prisma.companyMember.create({ data: { companyId, userId: outside.id } });
    const add = (userId: string, actorId: string) =>
      executeTemplateActions(prisma, [{ type: "add_members", config: { userIds: [userId] }, order: 0 }], {}, actorId, workspaceId);
    expect(await add(weak.userId, weak.userId)).toMatchObject([{ status: "ok" }]);
    expect(await add(outside.id, weak.userId)).toMatchObject([{ status: "error", error: expect.stringContaining("goes further") as string }]);
    expect(await add(outside.id, (await holder("ADMIN")).userId)).toMatchObject([{ status: "ok" }]);
  });

  it("somebody stronger is brought back only by somebody as strong", async () => {
    const limited = await person("ADMIN", roleIds.SUPERVISOR);
    const gone = await person("ADMIN", roleIds.ADMIN, false);
    expect(await reactivateWorkspaceMember(prisma, workspaceId, gone.memberId, limited.userId, true)).toMatchObject({ error: "FORBIDDEN" });
    expect(await reactivateWorkspaceMember(prisma, workspaceId, gone.memberId, (await holder("ADMIN")).userId, true)).toHaveProperty("data");
    // Their teams count too.
    const quiet = await person("MEMBER", roleIds.MEMBER, false);
    await team(roleIds.ADMIN, [quiet.userId]);
    expect(await reactivateWorkspaceMember(prisma, workspaceId, quiet.memberId, limited.userId, true)).toMatchObject({ error: "FORBIDDEN" });
  });

  it("an invitation goes to another address only through somebody with its rights, those of its teams included", async () => {
    const limited = await person("ADMIN", await customRole("Office", { ...BUILT_IN_ROLE_DEFAULTS.SUPERVISOR.capabilities, manage_members: true }));
    for (const [role, teamRole, allowed] of [["ADMIN", null, false], ["MEMBER", roleIds.ADMIN, false], ["MEMBER", roleIds.MEMBER, true]] as const) {
      const invited = await invite(role, (await holder("OWNER")).userId);
      if (!("data" in invited)) throw new Error(JSON.stringify(invited));
      const { userId } = invited.data.member;
      await team(teamRole, [userId]);
      const email = `other-${(n += 1)}@example.test`;
      const result = await updateMemberProfile(prisma, { workspaceId, targetUserId: userId, actorUserId: limited.userId, patch: { email } });
      expect("data" in result, JSON.stringify(result)).toBe(allowed);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).email === email).toBe(allowed);
    }
  });
});

describe("roles stored before a right existed", () => {
  it("lack it for the giver and the receiver alike, so an old Admin still gives an old Supervisor", async () => {
    const newer = ["view_formulas", "create_formulas", "edit_formulas", "delete_formulas"];
    for (const key of KEYS) {
      const old = Object.fromEntries(Object.entries(BUILT_IN_ROLE_DEFAULTS[key].capabilities).filter(([name]) => !newer.includes(name)));
      await prisma.workspaceRole.update({ where: { id: roleIds[key] }, data: { capabilities: old } });
    }
    const admin = await holder("ADMIN");
    const target = await holder("GUEST");
    expect(await assignRoleToMember(prisma, target.memberId, roleIds.SUPERVISOR, workspaceId, admin.userId, { confirmSeatCharge: true })).toHaveProperty("data");
  });

  it("a right that left the roles does no harm in a stored one, and goes with the next change of the role", async () => {
    const admin = await holder("ADMIN");
    const roleId = await customRole("Office", { view_members: true, manage_billing: true, manage_companies: true, manage_assignments: true } as never);
    const target = await holder("MEMBER");
    expect(await assignRoleToMember(prisma, target.memberId, roleId, workspaceId, admin.userId)).toHaveProperty("data");

    // A page from before the release still sends every right it knew.
    const sent = UpdateRoleSchema.parse({ capabilities: { view_members: true, manage_teams: true, manage_billing: true, manage_companies: false } });
    expect(await updateRole(prisma, roleId, workspaceId, sent, admin.userId)).toHaveProperty("data");
    expect((await prisma.workspaceRole.findUniqueOrThrow({ where: { id: roleId } })).capabilities).toEqual({ view_members: true, manage_teams: true, view_projects: "none" });
  });

  it("a right that is not in a role is not given by it", () => {
    expect(rightsOfRole({ capabilities: { manage_teams: true } })).toMatchObject({ manage_teams: "workspace", manage_members: "none", view_projects: "none" });
  });
});
