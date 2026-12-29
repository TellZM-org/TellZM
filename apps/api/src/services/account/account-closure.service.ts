/**
 * Account closure and owner company deletion (spec 078 T129, research R30).
 *
 * Accounts are closed by anonymising, not deleting: 73 required relations
 * point at the User row and would block a hard delete. Closing an account
 * removes the identity at the provider, replaces the email with a
 * non-routable placeholder (`closed+<id>@accounts.invalid`), clears name and
 * avatar, deactivates every company and workspace membership, releases the
 * seats (re-sync per company), and queues the personal workspace and any
 * sole-member company for purge by marking them deletedAt (the purge worker
 * reads that column; it anonymises companies that carry billing history).
 *
 * Self-service closure (closeAccount) is refused while the caller is the
 * only OWNER of a company that other people still belong to or that carries
 * a live subscription (409 SOLE_OWNER, companies listed). The provider's own
 * `user.deleted` event runs the same path minus the gate and minus the
 * provider call (the identity is already gone there) — the path is
 * idempotent, because closing an account deletes the identity and the
 * provider then sends exactly that event. On that event, when the deleted
 * user was the ONLY owner of a company or workspace that other active
 * members still belong to, the longest-standing active admin is promoted to
 * OWNER (with no admin, the longest-standing active member) in the same
 * transaction, and platform admins are alerted (spec 078 phase 8, R35).
 * Self-service closure keeps refusing a sole owner — a person can choose to
 * hand ownership over first; a provider deletion cannot ask.
 *
 * Company deletion (deleteCompany) is owner-only, refused with
 * SUBSCRIPTION_ACTIVE while a subscription is live, and soft-deletes the
 * company and its workspaces for the 30-day window.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type {
  CloseAccountInput,
  CloseAccountResponse,
  DeleteCompanyInput,
  DeleteCompanyResponse,
  SoleOwnerDetails,
} from "@axon/shared-types";
import { administers } from "../administrators.js";
import { softDeleteCompany } from "../company.service.js";
import { isLastAdministrator, isOwnInstallation, makeOwnerAdministrator } from "../installation.service.js";
import { scheduleSeatSyncForUserCompanies } from "../../edition/entitlements.js";
import { isPendingInvite } from "../invite.service.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { endUserAccess, endWorkspaces } from "../access-cutoff.service.js";
import { handleOwnerLeft, notifyOwnerLeft } from "../workflow/owner-left.service.js";
import { projectAccessChanged } from "../project-access/index.js";
import { deleteIdentity } from "../../edition/auth.js";
import { getPort } from "../../edition/registry.js";
import { purgeLocalAuthData } from "../auth/local-auth-cleanup.service.js";
import type { Redis } from "ioredis";

type ServiceError = {
  error: "NOT_FOUND" | "VALIDATION" | "SOLE_OWNER" | "LAST_ADMIN" | "FORBIDDEN" | "SUBSCRIPTION_ACTIVE" | "CLERK_ERROR";
  message: string;
  details?: SoleOwnerDetails;
};
type ServiceOk<T> = { data: T };

function anonymisedEmail(userId: string): string {
  return `closed+${userId}@accounts.invalid`;
}

/**
 * The companies that block closure: those where the caller is the only
 * active OWNER and other people still belong (active company members or
 * active members of the company's non-deleted workspaces) or a live
 * subscription exists. A co-owned company never blocks — the other owner
 * keeps it.
 */
