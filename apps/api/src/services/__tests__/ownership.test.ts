/**
 * Spec 078 phase 8 — T141 / T146, ownership (research R35).
 *
 * transferWorkspaceOwnership: owner-only, to an ACTIVE accepted member,
 * roles + built-in roleIds swapped in one transaction, audited to
 * PermissionAuditLog the same way member role changes are.
 *
 * Platform-admin archival: refused with SOLE_OWNER while the user is the
 * only owner of a workspace/company that other ACTIVE members still belong
 * to (a pending invitee is not an active member and neither blocks nor is
 * named).
 *
 * Provider-side deletion: where the deleted user was the sole owner, the
 * longest-standing active ADMIN succeeds (else the longest-standing active
 * member) inside the closure transaction, and platform admins are alerted
 * through the notification dispatcher.
 *
 * Company roles: only a company OWNER may grant or remove the owner role or
 * remove an owner; LAST_OWNER and pending-invite guards stay intact.
 *
 * Route: POST /workspaces/:workspaceId/transfer-ownership is a person's
 * action — assistant/internal/demo tokens (authKind "machine") get 403.
 *
 * Harness: real Prisma on the test Postgres, real test Redis for the
 * closure's seat-sync queue; the notification dispatcher is mocked so the
 * platform-admin alert is asserted without channels.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const dispatchNotificationMock = vi.hoisted(() => vi.fn());

vi.mock("../notification-dispatcher.service.js", () => ({
  dispatchNotification: (...args: unknown[]) => dispatchNotificationMock(...args),
}));

import { prisma } from "../../__tests__/setup.js";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import { transferWorkspaceOwnership } from "../workspace.service.js";
import { archiveUser } from "../admin/user-archival.service.js";
import {
  applyProviderAccountClosure,
  closeAccount,
} from "../account/account-closure.service.js";
import * as companyMembers from "../company-member.service.js";
import * as companies from "../company.service.js";
import workspacesRoute from "../../routes/workspaces.route.js";

let seq = 0;
function sfx(): string {
  seq += 1;
  return `${Date.now().toString(36)}${seq.toString(36)}`;
}

async function makeUser(name: string, opts: { placeholder?: boolean; systemAdmin?: boolean } = {}) {
  return prisma.user.create({
    data: {
      clerkId: opts.placeholder ? `placeholder_${name}-${sfx()}` : `clerk_${name}-${sfx()}`,
      email: `${name}-${sfx()}@ownership.test`,
      name,
      ...(opts.systemAdmin ? { isSystemAdmin: true } : {}),
    },
  });
}

async function makeCompany(name: string, ownerId: string, role: "OWNER" | "ADMIN" | "MEMBER" = "OWNER") {
  const company = await prisma.company.create({ data: { name, slug: `co-${sfx()}` } });
  await prisma.companyMember.create({
    data: { companyId: company.id, userId: ownerId, role, isActive: true },
  });
  return company;
}

async function addCompanyMember(
  companyId: string,
  userId: string,
  role: "OWNER" | "ADMIN" | "MEMBER",
  joinedAt: Date,
  opts: { pending?: boolean } = {},
) {
  return prisma.companyMember.create({
    data: {
      companyId,
      userId,
      role,
      isActive: opts.pending ? false : true,
      ...(opts.pending ? { inviteTokenHash: `hash_${sfx()}` } : {}),
      joinedAt,
    },
  });
}

/** A workspace plus its built-in Owner/Admin WorkspaceRole rows (as createWorkspace seeds them). */
async function makeWorkspace(
  companyId: string,
  ownerId: string,
  opts: { isPersonal?: boolean } = {},
) {
  const ws = await prisma.workspace.create({
    data: {
      name: `ws-${sfx()}`,
      slug: `ws-${sfx()}`,
      companyId,
      isPersonal: opts.isPersonal ?? false,
      members: { create: { userId: ownerId, role: "OWNER", isActive: true } },
    },
  });
  const ownerRole = await prisma.workspaceRole.create({
    data: { workspaceId: ws.id, name: "Owner", isBuiltIn: true, capabilities: {} },
  });
  const adminRole = await prisma.workspaceRole.create({
    data: { workspaceId: ws.id, name: "Admin", isBuiltIn: true, capabilities: {} },
  });
  return { ws, ownerRoleId: ownerRole.id, adminRoleId: adminRole.id };
}

