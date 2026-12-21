/**
 * Invite expiry worker (spec 078 T144, research R34, data-model.md
 * "Migration C" invite states).
 *
 * Daily sweep:
 *   - pending workspace + company memberships whose inviteExpiresAt is PAST
 *     are removed;
 *   - placeholder users left with no membership at all are removed (they are
 *     invite artifacts);
 *   - seats are re-synced for every affected company;
 *   - counts are returned for the job result.
 *
 * Rows with inviteExpiresAt NULL (invites that existed before this change —
 * legacy pending workspace invites and legacy company rows) are NOT expired
 * by this job: their age was never agreed, so a decision on them is a
 * separate one. The expiry filter is repeated in the deleteMany so a row
 * accepted between the read and the delete (expiry cleared) survives.
 */
import { prisma } from "@axon/db";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { inviteExpiryQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { removeOrphanedPlaceholderUser } from "../services/invite.service.js";
import { scheduleSeatSync } from "../edition/entitlements.js";

const REPEAT_EVERY_MS = 24 * 60 * 60 * 1000;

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

// Exported so a test or admin route can run a single pass on demand.
export async function runInviteExpirySweep(): Promise<InviteExpiryResult> {
  const now = new Date();
  const where = dueWhere(now);

  const dueWorkspace = await prisma.workspaceMember.findMany({
    where,
    select: { id: true, userId: true, workspace: { select: { companyId: true } } },
  });
  const dueCompany = await prisma.companyMember.findMany({
    where,
    select: { id: true, userId: true, companyId: true },
  });

  // The due filter is repeated: a row accepted between the findMany and this
  // delete has its expiry cleared and must survive.
  const [wsDeleted, coDeleted] = await Promise.all([
    prisma.workspaceMember.deleteMany({ where: { AND: [{ id: { in: dueWorkspace.map((m) => m.id) } }, where] } }),
    prisma.companyMember.deleteMany({ where: { AND: [{ id: { in: dueCompany.map((m) => m.id) } }, where] } }),
  ]);

  const userIds = [...new Set([...dueWorkspace.map((m) => m.userId), ...dueCompany.map((m) => m.userId)])];
  let placeholderUsers = 0;
  for (const userId of userIds) {
    if (await removeOrphanedPlaceholderUser(prisma, userId)) placeholderUsers++;
  }

  const companyIds = new Set<string>();
  for (const m of dueWorkspace) {
    if (m.workspace.companyId) companyIds.add(m.workspace.companyId);
  }
  for (const m of dueCompany) {
    companyIds.add(m.companyId);
  }
  for (const companyId of companyIds) {
    await scheduleSeatSync(companyId);
  }

  const result: InviteExpiryResult = {
    workspaceInvites: wsDeleted.count,
    companyInvites: coDeleted.count,
    placeholderUsers,
    companiesSynced: companyIds.size,
  };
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

fireAndForget(
  inviteExpiryQueue.add(
    "invite-expiry-daily",
    { kind: "sweep" },
    {
      jobId: "invite-expiry-daily",
      repeat: { every: REPEAT_EVERY_MS },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  ),
  "invite-expiry:boot-schedule",
);

export default worker;