async function soleOwnerBlockers(
  prisma: PrismaClient,
  userId: string,
): Promise<SoleOwnerDetails["companies"]> {
  const ownerships = await prisma.companyMember.findMany({
    where: {
      userId,
      role: "OWNER",
      isActive: true,
      company: { deletedAt: null },
    },
    select: { companyId: true, company: { select: { id: true, name: true } } },
  });

  const blockers: SoleOwnerDetails["companies"] = [];
  for (const ownership of ownerships) {
    const companyId = ownership.companyId;
    const [otherOwners, otherCompanyMembers, otherWorkspaceMembers, liveSub] = await Promise.all([
      prisma.companyMember.count({
        where: { companyId, role: "OWNER", isActive: true, userId: { not: userId } },
      }),
      prisma.companyMember.count({
        where: { companyId, isActive: true, userId: { not: userId } },
      }),
      prisma.workspaceMember.count({
        where: {
          isActive: true,
          userId: { not: userId },
          workspace: { companyId, deletedAt: null },
        },
      }),
      prisma.subscription.findFirst({ where: { companyId, endedAt: null }, select: { id: true } }),
    ]);
    if (otherOwners > 0) continue;
    if (otherCompanyMembers > 0 || otherWorkspaceMembers > 0 || liveSub) {
      blockers.push({ companyId, name: ownership.company.name });
    }
  }
  return blockers;
}

/**
 * Queues the user's personal workspaces and any sole-member company for
 * purge by marking them deletedAt. The purge worker decides what actually
 * happens to each (companies with billing history are anonymised there, not
 * deleted).
 */
async function queuePersonalDataForPurge(prisma: PrismaClient, userId: string): Promise<void> {
  const now = new Date();

  const personalWorkspaces = await prisma.workspace.findMany({
    // Only a personal workspace the user OWNS. Membership alone is not
    // enough: being a member of someone else's personal workspace must never
    // delete that person's data.
    where: { isPersonal: true, deletedAt: null, members: { some: { userId, role: "OWNER" } } },
    select: { id: true },
  });
  if (personalWorkspaces.length > 0) {
    await prisma.workspace.updateMany({
      where: { id: { in: personalWorkspaces.map((w) => w.id) } },
      data: { deletedAt: now },
    });
    void endWorkspaces(personalWorkspaces.map((w) => w.id));
  }

  // The company of an installation stays: without it nobody could use the installation again.
  if (isOwnInstallation()) return;

  const companyMemberships = await prisma.companyMember.findMany({
    where: { userId },
    select: { company: { select: { id: true, deletedAt: true } } },
  });
  for (const membership of companyMemberships) {
    const company = membership.company;
    if (company.deletedAt) continue;
    const [otherCompanyMembers, otherWorkspaceMembers, liveSub] = await Promise.all([
      prisma.companyMember.count({
        where: { companyId: company.id, isActive: true, userId: { not: userId } },
      }),
      prisma.workspaceMember.count({
        where: {
          isActive: true,
          userId: { not: userId },
          workspace: { companyId: company.id, deletedAt: null },
        },
      }),
      prisma.subscription.findFirst({
        where: { companyId: company.id, endedAt: null },
        select: { id: true },
      }),
    ]);
    // A company with a live subscription is never queued for purge here:
    // soft-deleting it does not cancel the subscription, so the card would
    // keep being charged for a company nobody can open. closeAccount refuses
    // this case up front (SOLE_OWNER); the provider's deletion event has no
    // such gate, so promoteSoleOwnerships has already handed the company to
    // its longest-standing admin by the time this runs — which also means a
    // company with other members is never sole-member here.
    if (otherCompanyMembers === 0 && otherWorkspaceMembers === 0 && !liveSub) {
      void endWorkspaces(await softDeleteCompany(prisma, company.id));
    }
  }
}

/**
 * One ownership handover performed while closing a sole-owning account
 * (spec 078 phase 8, research R35).
 */
type OwnershipPromotion = {
  kind: "company" | "workspace";
  /** The company or workspace whose ownership moved. */
  entityId: string;
  name: string;
  /** The member promoted to OWNER. */
  promotedUserId: string;
};

/**
 * Promote a successor in every company and workspace where the closing user
 * was the ONLY active OWNER and other ACTIVE members remain (R35). The
 * longest-standing active ADMIN (earliest joinedAt) succeeds; with no admin,
 * the longest-standing active member. A pending invitee (invite.service
 * .isPendingInvite — the one rule) never counts as a member and is never
 * promoted. Co-owned entities are skipped — the other owner keeps them —
 * and an entity with no one left to promote is skipped (its data is handled
 * by the purge queue / stays ownerless, as before this promotion existed).
 *
 * Runs INSIDE the closure transaction: the memberships it writes commit
 * atomically with the deactivation of the closing user's own rows, so there
 * is never a committed state where the person is gone and the group is
 * ownerless while a candidate existed.
 */
