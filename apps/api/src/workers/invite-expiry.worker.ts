/**
 * Invite expiry worker (spec 078 T144, research R34, data-model.md
 * "Migration C" invite states).
 *
 * Daily sweep:
 *   - pending workspace + company memberships whose inviteExpiresAt is PAST
 *     are removed;
 *   - placeholder users left with no membership at all are removed (they are
 *     invite artifacts), also those that an earlier run left behind;
 *   - seats are re-synced for every affected company;
 *   - counts are returned for the job result.
 *
 * Rows with inviteExpiresAt NULL (invites that existed before this change —
 * legacy pending workspace invites and legacy company rows) are NOT expired
 * by this job: their age was never agreed, so a decision on them is a
 * separate one. The expiry filter is repeated in the deleteMany so a row
 * accepted between the read and the delete (expiry cleared) survives.
 *
 * Each invitation ends on its own: one that fails is reported and the others go
 * on. The next run finds it again.
 */
import { prisma } from "@axon/db";
import { reportError } from "../lib/instrument.js";
import { createWorker } from "../lib/worker-factory.js";
import { endWorkspaceInvites, removeOrphanedPlaceholderUser } from "../services/invite.service.js";
import { projectAccessChanged } from "../services/project-access/index.js";
import { scheduleSeatSync } from "../edition/entitlements.js";

export type InviteExpiryResult = {
  workspaceInvites: number;
  companyInvites: number;
  placeholderUsers: number;
  companiesSynced: number;
};

/** Only rows whose expiry was SET and is past — never NULL-expiry rows. */
function dueWhere(now: Date) {
  // Still pending AND past its date. The pending half matters: a membership
  // that was accepted must never be removed here, whatever date is left on it.
  return {
    inviteExpiresAt: { not: null, lt: now },
    inviteTokenHash: { not: null },
  };
}

async function onItsOwn(what: string, id: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[invite-expiry] ${what} ${id} failed:`, err);
    reportError(err, { tags: { kind: "invite_expiry", what } });
  }
}

// Exported so a test or admin route can run a single pass on demand.
export async function runInviteExpirySweep(): Promise<InviteExpiryResult> {
  const now = new Date();
  const where = dueWhere(now);

  const dueWorkspace = await prisma.workspaceMember.findMany({
    where,
    select: { id: true, workspaceId: true, workspace: { select: { companyId: true } } },
  });
  const dueCompany = await prisma.companyMember.findMany({
    where,
    select: { id: true, companyId: true },
  });

  const result: InviteExpiryResult = { workspaceInvites: 0, companyInvites: 0, placeholderUsers: 0, companiesSynced: 0 };
  const companyIds = new Set<string>();
  const workspaceIds = new Set<string>();
  try {
    for (const { id, workspaceId, workspace } of dueWorkspace) {
      await onItsOwn("workspace invite", id, async () => {
        const ended = await prisma.$transaction((tx) => endWorkspaceInvites(tx, { AND: [{ id }, where] }));
        if (ended === 0) return;
        result.workspaceInvites += ended;
        workspaceIds.add(workspaceId);
        companyIds.add(workspace.companyId);
      });
    }
    for (const { id, companyId } of dueCompany) {
      await onItsOwn("company invite", id, async () => {
        const { count } = await prisma.companyMember.deleteMany({ where: { AND: [{ id }, where] } });
        if (count === 0) return;
        result.companyInvites += count;
        companyIds.add(companyId);
      });
    }
    const leftBehind = await prisma.user.findMany({
      where: { clerkId: { startsWith: "placeholder_" }, memberships: { none: {} }, companyMemberships: { none: {} } },
      select: { id: true },
    });
    for (const { id } of leftBehind) {
      await onItsOwn("invited person", id, async () => {
        if (await removeOrphanedPlaceholderUser(prisma, id)) result.placeholderUsers++;
      });
    }
  } finally {
    // Whatever happened above, the seats of those who are gone are free.
    for (const workspaceId of workspaceIds) await projectAccessChanged({ workspaceId });
    for (const companyId of companyIds) {
      await scheduleSeatSync(companyId);
      result.companiesSynced++;
    }
  }

  if (
    result.workspaceInvites + result.companyInvites + result.placeholderUsers > 0
  ) {
    // eslint-disable-next-line no-console
    console.log("[invite-expiry] swept expired invites:", result);
  }
  return result;
}

const worker = createWorker("invite-expiry", async () => runInviteExpirySweep());

// Failure reporting (job name, id, attempt) lives in the worker factory (T101).
// The schedule stands in lib/schedules.ts.

export default worker;
