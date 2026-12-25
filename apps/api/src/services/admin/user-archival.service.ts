import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { CATEGORIES } from "./user-archival.categories.js";
import type { Category, Tx } from "./user-archival.categories.js";
import type {
  Holdings,
  CategoryKey,
  ArchiveResult,
  CategoryOutcome,
  UnarchiveResult,
} from "./user-archival.types.js";
import type { ServiceResult, DetailedError } from "../../lib/service-result.js";
import { recordArchivalAudit } from "./archival-audit.service.js";
import type { AuditWriter } from "./archival-audit.service.js";
import type { ArchivalAuditActor, ArchivalSoleOwnerDetails } from "@axon/shared-types";
import { countSeats, scheduleSeatSyncForUserCompanies } from "../../edition/entitlements.js";
import { getEntitlements } from "../../edition/entitlements.js";
import { recordBillingAudit } from "../../edition/entitlements.js";
import { isPendingInvite } from "../invite.service.js";
import { isLastAdministrator } from "../installation.service.js";
import { endUserAccess } from "../access-cutoff.service.js";
import { projectAccessChanged } from "../project-access/index.js";
import { endAllSessions } from "../auth/session.service.js";
import { getPort } from "../../edition/registry.js";
import { handleOwnerLeft, notifyOwnerLeft, type OwnerLeftNotice } from "../workflow/owner-left.service.js";

export async function getHoldings(prisma: PrismaClient, userId: string): Promise<Holdings> {
  const entries = await Promise.all(
    CATEGORIES.map(async (c) => [c.key, await c.count(prisma, userId)] as const),
  );
  return Object.fromEntries(entries) as Record<CategoryKey, number>;
}

/**
 * Workspaces this user can actually reach. Inactive memberships are excluded:
 * an archived person must never inherit work. A soft-deleted workspace is
 * excluded too — same pattern as workspace.service.ts's listUserWorkspaces —
 * so a handover never lands in a workspace the product otherwise treats as
 * gone.
 */
export async function resolveAccessibleWorkspaceIds(
  prisma: PrismaClient,
  userId: string,
): Promise<string[]> {
  const rows = await prisma.workspaceMember.findMany({
    where: { userId, isActive: true, workspace: { deletedAt: null } },
    select: { workspaceId: true },
  });
  return rows.map((r) => r.workspaceId);
}

export type ArchiveInput = {
  reassignments: Array<{ category: CategoryKey; toUserId: string }>;
};

/**
 * Sole-ownership blocks for archival (spec 078 phase 8, research R35):
 * archiving deactivates memberships WITHOUT promoting anyone, so a user who
 * is the only active OWNER of a workspace that still has other active
 * members — or of such a company — would strand those people without an
 * owner. The refusal names every blocking workspace and company in
 * `details` (ArchivalSoleOwnerDetails).
 *
 * "Active member" excludes a pending invitee: invite.service.isPendingInvite
 * is the ONE rule (a token hash set, or a placeholder who has never signed
 * in), and an invite nobody accepted is not a person who keeps the place
 * running. Soft-deleted workspaces and companies do not block — the product
 * already treats them as gone (same exclusion resolveAccessibleWorkspaceIds
 * applies).
 */
