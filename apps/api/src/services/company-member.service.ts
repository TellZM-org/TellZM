import type { Prisma, PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import type {
  AddCompanyMemberInput,
  CompanyMemberDTO,
  CompanyMemberRole,
  ConfirmLeavingInput,
  UpdateCompanyMemberInput,
} from "@axon/shared-types";
import type { DetailedError } from "../lib/service-result.js";
import { archiveUser } from "./admin/user-archival.service.js";
import { isLastAdministrator } from "./installation.service.js";
import { leaveWithWorkspaces, refuseLeaving, takeOverWorkspaces, type LeaveCompanyRefusal } from "./leave-company.service.js";
import { projectAccessChanged, workspacesReachedByCompany } from "./project-access/index.js";
import { getVisiblePeopleOfCompany, seesPerson, withoutAddress } from "./visible-people.service.js";
import {
  isOwnInstallation,
  makeOwnerAdministrator,
  revokeOwnerAdministratorIfNoLongerOwner,
} from "./installation.service.js";
import { assertCanCreate } from "../edition/entitlements.js";
import {
  assertSeatChargeConfirmed,
  countSeatCapAdds,
  scheduleSeatSync,
} from "../edition/entitlements.js";
import {
  issueInviteToken,
  isPendingInvite,
  withdrawCompanyInvite,
} from "./invite.service.js";

type ServiceError = {
  error: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "LAST_OWNER" | "VALIDATION";
  message: string;
};
type ServiceOk<T> = { data: T };

async function callerRole(
  prisma: PrismaClient,
  companyId: string,
  userId: string,
): Promise<CompanyMemberRole | null> {
  const m = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId } },
  });
  if (!m || !m.isActive) return null;
  return m.role as CompanyMemberRole;
}

function isAdminOrOwner(role: CompanyMemberRole | null): boolean {
  return role === "OWNER" || role === "ADMIN";
}

/** Granting or removing the owner role — through update, add or invite — is
 *  the owner's alone (spec 078 phase 8, research R35, gap S13). */
const OWNER_ROLE_REFUSAL: ServiceError = {
  error: "FORBIDDEN",
  message: "Only the company OWNER can grant or remove the owner role",
};

/**
 * Where the company is the whole installation, taking somebody out of it takes away everything (spec 081,
 * FR-025): they are archived, which ends their sessions, connections and assistants, and is undone by
 * an administrator in the list of users. Not on the cloud, and not for somebody who is still in another company.
 * Returns the refusal, or whether the person was archived: then the memberships in workspaces ended with the account.
 */
async function endAccount(
  prisma: PrismaClient,
  redis: Redis | null,
  companyId: string,
  userId: string,
  actorId: string,
): Promise<ServiceError | { archived: boolean }> {
  if (!(await isOnlyCompany(prisma, companyId, userId))) return { archived: false };
  if (actorId === userId) {
    return { error: "CONFLICT", message: "To leave this installation, close your account in your account settings" };
  }
  const actor = await prisma.user.findUniqueOrThrow({
    where: { id: actorId },
    select: { id: true, email: true, name: true },
  });
  const result = await archiveUser(prisma, userId, { reassignments: [] }, actor, undefined, redis);
  return "error" in result ? { error: "CONFLICT", message: result.message } : { archived: true };
}