async function addWorkspaceMember(
  workspaceId: string,
  userId: string,
  role: "OWNER" | "ADMIN" | "MEMBER",
  joinedAt: Date,
  opts: { pending?: boolean; inactive?: boolean } = {},
) {
  return prisma.workspaceMember.create({
    data: {
      workspaceId,
      userId,
      role,
      isActive: opts.inactive || opts.pending ? false : true,
      ...(opts.pending ? { inviteTokenHash: `hash_${sfx()}` } : {}),
      joinedAt,
    },
  });
}

async function memberRow(workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
  });
}

beforeEach(async () => {
  dispatchNotificationMock.mockReset();
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
});

describe("transferWorkspaceOwnership (T146, R35)", () => {
  it("swaps the roles in one transaction: target OWNER, former owner ADMIN, built-in roleIds moved", async () => {
    const owner = await makeUser("owner");
    const target = await makeUser("target");
    const company = await makeCompany("Swap Co", owner.id);
    const { ws, ownerRoleId, adminRoleId } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, target.id, "MEMBER", new Date());

    const r = await transferWorkspaceOwnership(prisma, ws.id, owner.id, target.id);

    expect("error" in r).toBe(false);
    const targetRow = await memberRow(ws.id, target.id);
    const ownerRow = await memberRow(ws.id, owner.id);
    expect(targetRow?.role).toBe("OWNER");
    expect(targetRow?.roleId).toBe(ownerRoleId);
    expect(ownerRow?.role).toBe("ADMIN");
    expect(ownerRow?.roleId).toBe(adminRoleId);
  });

  it("without a role Admin the former owner keeps no role record, and with it none of the owner's rights", async () => {
    const owner = await makeUser("owner");
    const target = await makeUser("target");
    const company = await makeCompany("Old Co", owner.id);
    const { ws, ownerRoleId, adminRoleId } = await makeWorkspace(company.id, owner.id);
    await prisma.workspaceMember.updateMany({ where: { workspaceId: ws.id }, data: { roleId: ownerRoleId } });
    await prisma.workspaceRole.delete({ where: { id: adminRoleId } });
    await addWorkspaceMember(ws.id, target.id, "MEMBER", new Date());

    expect(await transferWorkspaceOwnership(prisma, ws.id, owner.id, target.id)).toEqual({ data: { ok: true } });
    expect(await memberRow(ws.id, owner.id)).toMatchObject({ role: "ADMIN", roleId: null });
  });

  it("exactly one OWNER exists in the workspace after a transfer", async () => {
    const owner = await makeUser("owner");
    const target = await makeUser("target");
    const company = await makeCompany("One Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, target.id, "MEMBER", new Date());

    await transferWorkspaceOwnership(prisma, ws.id, owner.id, target.id);

    const owners = await prisma.workspaceMember.count({
      where: { workspaceId: ws.id, role: "OWNER", isActive: true },
    });
    expect(owners).toBe(1);
  });

  it("is owner-only: an admin is refused and nothing changes", async () => {
    const owner = await makeUser("owner");
    const admin = await makeUser("admin");
    const target = await makeUser("target");
    const company = await makeCompany("Admin Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, admin.id, "ADMIN", new Date());
    await addWorkspaceMember(ws.id, target.id, "MEMBER", new Date());

    const r = await transferWorkspaceOwnership(prisma, ws.id, admin.id, target.id);

    expect("error" in r && r.error).toBe("FORBIDDEN");
    expect((await memberRow(ws.id, target.id))?.role).toBe("MEMBER");
    expect((await memberRow(ws.id, admin.id))?.role).toBe("ADMIN");
    expect((await memberRow(ws.id, owner.id))?.role).toBe("OWNER");
  });

  it("is refused for someone who is not a member of the workspace", async () => {
    const owner = await makeUser("owner");
    const outsider = await makeUser("outsider");
    const target = await makeUser("target");
    const company = await makeCompany("Out Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, target.id, "MEMBER", new Date());

    const r = await transferWorkspaceOwnership(prisma, ws.id, outsider.id, target.id);

    expect("error" in r && r.error).toBe("FORBIDDEN");
    expect((await memberRow(ws.id, target.id))?.role).toBe("MEMBER");
  });

  it("refuses a transfer to a non-member", async () => {
    const owner = await makeUser("owner");
    const stranger = await makeUser("stranger");
    const company = await makeCompany("NonMember Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);

    const r = await transferWorkspaceOwnership(prisma, ws.id, owner.id, stranger.id);

    expect("error" in r && r.error).toBe("NOT_FOUND");
    expect((await memberRow(ws.id, owner.id))?.role).toBe("OWNER");
  });

  it("refuses a transfer to an inactive (deactivated) member", async () => {
    const owner = await makeUser("owner");
    const gone = await makeUser("gone");
    const company = await makeCompany("Inactive Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, gone.id, "MEMBER", new Date(), { inactive: true });

    const r = await transferWorkspaceOwnership(prisma, ws.id, owner.id, gone.id);

    expect("error" in r && r.error).toBe("CONFLICT");
    expect((await memberRow(ws.id, gone.id))?.role).toBe("MEMBER");
  });

  it("refuses a transfer to a pending invitee — token row and placeholder alike", async () => {
    const owner = await makeUser("owner");
    const invited = await makeUser("invited");
    const placeholder = await makeUser("placeholder", { placeholder: true });
    const company = await makeCompany("Pending Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, invited.id, "MEMBER", new Date(), { pending: true });
    await addWorkspaceMember(ws.id, placeholder.id, "MEMBER", new Date(), { pending: true });

    const viaToken = await transferWorkspaceOwnership(prisma, ws.id, owner.id, invited.id);
    const viaPlaceholder = await transferWorkspaceOwnership(prisma, ws.id, owner.id, placeholder.id);

    expect("error" in viaToken && viaToken.error).toBe("CONFLICT");
    expect("error" in viaPlaceholder && viaPlaceholder.error).toBe("CONFLICT");
    expect((await memberRow(ws.id, owner.id))?.role).toBe("OWNER");
  });

  it("refuses transferring ownership to yourself", async () => {
    const owner = await makeUser("owner");
    const company = await makeCompany("Self Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);

    const r = await transferWorkspaceOwnership(prisma, ws.id, owner.id, owner.id);

    expect("error" in r && r.error).toBe("SELF_ACTION");
    expect((await memberRow(ws.id, owner.id))?.role).toBe("OWNER");
  });

  it("audits the transfer the way member role changes are audited (PermissionAuditLog ROLE_CHANGE)", async () => {
    const owner = await makeUser("owner");
    const target = await makeUser("target");
    const company = await makeCompany("Audit Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    const targetMembership = await addWorkspaceMember(ws.id, target.id, "MEMBER", new Date());

    await transferWorkspaceOwnership(prisma, ws.id, owner.id, target.id);

    const audit = await prisma.permissionAuditLog.findFirst({
      where: { workspaceId: ws.id, action: "ROLE_CHANGE", roleAction: "ownership_transferred" },
    });
    expect(audit).not.toBeNull();
    expect(audit?.actorId).toBe(owner.id);
    expect(audit?.targetId).toBe(targetMembership.id);
    expect(audit?.resourceType).toBe("WORKSPACE");
  });
});

describe("platform-admin archival of a sole owner (T141, R35)", () => {
  const actor = { id: "admin-actor", email: "actor@ownership.test", name: "Actor" };

  it("is refused with SOLE_OWNER when the user is the sole owner of a workspace with other active members — and nothing changes", async () => {
    const owner = await makeUser("owner");
    const member = await makeUser("member");
    const company = await makeCompany("Block Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, member.id, "MEMBER", new Date());

    const r = await archiveUser(prisma, owner.id, { reassignments: [] }, actor);

    expect("error" in r && r.error).toBe("SOLE_OWNER");
    if (!("error" in r)) return;
    const details = "details" in r ? (r.details as { workspaces?: { workspaceId: string }[] }) : undefined;
    expect(details?.workspaces?.map((w) => w.workspaceId)).toContain(ws.id);

    const row = await prisma.user.findUnique({ where: { id: owner.id } });
    expect(row?.deletedAt).toBeNull();
    expect((await memberRow(ws.id, owner.id))?.isActive).toBe(true);
  });

  it("is refused with SOLE_OWNER when the user is the sole owner of a company with other members", async () => {
    const owner = await makeUser("owner");
    const member = await makeUser("member");
    const company = await makeCompany("CoBlock Co", owner.id);
    await addCompanyMember(company.id, member.id, "MEMBER", new Date());

    const r = await archiveUser(prisma, owner.id, { reassignments: [] }, actor);

    expect("error" in r && r.error).toBe("SOLE_OWNER");
    if (!("error" in r)) return;
    const details = "details" in r ? (r.details as { companies?: { companyId: string }[] }) : undefined;
    expect(details?.companies?.map((c) => c.companyId)).toContain(company.id);
  });

  it("a pending invitee is not another active member: a sole owner whose workspace has only a pending invitee can be archived", async () => {
    const owner = await makeUser("owner");
    const pending = await makeUser("pending", { placeholder: true });
    const company = await makeCompany("OnlyPending Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, pending.id, "MEMBER", new Date(), { pending: true });

    const r = await archiveUser(prisma, owner.id, { reassignments: [] }, actor);

    expect("error" in r).toBe(false);
    const row = await prisma.user.findUnique({ where: { id: owner.id } });
    expect(row?.deletedAt).not.toBeNull();
  });

  it("archival proceeds when the sole-owned workspace has no other active members", async () => {
    const owner = await makeUser("owner");
    const company = await makeCompany("Empty Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);

    const r = await archiveUser(prisma, owner.id, { reassignments: [] }, actor);

    expect("error" in r).toBe(false);
    const row = await prisma.user.findUnique({ where: { id: owner.id } });
    expect(row?.deletedAt).not.toBeNull();
    expect((await memberRow(ws.id, owner.id))?.isActive).toBe(false);
  });
});

describe("provider-side deletion of a sole owner (T141, R35)", () => {
  it("promotes the longest-standing active ADMIN of a company and alerts platform admins", async () => {
    const owner = await makeUser("owner");
    const platformAdmin = await makeUser("platform", { systemAdmin: true });
    const adminEarly = await makeUser("adminEarly");
    const adminLate = await makeUser("adminLate");
    const company = await makeCompany("Handover Co", owner.id);
    const day = 24 * 60 * 60 * 1000;
    await addCompanyMember(company.id, adminEarly.id, "ADMIN", new Date(Date.now() - 10 * day));
    await addCompanyMember(company.id, adminLate.id, "ADMIN", new Date(Date.now() - 2 * day));

    const r = await applyProviderAccountClosure(prisma, owner.id);
    expect("data" in r && r.data.anonymised).toBe(true);

    const early = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: adminEarly.id } },
    });
    const late = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: adminLate.id } },
    });
    expect(early?.role).toBe("OWNER");
    expect(late?.role).toBe("ADMIN");

    const alerts = dispatchNotificationMock.mock.calls.map((call) => call[1] as { typeKey: string; userId: string });
    expect(new Set(alerts.map((alert) => alert.typeKey))).toEqual(new Set(["system.sole_owner_promoted"]));
    // In an own installation the new owner is an administrator too, and is told with the others.
    const told = HAS_CLOUD_TREE ? [platformAdmin.id] : [platformAdmin.id, adminEarly.id];
    expect(alerts.map((alert) => alert.userId).sort()).toEqual(told.sort());

    // A company with other members is never queued for purge behind this.
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt).toBeNull();
  });

  it("when there is no admin, the longest-standing active member is promoted", async () => {
    const owner = await makeUser("owner");
    const memberEarly = await makeUser("memberEarly");
    const memberLate = await makeUser("memberLate");
    const company = await makeCompany("NoAdmin Co", owner.id);
    const day = 24 * 60 * 60 * 1000;
    await addCompanyMember(company.id, memberLate.id, "MEMBER", new Date(Date.now() - 3 * day));
    await addCompanyMember(company.id, memberEarly.id, "MEMBER", new Date(Date.now() - 9 * day));

    await applyProviderAccountClosure(prisma, owner.id);

    const early = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: memberEarly.id } },
    });
    const late = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: memberLate.id } },
    });
    expect(early?.role).toBe("OWNER");
    expect(late?.role).toBe("MEMBER");
  });

  it("promotes the longest-standing admin of a workspace and moves the built-in Owner roleId", async () => {
    const owner = await makeUser("owner");
    const adminEarly = await makeUser("wsAdminEarly");
    const adminLate = await makeUser("wsAdminLate");
    const company = await makeCompany("WsHandover Co", owner.id);
    const { ws, ownerRoleId } = await makeWorkspace(company.id, owner.id);
    const day = 24 * 60 * 60 * 1000;
    await addWorkspaceMember(ws.id, adminLate.id, "ADMIN", new Date(Date.now() - 1 * day));
    await addWorkspaceMember(ws.id, adminEarly.id, "ADMIN", new Date(Date.now() - 5 * day));

    await applyProviderAccountClosure(prisma, owner.id);

    const early = await memberRow(ws.id, adminEarly.id);
    const late = await memberRow(ws.id, adminLate.id);
    expect(early?.role).toBe("OWNER");
    expect(early?.roleId).toBe(ownerRoleId);
    expect(late?.role).toBe("ADMIN");
  });

  it("a co-owned company is left with its other owner — no promotion, no alert", async () => {
    const owner = await makeUser("owner");
    const coOwner = await makeUser("coOwner");
    const company = await makeCompany("CoOwned Co", owner.id);
    await addCompanyMember(company.id, coOwner.id, "OWNER", new Date());

    await applyProviderAccountClosure(prisma, owner.id);

    const co = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: coOwner.id } },
    });
    expect(co?.role).toBe("OWNER");
    expect(dispatchNotificationMock).not.toHaveBeenCalled();
  });

  it("a pending invitee is never promoted — the longest-standing accepted member succeeds", async () => {
    const owner = await makeUser("owner");
    const pending = await makeUser("pending", { placeholder: true });
    const member = await makeUser("member");
    const company = await makeCompany("PendingPromo Co", owner.id);
    await addCompanyMember(company.id, pending.id, "ADMIN", new Date(Date.now() - 20 * 24 * 60 * 60 * 1000), { pending: true });
    await addCompanyMember(company.id, member.id, "MEMBER", new Date());

    await applyProviderAccountClosure(prisma, owner.id);

    const pendingRow = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: pending.id } },
    });
    const memberRowAfter = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: member.id } },
    });
    expect(pendingRow?.role).toBe("ADMIN");
    expect(memberRowAfter?.role).toBe("OWNER");
  });

  it("no alert when nobody is left to promote", async () => {
    const owner = await makeUser("owner");
    const company = await makeCompany("Alone Co", owner.id);
    await makeWorkspace(company.id, owner.id);

    await applyProviderAccountClosure(prisma, owner.id);

    expect(dispatchNotificationMock).not.toHaveBeenCalled();
  });

  it("closeAccount (self-service) still refuses a sole owner — promotion never bypasses the gate", async () => {
    const owner = await makeUser("owner");
    const member = await makeUser("member");
    const company = await makeCompany("Gate Co", owner.id);
    await addCompanyMember(company.id, member.id, "MEMBER", new Date());

    const r = await closeAccount(prisma, owner.id, { confirmEmail: owner.email });

    expect("error" in r && r.error).toBe("SOLE_OWNER");
    expect(dispatchNotificationMock).not.toHaveBeenCalled();
    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: company.id, userId: member.id } },
    });
    expect(row?.role).toBe("MEMBER");
  });
});