async function soleOwnershipBlocks(
  prisma: PrismaClient,
  userId: string,
): Promise<ArchivalSoleOwnerDetails> {
  const workspaces: ArchivalSoleOwnerDetails["workspaces"] = [];
  const companies: ArchivalSoleOwnerDetails["companies"] = [];

  const wsOwnerships = await prisma.workspaceMember.findMany({
    where: { userId, role: "OWNER", isActive: true, workspace: { deletedAt: null } },
    select: { workspaceId: true, workspace: { select: { id: true, name: true } } },
  });
  for (const ownership of wsOwnerships) {
    const others = await prisma.workspaceMember.findMany({
      where: { workspaceId: ownership.workspaceId, userId: { not: userId }, isActive: true },
      select: { inviteTokenHash: true, user: { select: { clerkId: true } } },
    });
    if (others.some((m) => !isPendingInvite(m))) {
      workspaces.push({ workspaceId: ownership.workspaceId, name: ownership.workspace.name });
    }
  }

  const coOwnerships = await prisma.companyMember.findMany({
    where: { userId, role: "OWNER", isActive: true, company: { deletedAt: null } },
    select: { companyId: true, company: { select: { id: true, name: true } } },
  });
  for (const ownership of coOwnerships) {
    const companyId = ownership.companyId;
    const [otherOwners, companyOthers, workspaceOthers] = await Promise.all([
      prisma.companyMember.findMany({
        where: { companyId, role: "OWNER", isActive: true, userId: { not: userId } },
        select: { inviteTokenHash: true, user: { select: { clerkId: true } } },
      }),
      prisma.companyMember.findMany({
        where: { companyId, isActive: true, userId: { not: userId } },
        select: { inviteTokenHash: true, user: { select: { clerkId: true } } },
      }),
      prisma.workspaceMember.findMany({
        where: {
          isActive: true,
          userId: { not: userId },
          workspace: { companyId, deletedAt: null },
        },
        select: { inviteTokenHash: true, user: { select: { clerkId: true } } },
      }),
    ]);
    // A co-owned company never blocks — the other owner keeps it. A live
    // subscription does not block here either: archival is not closure, and
    // billing is owned at company level, not by this one person.
    if (otherOwners.some((m) => !isPendingInvite(m))) continue;
    if (
      companyOthers.some((m) => !isPendingInvite(m)) ||
      workspaceOthers.some((m) => !isPendingInvite(m))
    ) {
      companies.push({ companyId, name: ownership.company.name });
    }
  }

  return { workspaces, companies };
}

/**
 * Archive a user: reassign the categories the admin ticked, leave every
 * other category orphaned by definition, revoke workspace/company access
 * (rows flipped to isActive: false, never removed), and mark the user
 * archived (deletedAt set — never deleted, so orphaned content can still
 * display their name). All refusals happen before the transaction and
 * change nothing. Everything that does write happens in one $transaction
 * so a failure partway through leaves no partial state.
 *
 * `redis`, if supplied, gets its `user:${clerkId}` auth cache entry (see
 * auth.plugin.ts) deleted immediately after the transaction commits. That
 * cache has a 5-minute TTL and nothing else invalidates it on archival, so
 * without this an archived user — who was, by definition, active moments
 * ago and therefore near-certainly cache-warm — keeps full session access
 * for up to 5 more minutes. The delete is deliberately outside the
 * transaction (Redis isn't transactional with Postgres) and deliberately
 * best-effort: a Redis outage must not fail an archival that already
 * committed, so failures are logged, not thrown. auth.plugin.ts's cached-user
 * branch also checks `deletedAt` on every hit as a second, independent guard
 * for the case this delete doesn't run in time (or at all).
 *
 * `actor` is snapshotted onto an immutable UserArchivalAudit row written
 * INSIDE the transaction below -- an unaudited archive is worse than a
 * failed one, so if the audit write throws, the whole archival rolls back
 * with it. This is deliberately different from the Redis invalidation
 * above: a cache is a side effect, an audit record is part of the action.
 */