/** Ends a membership of the company with those of its workspaces, after the list of them was confirmed (spec 088). */
async function endMembership<T>(
  prisma: PrismaClient,
  redis: Redis | null,
  leaving: Parameters<typeof refuseLeaving>[1],
  change: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<{ value: T } | ServiceError | LeaveCompanyRefusal> {
  const { companyId, userId, actorId } = leaving;
  // Somebody who cannot leave this installation is not asked about its workspaces first.
  const cannotLeave = actorId === userId && (await isOnlyCompany(prisma, companyId, userId));
  const refusal = cannotLeave ? null : await refuseLeaving(prisma, leaving);
  if (refusal) return refusal;
  if (await isOnlyCompany(prisma, companyId, userId)) {
    // Asked before the workspaces change hands: this account cannot end at all.
    const person = await prisma.user.findUnique({ where: { id: userId }, select: { isSystemAdmin: true } });
    if (person?.isSystemAdmin && (await isLastAdministrator(prisma, userId))) return { error: "CONFLICT", message: "The last administrator of the installation cannot be removed" };
    await takeOverWorkspaces(prisma, leaving);
  }
  const account = await endAccount(prisma, redis, companyId, userId, actorId);
  if ("error" in account) return account;
  return account.archived ? { value: await prisma.$transaction(change) } : leaveWithWorkspaces(prisma, leaving, change);
}

async function isOnlyCompany(prisma: PrismaClient, companyId: string, userId: string): Promise<boolean> {
  if (!isOwnInstallation()) return false;
  const others = await prisma.companyMember.count({
    where: { userId, isActive: true, companyId: { not: companyId }, company: { deletedAt: null } },
  });
  return others === 0;
}

async function toDTO(
  prisma: PrismaClient,
  row: {
    id: string;
    companyId: string;
    userId: string;
    role: string;
    isActive: boolean;
    joinedAt: Date;
    inviteTokenHash?: string | null;
    inviteExpiresAt?: Date | null;
  },
): Promise<CompanyMemberDTO> {
  const u = await prisma.user.findUnique({
    where: { id: row.userId },
    select: { id: true, name: true, email: true, clerkId: true },
  });
  // clerkId decides "pending" and stays out of the response.
  const { clerkId, ...userPublic } = u ?? { id: row.userId, name: null, email: "", clerkId: "" };
  return {
    id: row.id,
    companyId: row.companyId,
    userId: row.userId,
    role: row.role as CompanyMemberRole,
    isActive: row.isActive,
    joinedAt: row.joinedAt.toISOString(),
    pending: isPendingInvite({ inviteTokenHash: row.inviteTokenHash ?? null, user: { clerkId } }),
    inviteExpiresAt: row.inviteExpiresAt?.toISOString() ?? null,
    user: userPublic,
  };
}

export async function listMembers(
  prisma: PrismaClient,
  companyId: string,
  actorId: string,
): Promise<ServiceOk<CompanyMemberDTO[]> | ServiceError> {
  const role = await callerRole(prisma, companyId, actorId);
  if (!role) return { error: "NOT_FOUND", message: "Company not found" };
  // Active members, plus invites nobody has answered yet: an invited existing
  // user is inactive until they accept and must still be listed, or nobody
  // could see, resend or withdraw the invite (feature 078, T142).
  const rows = await prisma.companyMember.findMany({
    where: { companyId, OR: [{ isActive: true }, { isActive: false, inviteTokenHash: { not: null } }] },
    orderBy: { joinedAt: "asc" },
  });
  const visible = await getVisiblePeopleOfCompany(prisma, actorId, companyId);
  const dtos = await Promise.all(rows.filter((r) => seesPerson(visible, r.userId)).map((r) => toDTO(prisma, r)));
  return { data: dtos.map((dto) => ({ ...dto, user: withoutAddress(visible, dto.user) })) };
}

/**
 * Add an existing account to a company, by user id (T238).
 *
 * This used to create an active member at once; since the owner decision of
 * 2026-12-13 it is an INVITE: the row is created pending-inactive with a
 * token, and the person is in only once they accept — an account accepts
 * before joining, exactly like an email invitee. T229: the same seat-charge
 * confirmation and company-row lock the invite flow uses apply here too,
 * because the accepted invite adds the same billable seat.
 *
 * Returns the issued token (EMAIL LINK ONLY) and `pending: true`.
 */
export async function addMember(
  prisma: PrismaClient,
  companyId: string,
  input: AddCompanyMemberInput,
  actorId: string,
): Promise<ServiceOk<{ member: CompanyMemberDTO; pending: boolean; token: string }> | ServiceError | DetailedError> {
  const role = await callerRole(prisma, companyId, actorId);
  if (!isAdminOrOwner(role)) return { error: "FORBIDDEN", message: "Requires Company ADMIN or OWNER" };
  // Every door to the owner role is the owner's alone (R35, gap S13): adding
  // someone as OWNER is granting the owner role.
  if (input.role === "OWNER" && role !== "OWNER") return OWNER_ROLE_REFUSAL;

  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, email: true, clerkId: true, deletedAt: true },
  });
  if (!user) return { error: "NOT_FOUND", message: "User not found" };
  if (user.deletedAt !== null) return { error: "FORBIDDEN", message: "Cannot invite an archived user" };

  const existing = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId: input.userId } },
  });
  if (existing && existing.isActive) {
    return { error: "CONFLICT", message: "User is already a member" };
  }

  return issueCompanyInvite(
    prisma,
    companyId,
    { user: { id: user.id, email: user.email, clerkId: user.clerkId }, email: user.email.trim().toLowerCase() },
    input.role,
    input.confirmSeatCharge,
    actorId,
  );
}