describe("company owner-role rules (T141, R35)", () => {
  let ownerId: string;
  let adminId: string;
  let memberId: string;
  let companyId: string;

  beforeEach(async () => {
    // As after the setup of an installation: its owner administrates it.
    const owner = await makeUser("coOwner", { systemAdmin: true });
    const admin = await makeUser("coAdmin");
    const member = await makeUser("coMember");
    ownerId = owner.id;
    adminId = admin.id;
    memberId = member.id;
    const co = await prisma.company.create({
      data: { name: "Rules Co", slug: `rules-${sfx()}` },
    });
    await prisma.companyMember.create({
      data: { companyId: co.id, userId: ownerId, role: "OWNER", isActive: true },
    });
    companyId = co.id;
    await addCompanyMember(companyId, adminId, "ADMIN", new Date());
    await addCompanyMember(companyId, memberId, "MEMBER", new Date());
  });

  it("an admin cannot grant the owner role to another member", async () => {
    const r = await companyMembers.updateMember(prisma, companyId, memberId, { role: "OWNER" }, adminId);
    expect("error" in r && r.error).toBe("FORBIDDEN");
    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: memberId } },
    });
    expect(row?.role).toBe("MEMBER");
  });

  it("an admin cannot grant themselves the owner role", async () => {
    const r = await companyMembers.updateMember(prisma, companyId, adminId, { role: "OWNER" }, adminId);
    expect("error" in r && r.error).toBe("FORBIDDEN");
    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: adminId } },
    });
    expect(row?.role).toBe("ADMIN");
  });

  it("an admin cannot demote an owner — themselves or anyone else", async () => {
    const other = await companyMembers.updateMember(prisma, companyId, ownerId, { role: "ADMIN" }, adminId);
    expect("error" in other && other.error).toBe("FORBIDDEN");

    const self = await companyMembers.updateMember(prisma, companyId, ownerId, { role: "MEMBER" }, adminId);
    expect("error" in self && self.error).toBe("FORBIDDEN");

    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: ownerId } },
    });
    expect(row?.role).toBe("OWNER");
  });

  it("an admin cannot remove an owner", async () => {
    const r = await companyMembers.removeMember(prisma, companyId, ownerId, adminId);
    expect("error" in r && r.error).toBe("FORBIDDEN");
    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: ownerId } },
    });
    expect(row?.isActive).toBe(true);
  });

  it("the owner can still grant a second owner, and demote or remove one while another remains", async () => {
    const grant = await companyMembers.updateMember(prisma, companyId, memberId, { role: "OWNER" }, ownerId);
    expect("data" in grant).toBe(true);

    const demote = await companyMembers.updateMember(prisma, companyId, memberId, { role: "ADMIN" }, ownerId);
    expect("data" in demote).toBe(true);

    const grantAgain = await companyMembers.updateMember(prisma, companyId, memberId, { role: "OWNER" }, ownerId);
    expect("data" in grantAgain).toBe(true);
    const remove = await companyMembers.removeMember(prisma, companyId, memberId, ownerId);
    expect("data" in remove).toBe(true);
  });

  it("the LAST_OWNER guard stays intact: the last owner cannot be demoted or removed", async () => {
    const demote = await companyMembers.updateMember(prisma, companyId, ownerId, { role: "ADMIN" }, ownerId);
    expect("error" in demote && demote.error).toBe("LAST_OWNER");

    const remove = await companyMembers.removeMember(prisma, companyId, ownerId, ownerId);
    expect("error" in remove && remove.error).toBe("LAST_OWNER");
  });

  it("the pending-invite refusal stays intact: an admin cannot activate a pending invite", async () => {
    const pendingUser = await makeUser("coPending");
    await addCompanyMember(companyId, pendingUser.id, "MEMBER", new Date(), { pending: true });

    const r = await companyMembers.updateMember(
      prisma,
      companyId,
      pendingUser.id,
      { isActive: true },
      adminId,
    );
    expect("error" in r && r.error).toBe("CONFLICT");
  });
});

