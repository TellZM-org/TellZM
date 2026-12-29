/**
 * Spec 081 T061 to T065: the rules of an installation, where everybody belongs to one company, through the
 * services people use. The ports are the community ones; the last part sets a cloud-like one.
 */
import type { ConfirmLeavingInput } from "@axon/shared-types";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { resetEditionForTests, setEditionPorts } from "../../edition/registry.js";
import { closeAccount, deleteCompany } from "../account/account-closure.service.js";
import { updateUser } from "../admin.service.js";
import { archiveUser, unarchiveUser } from "../admin/user-archival.service.js";
import { ownerRecover } from "../auth/owner-recover.service.js";
import { getOrCreatePersonalCompany } from "../company-defaults.service.js";
import { insertCompany } from "../company-insert.service.js";
import { inviteMember, leaveCompany, removeMember, updateMember } from "../company-member.service.js";
import { acceptInvite, acceptInviteWithPassword } from "../invite.service.js";
import { ensurePersonalWorkspace } from "../personal-workspace.service.js";
import { createWorkspace, inviteWorkspaceMember } from "../workspace.service.js";

const NO_LIMIT = { companies: { companyLimit: () => null, createsCompanyForNewUser: () => true } };

const person = (name: string, data: { isSystemAdmin?: boolean } = {}) => {
  const id = randomUUID().slice(0, 8);
  return prisma.user.create({ data: { clerkId: `local_${id}`, email: `${name}-${id}@example.test`, name, ...data } });
};

const company = (ownerId: string) =>
  prisma.$transaction((tx) => insertCompany(tx, { name: "Acme", slug: `acme-${randomUUID().slice(0, 8)}` }, ownerId));

async function installation() {
  const owner = await person("owner");
  const created = await company(owner.id);
  if ("error" in created) throw new Error(created.error);
  const workspace = await createWorkspace(prisma, owner.id, { name: "Team", slug: `team-${randomUUID().slice(0, 8)}` });
  if ("error" in workspace) throw new Error(workspace.error);
  return { owner, companyId: created.data.id, workspaceId: workspace.data.id };
}

const membership = (companyId: string, userId: string) =>
  prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId } },
    select: { role: true, isActive: true, inviteTokenHash: true },
  });

const isAdministrator = async (id: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id }, select: { isSystemAdmin: true } })).isSystemAdmin;

async function member(companyId: string, role: "ADMIN" | "MEMBER" = "MEMBER") {
  const user = await person("member");
  await prisma.companyMember.create({ data: { companyId, userId: user.id, role, isActive: true } });
  return user;
}

beforeEach(() => resetEditionForTests());

describe("one company", () => {
  it("a second one is refused, and its owner does not become an administrator", async () => {
    const { owner } = await installation();
    const other = await person("other");
    expect(await company(other.id)).toMatchObject({
      error: "COMPANY_LIMIT_REACHED",
      message: expect.stringContaining("TellZM cloud"),
    });
    expect(await prisma.company.count()).toBe(1);
    expect([await isAdministrator(owner.id), await isAdministrator(other.id)]).toEqual([true, false]);
  });

  it("a new person belongs to it, also when they open two pages at once", async () => {
    const { companyId } = await installation();
    const user = await person("new");
    const answers = await Promise.all(Array.from({ length: 8 }, () => getOrCreatePersonalCompany(prisma, user.id)));
    expect(new Set(answers)).toEqual(new Set([companyId]));
    expect(await membership(companyId, user.id)).toMatchObject({ role: "MEMBER", isActive: true });
  });

  it("before the setup nothing is created for anybody", async () => {
    const user = await person("early");
    expect(await getOrCreatePersonalCompany(prisma, user.id)).toBeNull();
    expect(await ensurePersonalWorkspace(prisma, user.id)).toBeNull();
    expect(await createWorkspace(prisma, user.id, { name: "W", slug: "w-early" })).toMatchObject({ error: "FORBIDDEN" });
    expect(await prisma.company.count()).toBe(0);
  });

  it("a membership that was switched off stays off", async () => {
    const { companyId } = await installation();
    const user = await person("off");
    await prisma.companyMember.create({ data: { companyId, userId: user.id, role: "MEMBER", isActive: false } });
    await getOrCreatePersonalCompany(prisma, user.id);
    expect(await membership(companyId, user.id)).toMatchObject({ isActive: false });
  });

  it("cannot be deleted, not even by its owner", async () => {
    const { owner, companyId } = await installation();
    const { slug } = await prisma.company.findUniqueOrThrow({ where: { id: companyId } });
    expect(await deleteCompany(prisma, companyId, owner.id, { confirmSlug: slug })).toMatchObject({ error: "FORBIDDEN" });
  });
});