export async function updateMember(
  prisma: PrismaClient,
  companyId: string,
  targetUserId: string,
  input: UpdateCompanyMemberInput,
  actorId: string,
  redis: Redis | null = null,
): Promise<ServiceOk<CompanyMemberDTO> | ServiceError | LeaveCompanyRefusal> {
  const role = await callerRole(prisma, companyId, actorId);
  if (!isAdminOrOwner(role)) return { error: "FORBIDDEN", message: "Requires Company ADMIN or OWNER" };

  const existing = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId: targetUserId } },
    include: { user: { select: { clerkId: true, deletedAt: true } } },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Member not found" };

  // Only the invitee accepts an invite: an admin can change a pending
  // invite's role, resend it or withdraw it, not switch it on or off
  // (feature 078, T142).
  if (input.isActive !== undefined && isPendingInvite(existing)) {
    return {
      error: "CONFLICT",
      message: "This person has not accepted the invite yet. Resend or withdraw the invite instead.",
    };
  }

  // Owner-role changes are the OWNER's alone (spec 078 phase 8, R35): only a
  // company OWNER may grant the owner role (to anyone, themselves included)
  // or take it away (from anyone, themselves included). An ADMIN attempting
  // either — on themselves or on anyone else — is refused.
  // Switching an owner off takes the role away in effect, so it counts.
  const switchesOwnerOff = existing.role === "OWNER" && input.isActive === false;
  const touchesOwnerRole: boolean =
    input.role === "OWNER" || (input.role !== undefined && existing.role === "OWNER") || switchesOwnerOff;
  if (touchesOwnerRole && role !== "OWNER") return OWNER_ROLE_REFUSAL;

  // LAST_OWNER guard: on a demotion, and on switching the last owner off.
  const demotesOwner = input.role !== undefined && input.role !== "OWNER" && existing.role === "OWNER";
  if (demotesOwner || switchesOwnerOff) {
    const otherOwners = await prisma.companyMember.count({
      where: { companyId, role: "OWNER", isActive: true, userId: { not: targetUserId } },
    });
    if (otherOwners === 0) {
      return {
        error: "LAST_OWNER",
        message: demotesOwner ? "Cannot demote the last OWNER" : "Cannot deactivate the last OWNER",
      };
    }
  }

  if (input.isActive === true && existing.user.deletedAt && isOwnInstallation()) {
    return { error: "CONFLICT", message: "This person was removed. An administrator can restore them in the list of users." };
  }

  const change = async (tx: Prisma.TransactionClient) => {
    const row = await tx.companyMember.update({
      where: { companyId_userId: { companyId, userId: targetUserId } },
      data: {
        ...(input.role !== undefined ? { role: input.role } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
    });
    if (input.role === "OWNER") await makeOwnerAdministrator(tx, targetUserId);
    if (demotesOwner || switchesOwnerOff) {
      await revokeOwnerAdministratorIfNoLongerOwner(tx, targetUserId);
    }
    return row;
  };
  const saved = input.isActive === false && existing.isActive
    ? await endMembership(prisma, redis, { companyId, userId: targetUserId, actorId, actorOwnsCompany: role === "OWNER", confirm: input }, change)
    : { value: await prisma.$transaction(change) };
  if ("error" in saved) return saved;
  await scheduleSeatSync(companyId);
  return { data: await toDTO(prisma, saved.value) };
}

export async function removeMember(
  prisma: PrismaClient,
  companyId: string,
  targetUserId: string,
  actorId: string,
  redis: Redis | null = null,
  confirm: ConfirmLeavingInput = {},
): Promise<ServiceOk<{ ok: true }> | ServiceError | LeaveCompanyRefusal> {
  const role = await callerRole(prisma, companyId, actorId);
  if (!isAdminOrOwner(role)) return { error: "FORBIDDEN", message: "Requires Company ADMIN or OWNER" };

  const existing = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId: targetUserId } },
    include: { user: { select: { clerkId: true } } },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Member not found" };

  // Removing an OWNER is the OWNER's decision (spec 078 phase 8, R35): an
  // ADMIN cannot remove an owner — themselves or anyone else — nor withdraw
  // an owner's invitation. The LAST_OWNER guard below still stops any owner
  // removal that would orphan the company.
  if (existing.role === "OWNER" && role !== "OWNER") {
    return {
      error: "FORBIDDEN",
      message: "Only the company OWNER can remove an owner",
    };
  }

  // A still-PENDING invite is withdrawn, not deactivated (spec 078 phase 8):
  // the row is removed, the token dies with it, an orphaned placeholder user
  // is removed and seats are re-synced (withdrawCompanyInvite).
  if (isPendingInvite(existing)) {
    const withdrawn = await withdrawCompanyInvite(prisma, companyId, targetUserId);
    if ("error" in withdrawn) {
      return withdrawn.error === "NOT_FOUND"
        ? { error: "NOT_FOUND", message: "Member not found" }
        : { error: "CONFLICT", message: withdrawn.message };
    }
    return { data: { ok: true } };
  }

  if (existing.role === "OWNER") {
    const otherOwners = await prisma.companyMember.count({
      where: { companyId, role: "OWNER", isActive: true, userId: { not: targetUserId } },
    });
    if (otherOwners === 0) return { error: "LAST_OWNER", message: "Cannot remove the last OWNER" };
  }

  const leaving = { companyId, userId: targetUserId, actorId, actorOwnsCompany: role === "OWNER", confirm };
  const saved = await endMembership(prisma, redis, leaving, async (tx) => {
    await tx.companyMember.update({
      where: { companyId_userId: { companyId, userId: targetUserId } },
      data: { isActive: false },
    });
    if (existing.role === "OWNER") {
      await revokeOwnerAdministratorIfNoLongerOwner(tx, targetUserId);
    }
  });
  if ("error" in saved) return saved;
  for (const workspaceId of await workspacesReachedByCompany(prisma, companyId)) await projectAccessChanged({ workspaceId });
  await scheduleSeatSync(companyId);
  return { data: { ok: true } };
}