async function promoteSoleOwnerships(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<OwnershipPromotion[]> {
  const promotions: OwnershipPromotion[] = [];

  const coOwnerships = await tx.companyMember.findMany({
    where: { userId, role: "OWNER", isActive: true, company: { deletedAt: null } },
    select: { companyId: true, company: { select: { id: true, name: true } } },
  });
  for (const ownership of coOwnerships) {
    const others = await tx.companyMember.findMany({
      where: { companyId: ownership.companyId, userId: { not: userId }, isActive: true },
      select: {
        id: true,
        userId: true,
        role: true,
        joinedAt: true,
        inviteTokenHash: true,
        user: { select: { clerkId: true } },
      },
      orderBy: { joinedAt: "asc" },
    });
    const candidates = others.filter((m) => !isPendingInvite(m));
    if (candidates.length === 0) continue;
    if (candidates.some((m) => m.role === "OWNER")) continue;
    const successor = candidates.find((m) => m.role === "ADMIN") ?? candidates[0]!;
    await tx.companyMember.update({
      where: { id: successor.id },
      data: { role: "OWNER" },
    });
    await makeOwnerAdministrator(tx, successor.userId);
    promotions.push({
      kind: "company",
      entityId: ownership.companyId,
      name: ownership.company.name,
      promotedUserId: successor.userId,
    });
  }

  // A user's own PERSONAL workspace is deliberately absent here: closure
  // queues it for purge regardless of members (queuePersonalDataForPurge),
  // so promoting a successor into it would hand over a workspace the purge
  // is about to take away.
  const wsOwnerships = await tx.workspaceMember.findMany({
    where: {
      userId,
      role: "OWNER",
      isActive: true,
      workspace: { deletedAt: null, isPersonal: false },
    },
    select: { workspaceId: true, workspace: { select: { id: true, name: true } } },
  });
  for (const ownership of wsOwnerships) {
    const others = await tx.workspaceMember.findMany({
      where: { workspaceId: ownership.workspaceId, userId: { not: userId }, isActive: true },
      select: {
        id: true,
        userId: true,
        role: true,
        workspaceRole: { select: { name: true, isBuiltIn: true } },
        joinedAt: true,
        inviteTokenHash: true,
        user: { select: { clerkId: true } },
      },
      orderBy: { joinedAt: "asc" },
    });
    const candidates = others.filter((m) => !isPendingInvite(m));
    if (candidates.length === 0) continue;
    if (candidates.some((m) => m.role === "OWNER")) continue;
    const successor = candidates.find((m) => administers(m)) ?? candidates[0]!;
    const ownerRole = await tx.workspaceRole.findUnique({
      where: { workspaceId_name: { workspaceId: ownership.workspaceId, name: "Owner" }, isBuiltIn: true },
      select: { id: true },
    });
    await tx.workspaceMember.update({
      where: { id: successor.id },
      data: { role: "OWNER", ...(ownerRole ? { roleId: ownerRole.id } : {}) },
    });
    promotions.push({
      kind: "workspace",
      entityId: ownership.workspaceId,
      name: ownership.workspace.name,
      promotedUserId: successor.userId,
    });
  }

  return promotions;
}

/**
 * Alert platform admins that a deleted sole owner's groups were handed over
 * (R35). Nothing in the codebase addressed platform admins before this —
 * billing and archival alerts go to company managers — so the recipients are
 * resolved here the way the archival service's LAST_ADMIN guard resolves
 * them: every user with isSystemAdmin whose account is not archived.
 * Dispatched AFTER the closure transaction commits (the dispatcher's email
 * channel enqueues on Redis and cannot roll back with Postgres); a failed
 * alert is logged, never allowed to fail an already-committed closure.
 */
async function notifyPlatformAdminsOfPromotions(
  prisma: PrismaClient,
  closedUserId: string,
  promotions: OwnershipPromotion[],
): Promise<void> {
  let admins: Array<{ id: string }>;
  try {
    admins = await prisma.user.findMany({
      where: { isSystemAdmin: true, deletedAt: null },
      select: { id: true },
    });
  } catch (err) {
    console.error("[account-closure] failed to resolve platform admins:", err instanceof Error ? err.message : err);
    return;
  }
  const summary = promotions
    .map((p) => `${p.kind === "company" ? "Company" : "Workspace"} "${p.name}"`)
    .join(", ");
  for (const admin of admins) {
    try {
      await dispatchNotification(prisma, {
        typeKey: "system.sole_owner_promoted",
        userId: admin.id,
        workspaceId: null,
        about: null,
        title: "Ownership transferred after account deletion",
        body: `A deleted account was the sole owner of: ${summary}. The longest-standing admin was promoted to OWNER.`,
        data: { closedUserId, promotions },
      });
    } catch (err) {
      console.error(
        `[account-closure] failed to notify platform admin ${admin.id}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}

/**
 * The shared closure path. Idempotent: a user already anonymised is left
 * untouched and reports anonymised: false, so a second close call or the
 * provider's `user.deleted` event arriving after a closure changes nothing.
 *
 * deleteAtProvider is set only for the self-service path — the webhook
 * variant runs because the provider ALREADY deleted the identity.
 */
async function applyAccountClosure(
  prisma: PrismaClient,
  userId: string,
  opts: { deleteAtProvider: boolean; redis?: Redis | null },
): Promise<ServiceOk<CloseAccountResponse>> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { data: { anonymised: false } };
  if (user.anonymisedAt) return { data: { anonymised: false } };

  const localAccounts = getPort("auth").localAccounts;
  if (opts.deleteAtProvider && !localAccounts && !user.clerkId.startsWith("placeholder_")) {
    await deleteIdentity(user);
  }

  // One transaction: after the identity is gone there must be no state in
  // which the person is anonymised but still holds a seat, or the reverse.
  // If it fails, nothing here is applied and the provider's deletion event
  // runs this same function again. The sole-owner promotion (R35) writes in
  // this same transaction so the handover commits atomically with the
  // membership deactivations.
  const now = new Date();
  const { promotions, ownerLeft, workspaceIds } = await prisma.$transaction(async (tx) => {
    // Resolve the sole-ownership handovers FIRST — the deactivations below
    // flip the closing user's own rows, and the promotion queries match them
    // by isActive.
    const handovers = await promoteSoleOwnerships(tx, userId);
    await tx.companyMember.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false },
    });
    const memberships = await tx.workspaceMember.findMany({ where: { userId, isActive: true }, select: { workspaceId: true } });
    await tx.workspaceMember.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false },
    });
    // Feature 080 (T103): the closing user's workflows pause and pass to their workspace's owner. This runs
    // after the sole-owner handover above, so a successor promoted there is the one the workflows go to.
    const notices = await handleOwnerLeft(tx, { userId, reason: "closed" });
    // Assistant connections authenticate by their own tokens, not by the
    // identity provider: without this they would keep working (the refresh
    // token for 90 days) after the account is closed. Same field update the
    // archival service uses; the rows are kept.
    await tx.assistantConnection.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });
    if (localAccounts) {
      await purgeLocalAuthData(tx, userId);
    }
    await tx.user.update({
      where: { id: userId },
      data: {
        email: anonymisedEmail(userId),
        name: null,
        phone: null,
        avatarUrl: null,
        anonymisedAt: now,
        deletedAt: now,
      },
    });
    return { promotions: handovers, ownerLeft: notices, workspaceIds: memberships.map((row) => row.workspaceId) };
  });

  await endUserAccess({ prisma, redis: opts.redis }, userId);
  // Teammates saw projects through this person, and a promoted owner sees all of them now (spec 086).
  for (const workspaceId of workspaceIds) await projectAccessChanged({ workspaceId });
  await notifyOwnerLeft(prisma, ownerLeft);

  await queuePersonalDataForPurge(prisma, userId);

  // Last, so the recount sees the final state. Never throws (Redis-safe).
  await scheduleSeatSyncForUserCompanies(prisma, userId);

  if (promotions.length > 0) {
    await notifyPlatformAdminsOfPromotions(prisma, userId, promotions);
  }

  return { data: { anonymised: true } };
}

/**
 * DELETE /users/me — the signed-in user closes their own account.
 */
export async function closeAccount(
  prisma: PrismaClient,
  userId: string,
  input: CloseAccountInput,
  opts: { redis?: Redis | null } = {},
): Promise<ServiceOk<CloseAccountResponse> | ServiceError> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { error: "NOT_FOUND", message: "User not found" };

  // Idempotence first: an already-closed account no longer carries the
  // original email, so the confirm check must not run — a second call is a
  // no-op, not a validation failure.
  if (user.anonymisedAt) return { data: { anonymised: false } };

  if (input.confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
    return { error: "VALIDATION", message: "The email does not match this account" };
  }

  const blockers = await soleOwnerBlockers(prisma, userId);
  if (blockers.length > 0) {
    return {
      error: "SOLE_OWNER",
      message:
        "You are the only owner of a company that other people still belong to or that has a live subscription. Transfer ownership or cancel the subscription before closing your account.",
      details: { companies: blockers },
    };
  }

  if (user.isSystemAdmin && (await isLastAdministrator(prisma, userId))) {
    return {
      error: "LAST_ADMIN",
      message: "You are the last administrator. Make somebody else an administrator before closing your account.",
    };
  }

  try {
    return await applyAccountClosure(prisma, userId, { deleteAtProvider: true, redis: opts.redis });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Identity provider delete failed";
    return { error: "CLERK_ERROR", message: msg };
  }
}

/**
 * The identity provider's `user.deleted` event runs the same closure path:
 * memberships deactivated, seats synced, personal data queued for purge —
 * but no sole-owner gate (the identity is already gone) and no provider
 * call. Where the deleted user was the only owner of a company or workspace
 * that other active members still belong to, the longest-standing active
 * admin is promoted and platform admins are alerted (R35). Idempotent.
 */
export async function applyProviderAccountClosure(
  prisma: PrismaClient,
  userId: string,
): Promise<ServiceOk<CloseAccountResponse>> {
  return applyAccountClosure(prisma, userId, { deleteAtProvider: false });
}

/**
 * DELETE /companies/:companyId — owner-only, refused while a live
 * subscription exists; soft-deletes the company and its workspaces for the
 * 30-day purge window.
 */
export async function deleteCompany(
  prisma: PrismaClient,
  companyId: string,
  actorId: string,
  input: DeleteCompanyInput,
): Promise<ServiceOk<DeleteCompanyResponse> | ServiceError> {
  const company = await prisma.company.findUnique({ where: { id: companyId } });
  if (!company || company.deletedAt) return { error: "NOT_FOUND", message: "Company not found" };

  const membership = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId: actorId } },
  });
  // Someone who does not belong to the company gets the same answer as for a
  // company that does not exist.
  if (!membership || !membership.isActive) {
    return { error: "NOT_FOUND", message: "Company not found" };
  }
  if (membership.role !== "OWNER") {
    return { error: "FORBIDDEN", message: "Requires the Company OWNER" };
  }

  if (isOwnInstallation() && (await prisma.company.count({ where: { deletedAt: null, id: { not: companyId } } })) === 0) {
    return { error: "FORBIDDEN", message: "This installation needs its company. To remove everything, remove the installation." };
  }

  const liveSub = await prisma.subscription.findFirst({
    where: { companyId, endedAt: null },
    select: { id: true },
  });
  if (liveSub) {
    return {
      error: "SUBSCRIPTION_ACTIVE",
      message: "This company still has a subscription. Cancel it before deleting the company.",
    };
  }

  if (input.confirmSlug !== company.slug) {
    return { error: "VALIDATION", message: "The slug does not match this company" };
  }

  void endWorkspaces(await softDeleteCompany(prisma, companyId));
  return { data: { deleted: true } };
}