describe("an invitation to a workspace", () => {
  it("brings a person with an account into the company", async () => {
    const { owner, companyId, workspaceId } = await installation();
    const user = await person("invited");
    const invited = await inviteWorkspaceMember(prisma, workspaceId, { email: user.email, role: "MEMBER" }, owner.id);
    if (!("data" in invited)) throw new Error(invited.error);
    expect(await membership(companyId, user.id)).toBeNull();
    expect(await acceptInvite(prisma, invited.data.token, { id: user.id, email: user.email })).toMatchObject({ ok: true });
    expect(await membership(companyId, user.id)).toMatchObject({ role: "MEMBER", isActive: true });
  });

  it("brings a new person, who chooses a password, into the company", async () => {
    const { owner, companyId, workspaceId } = await installation();
    const invited = await inviteWorkspaceMember(prisma, workspaceId, { email: "joiner@example.test", role: "MEMBER" }, owner.id);
    if (!("data" in invited)) throw new Error(invited.error);
    const result = await acceptInviteWithPassword(prisma, null, {
      token: invited.data.token,
      name: "Joiner",
      password: "correct horse battery staple",
      sessionCookie: null,
      ipAddress: "198.51.100.1",
      userAgent: "vitest",
    });
    expect(result).toMatchObject({ ok: true });
    expect(await membership(companyId, invited.data.member.userId)).toMatchObject({ role: "MEMBER", isActive: true });
  });

  it.each([
    ["open", 60_000, "ADMIN"],
    ["expired", -60_000, "MEMBER"],
  ])(
    "with a signed-in accept and an %s company invitation: its role counts only while it is open",
    async (_name, expires, role) => {
    const { owner, companyId, workspaceId } = await installation();
    const user = await person("both");
    const toCompany = await inviteMember(prisma, companyId, { email: user.email, role: "ADMIN" }, owner.id);
    if (!("data" in toCompany)) throw new Error(toCompany.error);
    await prisma.companyMember.updateMany({ where: { userId: user.id }, data: { inviteExpiresAt: new Date(Date.now() + expires) } });
    const toWorkspace = await inviteWorkspaceMember(prisma, workspaceId, { email: user.email, role: "MEMBER" }, owner.id);
    if (!("data" in toWorkspace)) throw new Error(toWorkspace.error);
    await acceptInvite(prisma, toWorkspace.data.token, { id: user.id, email: user.email });
    expect(await membership(companyId, user.id)).toEqual({ role, isActive: true, inviteTokenHash: null });
  },
  );

  it("accept-with-password never inherits an open company invitation role", async () => {
    const { owner, companyId, workspaceId } = await installation();
    const email = "pw-only@example.test";
    await inviteMember(prisma, companyId, { email, role: "ADMIN" }, owner.id);
    const wsInvite = await inviteWorkspaceMember(prisma, workspaceId, { email, role: "MEMBER" }, owner.id);
    if (!("data" in wsInvite)) throw new Error(wsInvite.error);
    await acceptInviteWithPassword(prisma, null, {
      token: wsInvite.data.token,
      name: "Joiner",
      password: "correct horse battery staple",
      sessionCookie: null,
      ipAddress: "198.51.100.8",
      userAgent: null,
    });
    expect(await membership(companyId, wsInvite.data.member.userId)).toMatchObject({
      role: "MEMBER",
      isActive: true,
      inviteTokenHash: null,
    });
  });
});

describe("taking somebody out of the company", () => {
  it.each([
    ["removed", (c: string, u: string, by: string, confirm: ConfirmLeavingInput) => removeMember(prisma, c, u, by, null, confirm)],
    ["switched off", (c: string, u: string, by: string, confirm: ConfirmLeavingInput) => updateMember(prisma, c, u, { isActive: false, ...confirm }, by)],
  ])("%s: they lose the account and every workspace; an administrator can restore them", async (_name, takeOut) => {
    const { owner, companyId, workspaceId } = await installation();
    const user = await member(companyId);
    await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: "MEMBER", isActive: true } });

    // The workspaces are shown first, before the account ends.
    const asked = await takeOut(companyId, user.id, owner.id, {});
    if (!("error" in asked) || asked.error !== "LEAVES_WORKSPACES") throw new Error(JSON.stringify(asked));
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).deletedAt).toBeNull();
    expect(await takeOut(companyId, user.id, owner.id, { confirmWorkspaces: asked.details.fingerprint })).toHaveProperty("data");

    const row = { where: { workspaceId_userId: { workspaceId, userId: user.id } }, select: { isActive: true } };
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).deletedAt).not.toBeNull();
    expect(await prisma.workspaceMember.findUnique(row)).toEqual({ isActive: false });
    expect(await membership(companyId, user.id)).toMatchObject({ isActive: false });
    expect(await updateMember(prisma, companyId, user.id, { isActive: true }, owner.id)).toMatchObject({ error: "CONFLICT" });

    await unarchiveUser(prisma, user.id, { id: owner.id, email: owner.email, name: owner.name });
    expect(await prisma.workspaceMember.findUnique(row)).toEqual({ isActive: true });
    expect(await membership(companyId, user.id)).toMatchObject({ isActive: true });
  });

  it("nobody leaves by themselves: that would lock them out of their own account", async () => {
    const { companyId } = await installation();
    const user = await member(companyId);
    expect(await leaveCompany(prisma, companyId, user.id)).toMatchObject({ error: "CONFLICT" });
    expect(await membership(companyId, user.id)).toMatchObject({ isActive: true });
  });
});