/**
 * A member removes themselves from a company.
 *
 * removeMember() requires ADMIN or OWNER, so an ordinary member had no way out
 * — they had to find an admin to remove them. This is the same gap that existed
 * for workspaces ("You can't remove yourself — leave the workspace instead",
 * pointing at a leave endpoint that did not exist) and it is closed the same way.
 *
 * Deactivates rather than deleting, matching removeMember, so an admin can
 * reinstate someone who left by mistake. Never touches archivedAt — per the
 * schema that field belongs to user-level archival and must survive an
 * archive/un-archive round trip untouched.
 */
export async function leaveCompany(
  prisma: PrismaClient,
  companyId: string,
  userId: string,
  confirm: ConfirmLeavingInput = {},
): Promise<ServiceOk<{ ok: true }> | ServiceError | LeaveCompanyRefusal> {
  const company = await prisma.company.findFirst({
    where: { id: companyId, deletedAt: null },
    select: { id: true },
  });
  if (!company) return { error: "NOT_FOUND", message: "Company not found" };

  const membership = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId } },
  });
  if (!membership || !membership.isActive) {
    return { error: "NOT_FOUND", message: "You're not an active member of this company" };
  }

  // Same rule removeMember enforces: a company must never be left with nobody
  // able to administer it.
  if (membership.role === "OWNER") {
    const otherOwners = await prisma.companyMember.count({
      where: { companyId, role: "OWNER", isActive: true, userId: { not: userId } },
    });
    if (otherOwners === 0) {
      return {
        error: "LAST_OWNER",
        message: "You're the last owner — transfer ownership before leaving",
      };
    }
  }

  const saved = await endMembership(prisma, null, { companyId, userId, actorId: userId, actorOwnsCompany: false, confirm }, (tx) =>
    tx.companyMember.update({ where: { companyId_userId: { companyId, userId } }, data: { isActive: false } }),
  );
  if ("error" in saved) return saved;
  for (const workspaceId of await workspacesReachedByCompany(prisma, companyId)) await projectAccessChanged({ workspaceId });
  await scheduleSeatSync(companyId);
  return { data: { ok: true } };
}