export async function archiveUser(
  prisma: PrismaClient,
  userId: string,
  input: ArchiveInput,
  actor: ArchivalAuditActor,
  // Injectable so a test can supply a category that throws and prove the
  // transaction rolls everything back. Production always uses CATEGORIES.
  categories: Category[] = CATEGORIES,
  redis: Redis | null = null,
  // Injectable for the same reason `categories` is: a test needs to make the
  // audit write fail and prove the transaction rolls everything back.
  writeAudit: AuditWriter = recordArchivalAudit,
): Promise<ServiceResult<ArchiveResult> | DetailedError> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { error: "NOT_FOUND", message: "User not found" };

  // Idempotent: archiving an already-archived user is a successful no-op.
  // This must run before the last-admin guard — an already-archived admin
  // does not reduce the live admin count by being "archived" again, so the
  // guard would misfire on a re-archive if this check came after it — and
  // before any reassignment validation or writes, so a repeat call truly
  // changes nothing (it does not re-run reassignments or touch deletedAt).
  if (user.deletedAt !== null) {
    return {
      data: { userId, categories: [], workspacesDelisted: 0, companiesDelisted: 0 },
    };
  }

  if (user.isSystemAdmin && (await isLastAdministrator(prisma, userId))) {
    return { error: "LAST_ADMIN", message: "Cannot archive the last system admin" };
  }

  // Sole-owner guard (spec 078 phase 8, R35): refusal BEFORE anything is
  // reassigned or written — the admin must transfer ownership first, because
  // archival never promotes a successor.
  const blocks = await soleOwnershipBlocks(prisma, userId);
  if (blocks.workspaces.length > 0 || blocks.companies.length > 0) {
    return {
      error: "SOLE_OWNER",
      message:
        "This user is the only owner of a workspace or company that other active members still belong to. Transfer ownership first, then archive.",
      details: blocks,
    };
  }

  for (const r of input.reassignments) {
    if (!categories.some((c) => c.key === r.category)) {
      return { error: "UNKNOWN_CATEGORY", message: `Unknown category: ${r.category}` };
    }
    if (r.toUserId === userId) {
      return { error: "INVALID_RECIPIENT", message: "Cannot reassign content to the user being archived" };
    }
    const recipient = await prisma.user.findUnique({ where: { id: r.toUserId } });
    if (!recipient) {
      return { error: "INVALID_RECIPIENT", message: `Recipient ${r.toUserId} not found` };
    }
    if (recipient.deletedAt !== null) {
      return { error: "INVALID_RECIPIENT", message: "Cannot reassign content to an archived user" };
    }
  }

  // Workspaces the departing user is currently an active member of, resolved
  // before delisting. Used only to build the best-effort
  // workspacesRecipientCannotReach hint below — see CategoryOutcome's doc
  // comment for why this is an approximation, not a precise index of where
  // skipped items live.
  const heldWorkspaces = await prisma.workspaceMember.findMany({
    where: { userId, isActive: true },
    select: { workspaceId: true, workspace: { select: { name: true } } },
  });

  const accessByRecipient = new Map<string, string[]>();
  for (const r of input.reassignments) {
    if (!accessByRecipient.has(r.toUserId)) {
      accessByRecipient.set(r.toUserId, await resolveAccessibleWorkspaceIds(prisma, r.toUserId));
    }
  }

  // Owner-left notices (spec 080, T103), filled inside the transaction and sent once it has committed.
  let ownerLeftNotices: OwnerLeftNotice[] = [];
  const result = await prisma.$transaction(async (tx) => {
    const outcomes: CategoryOutcome[] = [];

    for (const r of input.reassignments) {
      const category = categories.find((c) => c.key === r.category);
      if (!category) continue;
      const accessible = accessByRecipient.get(r.toUserId) ?? [];
      const before = await category.count(tx, userId);
      const reassigned = await category.reassign(tx, userId, r.toUserId, accessible);
      const skipped = before - reassigned;
      // See CategoryOutcome.workspacesRecipientCannotReach for the honest
      // limits of this approximation: it names every active-membership
      // workspace the recipient cannot reach, not the specific workspace(s)
      // holding the skipped items. Only computed when something was
      // actually skipped.
      const workspacesRecipientCannotReach =
        skipped > 0
          ? heldWorkspaces
              .filter((w) => !accessible.includes(w.workspaceId))
              .map((w) => w.workspace.name)
          : [];
      outcomes.push({
        category: r.category,
        toUserId: r.toUserId,
        reassigned,
        skipped,
        workspacesRecipientCannotReach,
      });
    }

    // Archive access. The row itself is NEVER deleted.
    await tx.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });

    const archivedAt = new Date();
    // Bringing the person back must not bring their old sign-ins back.
    if (getPort("auth").localAccounts) await endAllSessions(tx, userId, "removal", archivedAt);

    // `isActive: true` in the where is load-bearing twice over: it stops us
    // marking rows this archival did not change, and it makes the counts
    // below mean "rows actually deactivated" rather than "rows matched".
    const ws = await tx.workspaceMember.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false, archivedAt },
    });
    const co = await tx.companyMember.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false, archivedAt },
    });

    // Feature 080 (T103): the archived user's workflows pause and pass to their workspaces' owners, in this transaction.
    ownerLeftNotices = await handleOwnerLeft(tx, { userId, reason: "archived" });

    // Feature 069 (T028) — reconciliation hook: this archival just deactivated
    // the departing user's membership in every workspace in `heldWorkspaces`,
    // so their own DataTableApi endpoints there lose their creator's table
    // access in the same moment. Auto-disable them here rather than relying
    // solely on the read path's resolution-time recheck (which stays as
    // defence in depth) so the manager UI reflects "disabled" immediately.
    const heldWorkspaceIds = heldWorkspaces.map((w) => w.workspaceId);
    if (heldWorkspaceIds.length > 0) {
      await tx.dataTableApi.updateMany({
        where: { workspaceId: { in: heldWorkspaceIds }, createdById: userId, status: "active" },
        data: { status: "disabled", disabledReason: "access_lost" },
      });
    }

    // Revoke the archived user's MCP/OAuth connections. Field update only —
    // the AssistantConnection rows are never deleted, matching the "nothing
    // is ever deleted" rule. Without this, the MCP surface (mcp.route.ts,
    // oauth.service.ts's refreshAccessToken) had no signal at all that the
    // underlying user was archived: the access token keeps working until it
    // naturally expires (1h) and the refresh token can mint new ones
    // indefinitely (90d), so an archived person retained full read/write
    // tool access through a surface REST auth.plugin.ts never covers (the
    // `mcp.tellzm.com` host bypasses Clerk bearer auth entirely).
    await tx.assistantConnection.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    // Snapshot recipient emails inside the transaction so they match the
    // moment of the action. One query over a handful of ids — recipients are
    // per ticked category, not per item.
    const recipientIds = [...new Set(outcomes.map((o) => o.toUserId))];
    const recipients = await tx.user.findMany({
      where: { id: { in: recipientIds } },
      select: { id: true, email: true },
    });
    const emailById = new Map(recipients.map((r) => [r.id, r.email]));

    await writeAudit(tx, {
      action: "ARCHIVE",
      actor,
      target: { id: user.id, email: user.email, name: user.name },
      detail: {
        categories: outcomes.map((o) => ({
          category: o.category,
          toUserId: o.toUserId,
          toEmail: emailById.get(o.toUserId) ?? "",
          reassigned: o.reassigned,
          skipped: o.skipped,
          workspacesRecipientCannotReach: o.workspacesRecipientCannotReach,
        })),
        workspacesDelisted: ws.count,
        companiesDelisted: co.count,
      },
    });

    return {
      data: {
        userId,
        categories: outcomes,
        workspacesDelisted: ws.count,
        companiesDelisted: co.count,
      },
    };
  });

  await notifyOwnerLeft(prisma, ownerLeftNotices);

  await endUserAccess({ prisma, redis }, userId);
  // The recipients see the projects and tasks they got.
  for (const { workspaceId } of heldWorkspaces) await projectAccessChanged({ workspaceId });

  await scheduleSeatSyncForUserCompanies(prisma, userId);

  return result;
}