describe("administrators of the installation", () => {
  it("a demoted owner is no longer a system administrator", async () => {
    const { owner, companyId } = await installation();
    const successor = await member(companyId);
    await updateMember(prisma, companyId, successor.id, { role: "OWNER" }, owner.id);
    expect(await isAdministrator(owner.id)).toBe(true);
    await updateMember(prisma, companyId, owner.id, { role: "ADMIN" }, owner.id);
    expect(await isAdministrator(owner.id)).toBe(false);
  });

  it("a new owner is one; an admin of the company is not", async () => {
    const { owner, companyId } = await installation();
    const user = await member(companyId);
    await updateMember(prisma, companyId, user.id, { role: "ADMIN" }, owner.id);
    expect(await isAdministrator(user.id)).toBe(false);
    await updateMember(prisma, companyId, user.id, { role: "OWNER" }, owner.id);
    expect(await isAdministrator(user.id)).toBe(true);
  });

  it("an owner made from the server is one", async () => {
    const { companyId } = await installation();
    const user = await member(companyId);
    expect(await ownerRecover(prisma, { email: user.email, makeOwner: true })).toHaveProperty("resetUrl");
    expect(await isAdministrator(user.id)).toBe(true);
  });

  it("the last one cannot be demoted, archived or close the account", async () => {
    const { owner, companyId } = await installation();
    await prisma.companyMember.create({
      data: { companyId, userId: (await person("second")).id, role: "OWNER", isActive: true },
    });
    // An archived administrator does not count.
    const gone = await person("gone", { isSystemAdmin: true });
    await prisma.user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const actor = { id: owner.id, email: owner.email, name: owner.name };

    expect(await updateUser(prisma, owner.id, { isSystemAdmin: false })).toMatchObject({ error: "LAST_ADMIN" });
    expect(await archiveUser(prisma, owner.id, { reassignments: [] }, actor)).toMatchObject({ error: "LAST_ADMIN" });
    expect(await closeAccount(prisma, owner.id, { confirmEmail: owner.email })).toMatchObject({ error: "LAST_ADMIN" });
  });

  it("two who demote each other at the same moment do not leave none", async () => {
    const [a, b] = [await person("a", { isSystemAdmin: true }), await person("b", { isSystemAdmin: true })];
    await Promise.all([a, b].map((u) => updateUser(prisma, u.id, { isSystemAdmin: false })));
    expect(await prisma.user.count({ where: { isSystemAdmin: true } })).toBe(1);
  });

  it("when the only owner closes the account, the successor is one and the company stays", async () => {
    const { owner, companyId } = await installation();
    await person("admin", { isSystemAdmin: true });
    const successor = await member(companyId, "ADMIN");
    const result = await closeAccount(prisma, owner.id, { confirmEmail: owner.email });
    const { deletedAt } = await prisma.company.findUniqueOrThrow({ where: { id: companyId } });
    expect(deletedAt).toBeNull();
    if ("data" in result) expect(await isAdministrator(successor.id)).toBe(true);
    else expect(result).toMatchObject({ error: "SOLE_OWNER" });
  });

  it("the last person closes the account: the company stays", async () => {
    const { owner, companyId } = await installation();
    await person("admin", { isSystemAdmin: true });
    expect(await closeAccount(prisma, owner.id, { confirmEmail: owner.email })).toHaveProperty("data");
    expect((await prisma.company.findUniqueOrThrow({ where: { id: companyId } })).deletedAt).toBeNull();
  });
});

describe("where people bring their own companies, none of this applies", () => {
  beforeEach(() => setEditionPorts(NO_LIMIT, "cloud"));

  it("everybody gets a company, also one whose only membership was switched off; owners are no administrators", async () => {
    const first = await person("first");
    const second = await person("second");
    const companyId = await getOrCreatePersonalCompany(prisma, first.id);
    if (companyId === null) throw new Error("no company");
    await prisma.companyMember.create({ data: { companyId, userId: second.id, role: "MEMBER", isActive: false } });
    const own = await getOrCreatePersonalCompany(prisma, second.id);
    expect(own).not.toBe(companyId);
    expect([await isAdministrator(first.id), await isAdministrator(second.id)]).toEqual([false, false]);
  });

  it("an invitation to a workspace does not make a member of the company, and removal leaves the account alone", async () => {
    const owner = await person("owner");
    const workspace = await createWorkspace(prisma, owner.id, { name: "Team", slug: `c-${randomUUID().slice(0, 8)}` });
    if ("error" in workspace) throw new Error(workspace.error);
    const { id: workspaceId, companyId } = workspace.data;
    const guest = await person("guest");
    const invited = await inviteWorkspaceMember(prisma, workspaceId, { email: guest.email, role: "MEMBER" }, owner.id);
    if (!("data" in invited)) throw new Error(invited.error);
    await acceptInvite(prisma, invited.data.token, { id: guest.id, email: guest.email });
    expect(await membership(companyId, guest.id)).toBeNull();

    const colleague = await member(companyId);
    await removeMember(prisma, companyId, colleague.id, owner.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: colleague.id } })).deletedAt).toBeNull();
  });
});
