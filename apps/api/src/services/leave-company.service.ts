import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { LEAVES_WORKSPACES, type ConfirmLeavingInput, type LeavesWorkspaces } from "@axon/shared-types";
import { endWorkspaceAccess } from "./access-cutoff.service.js";
import { switchOffMembership } from "./forget-member.js";
import { endWorkspaceInvites } from "./invite.service.js";
import { changeAccess, type AccessLossRefusal } from "./project-access/index.js";
import { logRoleAudit } from "./role.service.js";
import { notifyOwnerLeft, type OwnerLeftNotice } from "./workflow/owner-left.service.js";

// Whoever leaves a company leaves its workspaces too (spec 088). Before that, somebody removed from the company kept every
// workspace, and their seat. Nothing happens until the list of these workspaces was seen and confirmed.

type LeavingRefusal =
  | { error: typeof LEAVES_WORKSPACES | "LAST_OWNER"; message: string; details: LeavesWorkspaces }
  | { error: "FORBIDDEN"; message: string };
export type LeaveCompanyRefusal = LeavingRefusal | AccessLossRefusal;

type Leaving = {
  companyId: string;
  userId: string;
  actorId: string;
  /** An owner of a shared workspace is taken out of it only by an owner of the company, or leaves. */
  actorOwnsCompany: boolean;
  confirm: ConfirmLeavingInput;
};
type Db = Pick<Prisma.TransactionClient, "workspaceMember" | "user">;

/** What somebody has in the shared workspaces of the company, open invitations too. */
function membershipsIn(db: Db, { companyId, userId }: Leaving) {
  return db.workspaceMember.findMany({
    where: {
      userId,
      workspace: { companyId, deletedAt: null, isPersonal: false },
      OR: [{ isActive: true }, { inviteTokenHash: { not: null } }],
    },
    select: { id: true, role: true, inviteTokenHash: true, workspace: { select: { id: true, name: true } } },
    orderBy: [{ workspace: { name: "asc" } }, { id: "asc" }],
  });
}
type Membership = Awaited<ReturnType<typeof membershipsIn>>[number];

function detailsOf(memberships: Membership[], takenOver: Membership[] = []): LeavesWorkspaces {
  const workspaces = memberships.map((one) => ({ ...one.workspace, ...(takenOver.includes(one) ? { becomesYours: true as const } : {}) }));
  const ids = workspaces.map(({ id, becomesYours }) => (becomesYours ? `${id}!` : id)).sort();
  return { workspaces, fingerprint: createHash("sha256").update(ids.join()).digest("hex").slice(0, 32) };
}

const owns = ({ role, inviteTokenHash }: Membership) => role === "OWNER" && inviteTokenHash === null;

/** The ones of which the person is the only owner. */
async function ownedAlone(db: Db, memberships: Membership[], userId: string): Promise<Membership[]> {
  const owned = memberships.filter(owns);
  if (owned.length === 0) return [];
  const others = await db.workspaceMember.findMany({
    where: {
      workspaceId: { in: owned.map(({ workspace }) => workspace.id) },
      userId: { not: userId },
      role: "OWNER",
      isActive: true,
      inviteTokenHash: null,
      user: { deletedAt: null },
    },
    select: { workspaceId: true },
  });
  return owned.filter(({ workspace }) => !others.some(({ workspaceId }) => workspaceId === workspace.id));
}

/**
 * Whether the actor takes over what the person owns alone. Only the owner of the company does: otherwise somebody who does
 * not hand over a workspace could never be removed. Whoever leaves by themselves hands over first.
 */
const takesOver = ({ userId, actorId, actorOwnsCompany }: Leaving) => actorOwnsCompany && actorId !== userId;

async function refusalFor(db: Db, memberships: Membership[], leaving: Leaving): Promise<LeavingRefusal | null> {
  if (memberships.length === 0) return null;
  const { userId, actorId, actorOwnsCompany, confirm } = leaving;
  const alone = await ownedAlone(db, memberships, userId);
  if (memberships.some(owns)) {
    if (alone.length > 0 && !takesOver(leaving)) {
      const person = await db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
      const who = actorId === userId ? "You are" : `${person?.name ?? person?.email ?? "This person"} is`;
      const names = alone.map(({ workspace }) => workspace.name).join(", ");
      return { error: "LAST_OWNER", message: `${who} the only owner of ${names}. Transfer the ownership first.`, details: detailsOf(alone) };
    }
    if (actorId !== userId && !actorOwnsCompany) {
      return { error: "FORBIDDEN", message: "This person owns a shared workspace. Only the owner of the company can remove them." };
    }
  }
  const details = detailsOf(memberships, alone);
  if (confirm.confirmWorkspaces === details.fingerprint) return null;
  const count = memberships.length === 1 ? "1 workspace" : `${memberships.length} workspaces`;
  return { error: LEAVES_WORKSPACES, message: `Leaving the company ends access to ${count} too`, details };
}