/**
 * Issue a company invite (spec 078 phase 8, T238).
 *
 * Shared by inviteMember (by email — creates a placeholder user when nobody
 * has that address yet) and addMember (by user id — T238 turned the direct
 * add into an invite). Both paths create a PENDING row: an existing user
 * waits INACTIVE until they accept, a placeholder keeps the historical
 * active row (seat counting reads pending state from the placeholder
 * clerkId). `pending` in the result is therefore always true — the caller
 * (and the screen) must never present the person as already added.
 *
 * T229: every path that can add a billable seat asks for the charge
 * confirmation (assertSeatChargeConfirmed) and serialises the cap re-check
 * and the create on the Company row (T082), so two simultaneous invites for
 * the last free seat cannot both pass.
 */
async function issueCompanyInvite(
  prisma: PrismaClient,
  companyId: string,
  target: { user: { id: string; email: string; clerkId: string } | null; email: string },
  role: CompanyMemberRole,
  confirmSeatCharge: boolean | undefined,
  actorId: string,
): Promise<
  ServiceOk<{ member: CompanyMemberDTO; /** EMAIL LINK ONLY — never an API response. */ token: string; pending: boolean }>
  | ServiceError
  | DetailedError
> {
  const { user, email } = target;

  // Re-inviting someone an admin previously removed sends a FRESH invite
  // (spec 078 phase 8): the row goes back to pending-inactive with a new
  // token, and the person is in only once they accept. Previously removed
  // members must not reappear as active without being asked.
  if (user) {
    const existing = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: user.id } },
    });
    // A new role over an open invitation for an owner takes the owner role away, like changing it would.
    const invitedAsOwner = existing?.role === "OWNER" && existing.inviteTokenHash !== null;
    if (invitedAsOwner && (await callerRole(prisma, companyId, actorId)) !== "OWNER") return OWNER_ROLE_REFUSAL;
    if (existing && !existing.isActive) {
      const adding = await countSeatCapAdds(prisma, companyId, { addUserIds: [user.id] });
      if (adding > 0) {
        const gate = await assertCanCreate(prisma, { companyId }, "seat", {
          adding,
          actorUserId: actorId,
        });
        if (!gate.ok) return gate.error;
        const chargeGate = await assertSeatChargeConfirmed(
          prisma,
          companyId,
          { addUserIds: [user.id] },
          confirmSeatCharge,
        );
        if (!chargeGate.ok) return chargeGate.error;
      }
      const issued = issueInviteToken();
      const reInvited = await prisma.companyMember.update({
        where: { companyId_userId: { companyId, userId: user.id } },
        data: {
          isActive: false,
          role,
          invitedAt: new Date(),
          inviteTokenHash: issued.tokenHash,
          inviteExpiresAt: issued.expiresAt,
        },
      });
      await scheduleSeatSync(companyId);
      return {
        data: { member: await toDTO(prisma, reInvited), pending: true, token: issued.token },
      };
    }
  }

  const inviteSeatInput = user ? { addUserIds: [user.id] } : { addEmails: [email] };

  const adding = await countSeatCapAdds(prisma, companyId, inviteSeatInput);
  if (adding > 0) {
    const gate = await assertCanCreate(prisma, { companyId }, "seat", {
      adding,
      actorUserId: actorId,
    });
    if (!gate.ok) return gate.error;
  }

  const chargeGate = await assertSeatChargeConfirmed(
    prisma,
    companyId,
    inviteSeatInput,
    confirmSeatCharge,
  );
  if (!chargeGate.ok) return chargeGate.error;

  // Serialize the cap-gate re-check and the create on the Company row (T082):
  // two simultaneous invites for the last free seat must not both pass the
  // gate. The loser re-reads occupancy after the winner committed and gets the
  // seat-limit refusal.
  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${companyId} FOR UPDATE`;

    const reAdding = await countSeatCapAdds(tx, companyId, inviteSeatInput);
    if (reAdding > 0) {
      const gate = await assertCanCreate(tx, { companyId }, "seat", {
        adding: reAdding,
        actorUserId: actorId,
      });
      if (!gate.ok) return { kind: "blocked" as const, error: gate.error };

      const reCharge = await assertSeatChargeConfirmed(
        tx,
        companyId,
        inviteSeatInput,
        confirmSeatCharge,
      );
      if (!reCharge.ok) return { kind: "blocked" as const, error: reCharge.error };
    }

    const invitee =
      user ??
      (await tx.user.create({
        data: { email, clerkId: `placeholder_${email}` },
      }));

    // Spec 078 phase 8: every invite carries a token + 14-day expiry. A
    // placeholder keeps isActive: true (seat counting reads pending state
    // from the placeholder clerkId); an existing user waits INACTIVE until
    // they accept.
    const isPlaceholder = invitee.clerkId.startsWith("placeholder_");
    const issued = issueInviteToken();
    const created = await tx.companyMember.create({
      data: {
        companyId,
        userId: invitee.id,
        role,
        isActive: isPlaceholder,
        invitedAt: new Date(),
        inviteTokenHash: issued.tokenHash,
        inviteExpiresAt: issued.expiresAt,
      },
    });

    return { kind: "created" as const, invitee, created, token: issued.token };
  });

  if (outcome.kind === "blocked") return outcome.error;

  await scheduleSeatSync(companyId);

  return {
    data: {
      member: await toDTO(prisma, outcome.created),
      pending: true,
      token: outcome.token,
    },
  };
}

/**
 * Invite someone to a company by email address.
 *
 * addMember takes a userId; this reaches anyone with an email — including
 * people who have not signed up yet (a placeholder user is created for them).
 * Workspaces have had an email invite all along; this mirrors that flow
 * rather than inventing a second mechanism, so a person invited to a company
 * and to a workspace goes through the same lifecycle.
 *
 * `pending` is true for every invite (T238): an existing account accepts
 * before joining, exactly like a placeholder does.
 */
export async function inviteMember(
  prisma: PrismaClient,
  companyId: string,
  input: { email: string; role: CompanyMemberRole; confirmSeatCharge?: boolean },
  actorId: string,
): Promise<
  ServiceOk<{ member: CompanyMemberDTO; pending: boolean; /** EMAIL LINK ONLY — never an API response. */ token: string }>
  | ServiceError
  | DetailedError
> {
  const role = await callerRole(prisma, companyId, actorId);
  if (!isAdminOrOwner(role)) return { error: "FORBIDDEN", message: "Requires Company ADMIN or OWNER" };
  // Inviting someone as OWNER is granting the owner role (R35, gap S13).
  if (input.role === "OWNER" && role !== "OWNER") return OWNER_ROLE_REFUSAL;

  const company = await prisma.company.findFirst({
    where: { id: companyId, deletedAt: null },
    select: { id: true },
  });
  if (!company) return { error: "NOT_FOUND", message: "Company not found" };

  const email = input.email.trim().toLowerCase();
  if (!email) return { error: "VALIDATION", message: "Email is required" };

  const existingUser = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
  });

  // Refuse an archived user before touching membership. findUnique-by-email has
  // no deletedAt filter, so without this an archived person gets a fresh active
  // CompanyMember row while still being unable to authenticate — listed as a
  // member but locked out. The workspace invite guards the same case.
  if (existingUser && existingUser.deletedAt !== null) {
    return { error: "FORBIDDEN", message: "Cannot invite an archived user" };
  }

  if (existingUser) {
    const existing = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: existingUser.id } },
    });
    if (existing && existing.isActive) {
      return { error: "CONFLICT", message: "User is already a member" };
    }
  }

  return issueCompanyInvite(
    prisma,
    companyId,
    { user: existingUser, email },
    input.role,
    input.confirmSeatCharge,
    actorId,
  );
}