/**
 * Count of this user's WorkspaceMember + CompanyMember rows that are
 * isActive: false, regardless of why. Used by unarchiveUser to surface rows
 * a restore could not (or deliberately did not) bring back — see
 * UnarchiveResult.unrestorableMemberships in shared-types for the full
 * rationale.
 */
async function countInactiveMemberships(tx: Tx, userId: string): Promise<number> {
  const [ws, co] = await Promise.all([
    tx.workspaceMember.count({ where: { userId, isActive: false } }),
    tx.companyMember.count({ where: { userId, isActive: false } }),
  ]);
  return ws + co;
}

/**
 * Reverse an archival: restore sign-in and exactly the memberships archiving
 * deactivated. Deliberately does NOT return reassigned work (a successor may
 * have acted on it for weeks) and does NOT un-revoke assistant connections
 * (resurrecting revoked OAuth tokens is a bad pattern — the user re-authorizes).
 *
 * Nothing is deleted here either: this clears a timestamp, flips flags back,
 * and removes one Redis key.
 *
 * `actor` is snapshotted onto an immutable UserArchivalAudit row written
 * INSIDE the transaction below, mirroring archiveUser above: an unaudited
 * un-archive is worse than a failed one, so if the audit write throws, the
 * whole un-archival rolls back with it.
 */