/** Why this person cannot leave the company now, or what has to be confirmed first; null when nothing stands against it. */
export async function refuseLeaving(prisma: PrismaClient, leaving: Leaving): Promise<LeavingRefusal | null> {
  return refusalFor(prisma, await membershipsIn(prisma, leaving), leaving);
}

/** The actor becomes the owner of the workspace, whether they were a member or not, and the owner before an admin. */
async function takeOver(tx: Prisma.TransactionClient, { id, workspace }: Membership, { userId, actorId }: Leaving): Promise<void> {
  const workspaceId = workspace.id;
  const roles = await tx.workspaceRole.findMany({ where: { workspaceId, isBuiltIn: true, name: { in: ["Owner", "Admin"] } }, select: { id: true, name: true } });
  const roleId = (name: string) => roles.find((role) => role.name === name)?.id ?? null;
  await tx.workspaceMember.update({ where: { id }, data: { role: "ADMIN", roleId: roleId("Admin") } });
  const owner = { role: "OWNER" as const, roleId: roleId("Owner"), isActive: true, deactivatedAt: null, inviteTokenHash: null, inviteExpiresAt: null };
  await tx.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId, userId: actorId } },
    create: { workspaceId, userId: actorId, ...owner },
    update: owner,
  });
  await logRoleAudit(tx, workspaceId, actorId, "ownership_transferred", {
    targetType: "member",
    targetId: id,
    before: { userId, role: "OWNER" },
    after: { userId: actorId, role: "OWNER", previousOwnerUserId: userId, reason: "the owner before was removed from the company" },
  });
}

/**
 * The same on its own, for an installation of one company: there the account ends instead of the memberships, and an account
 * that is the only owner of something does not end.
 */
export async function takeOverWorkspaces(prisma: PrismaClient, leaving: Leaving): Promise<void> {
  if (!takesOver(leaving)) return;
  await prisma.$transaction(async (tx) => {
    for (const one of await ownedAlone(tx, await membershipsIn(tx, leaving), leaving.userId)) await takeOver(tx, one, leaving);
  });
}

class Refused extends Error {
  constructor(readonly refusal: LeavingRefusal) {
    super(refusal.error);
  }
}

/**
 * Ends the memberships in the workspaces of the company and makes `change`, the write of the company's row, in the same
 * transaction. The memberships are switched off, not deleted: a workspace can take the person back as they were.
 */
export async function leaveWithWorkspaces<T>(
  prisma: PrismaClient,
  leaving: Leaving,
  change: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<{ value: T } | LeaveCompanyRefusal> {
  const { userId, actorId, confirm } = leaving;
  const memberships = await membershipsIn(prisma, leaving);
  const [first, ...others] = memberships.map(({ workspace }) => workspace.id);
  if (first === undefined) return { value: await prisma.$transaction(change) };
  const itself = actorId === userId;
  try {
    const saved = await changeAccess(
      prisma,
      { workspaceId: first, alsoIn: others, actorId, confirmed: confirm.confirmAccessLoss, unasked: itself },
      async (tx) => {
        // Asked again under the lock: another owner may have left, or somebody added the person to a workspace.
        const now = await membershipsIn(tx, leaving);
        const refusal = await refusalFor(tx, now, leaving);
        if (refusal) throw new Refused(refusal);
        if (takesOver(leaving)) for (const one of await ownedAlone(tx, now, userId)) await takeOver(tx, one, leaving);
        const notices: OwnerLeftNotice[] = [];
        for (const { id, inviteTokenHash, workspace } of now) {
          if (inviteTokenHash !== null) await endWorkspaceInvites(tx, { id });
          else notices.push(...(await switchOffMembership(tx, { memberId: id, workspaceId: workspace.id, userId, reason: itself ? "left" : "deactivated" })));
        }
        return { value: await change(tx), left: now, notices };
      },
    );
    if ("error" in saved) return saved;
    const { value, left, notices } = saved.value;
    for (const { id, inviteTokenHash, workspace } of left) {
      void endWorkspaceAccess(userId, workspace.id);
      const action = inviteTokenHash !== null ? "invite_withdrawn" : itself ? "member_left" : "member_deactivated";
      await logRoleAudit(prisma, workspace.id, actorId, action, {
        targetType: "member",
        targetId: id,
        before: { userId },
        after: { reason: itself ? "left the company" : "removed from the company" },
        closed: saved.closed,
      });
    }
    await notifyOwnerLeft(prisma, notices);
    return { value };
  } catch (err) {
    if (err instanceof Refused) return err.refusal;
    throw err;
  }
}