describe("review cases: other doors to the owner role (R35, gap S13)", () => {
  async function world() {
    const owner = await makeUser("rvOwner");
    const admin = await makeUser("rvAdmin");
    const company = await makeCompany("Review Co", owner.id);
    await addCompanyMember(company.id, admin.id, "ADMIN", new Date("2024-02-01"));
    return { ownerId: owner.id, adminId: admin.id, companyId: company.id };
  }

  it("an admin cannot ADD a person as owner; an owner can", async () => {
    const { ownerId, adminId, companyId } = await world();
    const newcomer = await makeUser("rvNewcomer");

    const refused = await companyMembers.addMember(prisma, companyId, { userId: newcomer.id, role: "OWNER" }, adminId);
    expect(refused).toMatchObject({ error: "FORBIDDEN" });
    expect(
      await prisma.companyMember.findUnique({ where: { companyId_userId: { companyId, userId: newcomer.id } } }),
    ).toBeNull();

    const allowed = await companyMembers.addMember(prisma, companyId, { userId: newcomer.id, role: "OWNER" }, ownerId);
    expect("data" in allowed).toBe(true);
  });

  it("an admin cannot INVITE a person as owner", async () => {
    const { adminId, companyId } = await world();

    const refused = await companyMembers.inviteMember(
      prisma,
      companyId,
      { email: `rv-invitee-${sfx()}@ownership.test`, role: "OWNER" },
      adminId,
    );

    expect(refused).toMatchObject({ error: "FORBIDDEN" });
    expect(await prisma.companyMember.count({ where: { companyId, role: "OWNER" } })).toBe(1);
  });

  it("an admin cannot switch an owner off", async () => {
    const { ownerId, adminId, companyId } = await world();
    const second = await makeUser("rvSecondOwner");
    await addCompanyMember(companyId, second.id, "OWNER", new Date("2024-03-01"));

    const refused = await companyMembers.updateMember(prisma, companyId, second.id, { isActive: false }, adminId);

    expect(refused).toMatchObject({ error: "FORBIDDEN" });
    const row = await prisma.companyMember.findUniqueOrThrow({ where: { companyId_userId: { companyId, userId: second.id } } });
    expect(row.isActive).toBe(true);
    void ownerId;
  });

  it("the last active owner cannot be switched off, even by themselves", async () => {
    const { ownerId, companyId } = await world();

    const refused = await companyMembers.updateMember(prisma, companyId, ownerId, { isActive: false }, ownerId);

    expect(refused).toMatchObject({ error: "LAST_OWNER" });
  });
});