export async function unarchiveUser(
  prisma: PrismaClient,
  userId: string,
  actor: ArchivalAuditActor,
  redis: Redis | null = null,
  // Injectable for the same reason `archiveUser`'s `writeAudit` is: a test
  // needs to make the audit write fail and prove the transaction rolls
  // everything back. Production always uses recordArchivalAudit.
  writeAudit: AuditWriter = recordArchivalAudit,
): Promise<ServiceResult<UnarchiveResult>> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { error: "NOT_FOUND", message: "User not found" };

  // Idempotent: un-archiving a user who is not archived is a successful
  // no-op. This must stay before the transaction — nothing happened, so no
  // audit record should be written either.
  if (user.deletedAt === null) {
    const unrestorableMemberships = await countInactiveMemberships(prisma, userId);
    return { data: { userId, workspacesRestored: 0, companiesRestored: 0, unrestorableMemberships } };
  }

  const result = await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { deletedAt: null } });

    // Only rows this user's archival deactivated carry archivedAt. Anything
    // else was already inactive before archiving and must stay that way.
    const ws = await tx.workspaceMember.updateMany({
      where: { userId, archivedAt: { not: null } },
      data: { isActive: true, archivedAt: null },
    });
    const co = await tx.companyMember.updateMany({
      where: { userId, archivedAt: { not: null } },
      data: { isActive: true, archivedAt: null },
    });

    // Anyone archived before the archivedAt marker existed has memberships
    // that stayed isActive: false above (the restore filter only matches
    // archivedAt: { not: null }) — this is silently indistinguishable from a
    // user who genuinely had no memberships unless we count it explicitly.
    // Deliberately-deactivated-before-archiving rows land in this count too:
    // both cases mean "not restored automatically, an admin should look."
    const unrestorableMemberships = await countInactiveMemberships(tx, userId);

    await writeAudit(tx, {
      action: "UNARCHIVE",
      actor,
      target: { id: user.id, email: user.email, name: user.name },
      detail: { workspacesRestored: ws.count, companiesRestored: co.count, unrestorableMemberships },
    });

    return { userId, workspacesRestored: ws.count, companiesRestored: co.count, unrestorableMemberships };
  });

  // Best-effort, post-commit: the auth plugin caches the user row for 300s and
  // refuses any cached hit whose archived flag is set, so without this a
  // just-restored user keeps getting 401s while the UI says they are active.
  // A Redis outage must not fail an un-archival that already committed.
  if (redis) {
    try {
      await redis.del(`user:${user.clerkId}`);
    } catch (err) {
      console.error("[user-archival] failed to invalidate auth cache on unarchive:", err instanceof Error ? err.message : err);
    }
  }

  await scheduleSeatSyncForUserCompanies(prisma, userId);

  const companyIds = new Set<string>();
  const [wsMemberships, coMemberships] = await Promise.all([
    prisma.workspaceMember.findMany({
      where: { userId },
      select: { workspace: { select: { companyId: true } } },
    }),
    prisma.companyMember.findMany({
      where: { userId },
      select: { companyId: true },
    }),
  ]);
  for (const m of wsMemberships) {
    if (m.workspace.companyId) {
      companyIds.add(m.workspace.companyId);
    }
  }
  for (const m of coMemberships) {
    companyIds.add(m.companyId);
  }
  for (const companyId of companyIds) {
    const seats = await countSeats(prisma, companyId);
    const entitlements = await getEntitlements(prisma, { companyId });
    const cap = entitlements.seatCap;
    if (cap !== null && seats.billable + seats.pending > cap) {
      await recordBillingAudit(prisma, {
        companyId,
        actorType: "USER",
        actorId: actor.id,
        action: "seats.cap_override",
        reason: "unarchive",
        after: {
          billable: seats.billable,
          pending: seats.pending,
          cap,
        },
      });
    }
  }

  return { data: result };
}