describe("review cases: two transfers at once (R35)", () => {
  it("leave exactly one owner, and the loser is told it did not happen", async () => {
    const owner = await makeUser("raceOwner");
    const company = await makeCompany("Race Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    const a = await makeUser("raceA");
    const b = await makeUser("raceB");
    await addWorkspaceMember(ws.id, a.id, "MEMBER", new Date("2024-02-01"));
    await addWorkspaceMember(ws.id, b.id, "MEMBER", new Date("2024-03-01"));

    const results = await Promise.all([
      transferWorkspaceOwnership(prisma, ws.id, owner.id, a.id),
      transferWorkspaceOwnership(prisma, ws.id, owner.id, b.id),
    ]);

    const owners = await prisma.workspaceMember.findMany({ where: { workspaceId: ws.id, role: "OWNER" } });
    expect(owners).toHaveLength(1);
    expect(results.filter((r) => "data" in r)).toHaveLength(1);
    expect(results.filter((r) => "error" in r)).toHaveLength(1);
  });
});

describe("POST /workspaces/:workspaceId/transfer-ownership (route)", () => {
  let app: FastifyInstance;
  let actingUserId = "";
  let actingAuthKind: "clerk" | "machine" = "clerk";

  beforeAll(async () => {
    app = Fastify();
    app.decorate("prisma", prisma);
    app.decorateRequest("user", null);
    app.decorateRequest("authKind", null);
    app.addHook("onRequest", async (request) => {
      request.user = actingUserId
        ? await prisma.user.findUnique({ where: { id: actingUserId } })
        : null;
      request.authKind = request.user ? actingAuthKind : null;
    });
    await app.register(workspacesRoute);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("401 without a user", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/workspaces/x/transfer-ownership",
      payload: { userId: "someone" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("403 for an assistant/internal (machine) token, even for the workspace owner", async () => {
    const owner = await makeUser("routeOwner");
    const target = await makeUser("routeTarget");
    const company = await makeCompany("Route Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, target.id, "MEMBER", new Date());

    actingUserId = owner.id;
    actingAuthKind = "machine";
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${ws.id}/transfer-ownership`,
      payload: { userId: target.id },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
    expect((await memberRow(ws.id, owner.id))?.role).toBe("OWNER");
  });

  it("the owner transfers via the route and the roles swap", async () => {
    const owner = await makeUser("routeOwner2");
    const target = await makeUser("routeTarget2");
    const company = await makeCompany("Route2 Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, target.id, "MEMBER", new Date());

    actingUserId = owner.id;
    actingAuthKind = "clerk";
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${ws.id}/transfer-ownership`,
      payload: { userId: target.id },
    });

    expect(res.statusCode).toBe(200);
    expect((await memberRow(ws.id, target.id))?.role).toBe("OWNER");
    expect((await memberRow(ws.id, owner.id))?.role).toBe("ADMIN");
  });

  it("403 for a non-owner member", async () => {
    const owner = await makeUser("routeOwner3");
    const admin = await makeUser("routeAdmin3");
    const target = await makeUser("routeTarget3");
    const company = await makeCompany("Route3 Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, admin.id, "ADMIN", new Date());
    await addWorkspaceMember(ws.id, target.id, "MEMBER", new Date());

    actingUserId = admin.id;
    actingAuthKind = "clerk";
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${ws.id}/transfer-ownership`,
      payload: { userId: target.id },
    });

    expect(res.statusCode).toBe(403);
    expect((await memberRow(ws.id, target.id))?.role).toBe("MEMBER");
  });

  it("404 for a missing workspace and 409 for a pending-invitee target", async () => {
    const owner = await makeUser("routeOwner4");
    const pending = await makeUser("routePending4");
    const company = await makeCompany("Route4 Co", owner.id);
    const { ws } = await makeWorkspace(company.id, owner.id);
    await addWorkspaceMember(ws.id, pending.id, "MEMBER", new Date(), { pending: true });

    actingUserId = owner.id;
    actingAuthKind = "clerk";

    const missing = await app.inject({
      method: "POST",
      url: "/workspaces/does-not-exist/transfer-ownership",
      payload: { userId: owner.id },
    });
    expect(missing.statusCode).toBe(404);

    const pend = await app.inject({
      method: "POST",
      url: `/workspaces/${ws.id}/transfer-ownership`,
      payload: { userId: pending.id },
    });
    expect(pend.statusCode).toBe(409);
  });
});
