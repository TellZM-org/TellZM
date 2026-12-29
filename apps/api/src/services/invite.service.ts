/**
 * Invite tokens — the ONE place invite-token mechanics live (spec 078 T142,
 * research R34, data-model.md "Migration C" invite states).
 *
 * Token rules (the security contract this module owns):
 *   - a token is 32 random bytes, base64url-encoded;
 *   - ONLY its SHA-256 hash is stored (WorkspaceMember.inviteTokenHash /
 *     CompanyMember.inviteTokenHash, both unique);
 *   - the token itself exists in the email link and nowhere else: never
 *     logged, never returned by an API response, never persisted. Service
 *     functions return it to the route that requested the invite, and that
 *     route's only permitted use is the email link.
 *   - a resend REPLACES the hash and moves the expiry 14 days from now, so
 *     the previous link dies the moment a new one is issued.
 *
 * Emails are normalised with normalizeInviteEmail() on every write and every
 * lookup, here and in the two invite functions (workspace.service.ts,
 * company-member.service.ts).
 *
 * Invite states (data-model.md): Pending = invitedAt set (isActive false for
 * an existing user, or the user is a placeholder); Accepted = invitedAt null
 * + isActive true; Expired = pending and inviteExpiresAt past (swept daily by
 * workers/invite-expiry.worker.ts); Withdrawn = an admin removed the pending
 * row — the token dies with it and seats are re-synced.
 */
import { createHash, randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import {
  INVITE_ACCOUNT_EXISTS,
  INVITE_EMAIL_MISMATCH,
  INVITE_EXPIRED,
  INVITE_SIGNED_IN_AS_OTHER,
  INVITE_USED,
  type InviteLookup,
  type InviteType,
} from "@axon/shared-types";
import { normalizeEmail } from "../lib/normalize-email.js";
import { scheduleSeatSync } from "../edition/entitlements.js";
import { isOwnInstallation } from "./installation.service.js";
import { forgetMember, moveMembership } from "./forget-member.js";
import { logRoleAudit } from "./role.service.js";
import { projectAccessChanged } from "./project-access/index.js";
import { registerAttempt } from "./auth/attempt-limit.service.js";
import { hashPassword, validateNewPassword } from "./auth/password.service.js";
import { passwordRejected, tooManyAttempts, type AuthRefusal } from "./auth/refusals.js";
import { newLocalClerkId } from "./auth/local-account.service.js";
import { createSession, findLiveSession } from "./auth/session.service.js";
import { publishMemberJoined, type MemberJoin } from "./workflow/member-events.js";

export const INVITE_EXPIRY_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_BYTES = 32;

/** Prisma transaction client or the plain client — helpers run inside both. */
type Db = Prisma.TransactionClient | PrismaClient;

export type InviteError =
  | "NOT_FOUND"
  | "NOT_PENDING"
  | "FORBIDDEN"
  | "RATE_LIMIT_EXCEEDED"
  | typeof INVITE_EXPIRED
  | typeof INVITE_USED
  | typeof INVITE_EMAIL_MISMATCH
  | typeof INVITE_ACCOUNT_EXISTS
  | typeof INVITE_SIGNED_IN_AS_OTHER;

export type InviteServiceError = { error: InviteError; message: string };

export function normalizeInviteEmail(email: string): string {
  return normalizeEmail(email);
}

export function generateInviteToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export type IssuedInviteToken = { token: string; tokenHash: string; expiresAt: Date };

export function issueInviteToken(now: Date = new Date()): IssuedInviteToken {
  const token = generateInviteToken();
  return {
    token,
    tokenHash: hashInviteToken(token),
    expiresAt: new Date(now.getTime() + INVITE_EXPIRY_DAYS * DAY_MS),
  };
}

/**
 * `jane.doe@example.com` → `j***@example.com`. All an anonymous invite
 * lookup ever learns about the invitee. An email with an empty local part
 * (impossible for a validated address) masks fully.
 */
export function maskEmail(email: string): string {
  const normalized = normalizeInviteEmail(email);
  const at = normalized.indexOf("@");
  if (at <= 0) return "***";
  return `${normalized.slice(0, 1)}***${normalized.slice(at)}`;
}

/**
 * Is this membership row an invite nobody has accepted yet?
 *
 * Yes when it holds a token, or when its person has never signed in (a
 * placeholder user — invites sent before tokens existed have no token).
 *
 * `invitedAt` is deliberately NOT part of the rule. Before feature 078 the
 * sign-in link never cleared it, so real, active members still carry an old
 * date (about ten such rows on production on 2026-12-12). Reading it as
 * "pending" would list those members as invited and refuse to deactivate them.
 * The person's sign-in state is a required argument so that no caller can
 * forget to load it.
 */
export function isPendingInvite(row: {
  inviteTokenHash: string | null;
  user: { clerkId: string };
}): boolean {
  return row.inviteTokenHash != null || row.user.clerkId.startsWith("placeholder_");
}

type InviteRowCore = {
  id: string;
  userId: string;
  invitedAt: Date | null;
  inviteTokenHash: string | null;
  inviteExpiresAt: Date | null;
  /** Workspace rows only. A deactivated row is not an open invite. */
  deactivatedAt?: Date | null;
};

export type WorkspaceInviteRow = InviteRowCore & {
  workspaceId: string;
  isActive: boolean;
  deactivatedAt: Date | null;
  workspace: { name: string; slug: string };
  user: { email: string; name: string | null };
};

export type CompanyInviteRow = InviteRowCore & {
  companyId: string;
  company: { name: string; slug: string };
  user: { email: string; name: string | null };
};

export type InviteLookupResult =
  | { kind: "workspace"; invite: WorkspaceInviteRow }
  | { kind: "company"; invite: CompanyInviteRow }
  | null;

/**
 * Look an invite up BY TOKEN HASH. A row whose hash was cleared (accepted)
 * or that was withdrawn is indistinguishable from a token that never
 * existed — both NOT_FOUND (data-model.md: the hash is null once accepted).
 */
export async function findInviteByToken(db: Db, token: string): Promise<InviteLookupResult> {
  const tokenHash = hashInviteToken(token);
  const wm = await db.workspaceMember.findFirst({
    where: { inviteTokenHash: tokenHash, workspace: { deletedAt: null } },
    select: {
      id: true,
      workspaceId: true,
      userId: true,
      isActive: true,
      deactivatedAt: true,
      invitedAt: true,
      inviteTokenHash: true,
      inviteExpiresAt: true,
      workspace: { select: { name: true, slug: true } },
      user: { select: { email: true, name: true } },
    },
  });
  if (wm) return { kind: "workspace", invite: wm };

  const cm = await db.companyMember.findFirst({
    where: { inviteTokenHash: tokenHash, company: { deletedAt: null } },
    select: {
      id: true,
      companyId: true,
      userId: true,
      invitedAt: true,
      inviteTokenHash: true,
      inviteExpiresAt: true,
      company: { select: { name: true, slug: true } },
      user: { select: { email: true, name: true } },
    },
  });
  if (cm) return { kind: "company", invite: cm };
  return null;
}

type InviteState = "ok" | "expired" | "used";

function inviteState(invite: InviteRowCore, now: Date): InviteState {
  if (invite.invitedAt === null) return "used";
  if (invite.deactivatedAt != null) return "used";
  if (invite.inviteExpiresAt !== null && invite.inviteExpiresAt.getTime() < now.getTime()) {
    return "expired";
  }
  return "ok";
}

/**
 * GET /invites/:token payload. Response shaping stays in the service so the
 * route cannot leak more than this: name, inviter (null until invites record
 * who sent them — there is no invitedBy column today), masked email, expiry.
 */
export function buildInvitePreview(
  lookup: NonNullable<InviteLookupResult>,
  now: Date = new Date(),
): { ok: true; preview: InviteLookup } | InviteServiceError {
  const state = inviteState(lookup.invite, now);
  if (state === "expired") {
    return { error: INVITE_EXPIRED, message: "This invitation has expired." };
  }
  if (state === "used") {
    return { error: INVITE_USED, message: "This invitation has already been used." };
  }
  const inviteType: InviteType = lookup.kind;
  return {
    ok: true,
    preview: {
      inviteType,
      name: lookup.kind === "workspace" ? lookup.invite.workspace.name : lookup.invite.company.name,
      inviterName: null,
      email: maskEmail(lookup.invite.user.email),
      expiresAt: lookup.invite.inviteExpiresAt?.toISOString() ?? "",
    },
  };
}

export async function getInvitePreview(
  prisma: PrismaClient,
  token: string,
): Promise<{ ok: true; preview: InviteLookup } | InviteServiceError> {
  const lookup = await findInviteByToken(prisma, token);
  if (!lookup) return { error: "NOT_FOUND", message: "Invitation not found" };
  return buildInvitePreview(lookup);
}

/**
 * Re-sync seats for the company a workspace belongs to (accept / decline /
 * withdraw / expiry all change the company's seat map).
 */
async function syncWorkspaceCompanySeatsById(db: Db, workspaceId: string): Promise<void> {
  const ws = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: { companyId: true },
  });
  if (ws?.companyId) {
    await scheduleSeatSync(ws.companyId);
  }
}

/**
 * A placeholder user with NO membership at all is an invite artifact — the
 * email address was only ever referenced by this invitation. Remove it.
 * Real users are never touched, whatever their membership state.
 *
 * Call it after the commit that ended the invitation: somebody who is still named elsewhere (a routine, a process, an
 * approval) cannot be deleted, and inside a transaction that refusal would undo everything. The person then stays,
 * without any access.
 */
export async function removeOrphanedPlaceholderUser(prisma: PrismaClient, userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, clerkId: true },
  });
  if (!user || !user.clerkId.startsWith("placeholder_")) return false;
  const [wsCount, coCount, ownedWorkflows] = await Promise.all([
    prisma.workspaceMember.count({ where: { userId } }),
    prisma.companyMember.count({ where: { userId } }),
    // A workflow owner is restricted from deletion (spec 080, R6); such a user is left in place.
    prisma.workflow.count({ where: { ownerId: userId } }),
  ]);
  if (wsCount > 0 || coCount > 0 || ownedWorkflows > 0) return false;
  try {
    // Not if they accepted, or were invited again, a moment ago.
    const { count } = await prisma.user.deleteMany({
      where: { id: userId, clerkId: user.clerkId, memberships: { none: {} }, companyMemberships: { none: {} } },
    });
    return count === 1;
  } catch (err) {
    if (isStillNamed(err)) return false;
    throw err;
  }
}

/** A refused foreign key. PostgreSQL 18 has a code of its own for it, which Prisma does not translate. */
function isStillNamed(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code === "P2003" || err.code === "P2014";
  return err instanceof Prisma.PrismaClientUnknownRequestError && err.message.includes("23001");
}

// Fields cleared when a pending invite becomes an accepted membership.
// WorkspaceMember additionally carries deactivatedAt (CompanyMember has no
// such column).
const WORKSPACE_ACCEPTED_FIELDS = {
  isActive: true,
  deactivatedAt: null,
  invitedAt: null,
  inviteTokenHash: null,
  inviteExpiresAt: null,
} as const;

const COMPANY_ACCEPTED_FIELDS = {
  isActive: true,
  invitedAt: null,
  inviteTokenHash: null,
  inviteExpiresAt: null,
} as const;

/**
 * An accepted invitation opens the projects it names (spec 086), in the transaction that accepts it: those of the
 * workspace that are still there. The list is used once. The caller calls `projectAccessChanged` after the commit.
 */
async function joinInvitedProjects(db: Db, memberIds: string[]): Promise<void> {
  const accepted = await db.workspaceMember.findMany({
    where: { id: { in: memberIds }, inviteProjectIds: { isEmpty: false } },
    select: { id: true, userId: true, workspaceId: true, inviteProjectIds: true },
  });
  for (const { id, userId, workspaceId, inviteProjectIds } of accepted) {
    const projects = await db.project.findMany({
      where: { id: { in: inviteProjectIds }, workspaceId, deletedAt: null },
      select: { id: true },
    });
    await db.projectMember.createMany({
      data: projects.map((project) => ({ projectId: project.id, userId, role: "MEMBER" as const })),
      skipDuplicates: true,
    });
    await db.workspaceMember.update({ where: { id }, data: { inviteProjectIds: [] } });
  }
}

type JoinCompanyOpts = {
  /** False when the link alone set a password — the person is always MEMBER and an open company invite is closed. */
  identityProven?: boolean;
};

/**
 * In an installation, whoever comes into a workspace comes into its company too, in the same transaction
 * (spec 081 T063). With a signed-in acceptance, an open company invitation is accepted with its role.
 * Not on the cloud: a membership there is a paid seat.
 */
async function joinCompanyOfWorkspace(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
  opts: JoinCompanyOpts = {},
): Promise<void> {
  if (!isOwnInstallation()) return;
  const identityProven = opts.identityProven !== false;
  const { companyId } = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { companyId: true } });
  await tx.companyMember.createMany({
    data: [{ companyId, userId, role: "MEMBER", isActive: true }],
    skipDuplicates: true,
  });
  const open = { companyId, userId, inviteTokenHash: { not: null } };
  // The role of an invitation that ran out is not given any more.
  await tx.companyMember.updateMany({ where: { ...open, inviteExpiresAt: { lt: new Date() } }, data: { role: "MEMBER" } });
  if (identityProven) {
    await tx.companyMember.updateMany({ where: open, data: { ...COMPANY_ACCEPTED_FIELDS } });
  } else {
    await tx.companyMember.updateMany({
      where: open,
      data: { ...COMPANY_ACCEPTED_FIELDS, role: "MEMBER" },
    });
  }
}

/** Deletes open invitations to workspaces, with what was prepared for the person there. Returns how many. */
export async function endWorkspaceInvites(tx: Prisma.TransactionClient, where: Prisma.WorkspaceMemberWhereInput): Promise<number> {
  let deleted = 0;
  const ended = await tx.workspaceMember.findMany({ where, select: { id: true, userId: true, workspaceId: true, joinedAt: true } });
  for (const { id, userId, workspaceId, joinedAt } of ended) {
    const { count } = await tx.workspaceMember.deleteMany({ where: { AND: [{ id }, where] } });
    if (count === 0) continue;
    await forgetMember(tx, workspaceId, userId, { since: joinedAt });
    deleted += count;
  }
  return deleted;
}

/**
 * First sign-in acceptance: when a real, verified identity is linked to a
 * row that holds pending invitations, signing up with the invited address
 * IS the acceptance (used by auth.plugin.ts on email-link and by the
 * provider's user.created merge). Returns how many memberships were accepted.
 */
export async function acceptPendingInvitesForUser(
  db: Prisma.TransactionClient,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  const tokened = { inviteTokenHash: { not: null } };
  // An invite that ran out before the person signed up is not accepted by the
  // sign-up: it is removed, exactly as the daily sweep would remove it. A
  // placeholder's pending row is `isActive: true`, so leaving it in place
  // would hand the new account a working membership from a dead invite.
  const expired = { ...tokened, inviteExpiresAt: { not: null, lt: now } };
  await endWorkspaceInvites(db, { userId, ...expired });
  await db.companyMember.deleteMany({ where: { userId, ...expired } });

  const joins = await pendingWorkspaceJoins(db, userId, now);
  const [ws, co, wsLegacy, coLegacy] = await Promise.all([
    db.workspaceMember.updateMany({
      // `deactivatedAt: null`: an admin who deactivated a pending invitee is
      // not overruled by that person signing up.
      where: { userId, deactivatedAt: null, ...tokened },
      data: { ...WORKSPACE_ACCEPTED_FIELDS },
    }),
    db.companyMember.updateMany({
      where: { userId, ...tokened },
      data: { ...COMPANY_ACCEPTED_FIELDS },
    }),
    // Rows from before tokens existed: the date is cleared and nothing else
    // changes. A placeholder's row is already active (that was the old model);
    // an inactive row was switched off by someone and stays off.
    db.workspaceMember.updateMany({
      where: { userId, inviteTokenHash: null, invitedAt: { not: null } },
      data: { invitedAt: null },
    }),
    db.companyMember.updateMany({
      where: { userId, inviteTokenHash: null, invitedAt: { not: null } },
      data: { invitedAt: null },
    }),
  ]);
  await joinInvitedProjects(db, joins.map(({ memberId }) => memberId));
  return ws.count + co.count + wsLegacy.count + coLegacy.count;
}

async function checkInvite(
  lookup: NonNullable<InviteLookupResult>,
  callerEmail: string,
  now: Date,
): Promise<InviteServiceError | null> {
  const state = inviteState(lookup.invite, now);
  if (state === "expired") {
    return { error: INVITE_EXPIRED, message: "This invitation has expired." };
  }
  if (state === "used") {
    return { error: INVITE_USED, message: "This invitation has already been used." };
  }
  if (normalizeInviteEmail(callerEmail) !== normalizeInviteEmail(lookup.invite.user.email)) {
    return {
      error: INVITE_EMAIL_MISMATCH,
      message: "This invitation was sent to a different email address.",
    };
  }
  return null;
}

async function acceptWorkspaceInvite(
  prisma: PrismaClient,
  invite: WorkspaceInviteRow,
  caller: { id: string; email: string },
): Promise<InviteServiceError | null> {
  const callersOwnRow = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId: caller.id } },
    select: { id: true },
  });
  if (callersOwnRow && invite.userId !== caller.id) {
    // The caller already holds a membership in this workspace — the invite
    // cannot apply to them.
    return { error: INVITE_USED, message: "This invitation has already been used." };
  }
  const placeholderId = invite.userId;
  await prisma.$transaction(async (tx) => {
    if (callersOwnRow) {
      // The invite was issued directly to the caller's own row (existing
      // user invited by email): activate it.
      await tx.workspaceMember.update({
        where: { id: callersOwnRow.id },
        data: { ...WORKSPACE_ACCEPTED_FIELDS },
      });
    } else {
      // Placeholder invite: the membership goes to the caller, with the teams
      // and roles that were prepared for them.
      await tx.workspaceMember.update({
        where: { id: invite.id },
        data: { ...WORKSPACE_ACCEPTED_FIELDS, userId: caller.id },
      });
      await moveMembership(tx, invite.workspaceId, placeholderId, caller.id);
    }
    await joinInvitedProjects(tx, [invite.id]);
    await joinCompanyOfWorkspace(tx, invite.workspaceId, caller.id);
  });
  if (placeholderId !== caller.id) await removeOrphanedPlaceholderUser(prisma, placeholderId);
  await projectAccessChanged({ workspaceId: invite.workspaceId });
  await syncWorkspaceCompanySeatsById(prisma, invite.workspaceId);
  // Spec 080 (T116): the accepted row is the join. Published after the transaction above has committed.
  await publishMemberJoined(prisma, [
    {
      memberId: callersOwnRow ? callersOwnRow.id : invite.id,
      workspaceId: invite.workspaceId,
      userId: caller.id,
      actorId: caller.id,
    },
  ]);
  return null;
}

/**
 * The workspace invites a sign-up is about to accept (acceptPendingInvitesForUser), read before it runs, so the
 * caller can publish `member.joined` after its transaction commits. Expired invites are left out: the same sweep
 * removes them rather than accepting them.
 */
export async function pendingWorkspaceJoins(db: Db, userId: string, now: Date = new Date()): Promise<MemberJoin[]> {
  const rows = await db.workspaceMember.findMany({
    where: {
      userId,
      deactivatedAt: null,
      inviteTokenHash: { not: null },
      OR: [{ inviteExpiresAt: null }, { inviteExpiresAt: { gte: now } }],
    },
    select: { id: true, workspaceId: true },
  });
  return rows.map((row) => ({ memberId: row.id, workspaceId: row.workspaceId, userId, actorId: userId }));
}

async function acceptCompanyInvite(
  prisma: PrismaClient,
  invite: CompanyInviteRow,
  caller: { id: string; email: string },
): Promise<InviteServiceError | null> {
  const callersOwnRow = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId: invite.companyId, userId: caller.id } },
    select: { id: true },
  });
  if (callersOwnRow && invite.userId !== caller.id) {
    return { error: INVITE_USED, message: "This invitation has already been used." };
  }
  const placeholderId = invite.userId;
  await prisma.$transaction(async (tx) => {
    if (callersOwnRow) {
      await tx.companyMember.update({
        where: { id: callersOwnRow.id },
        data: { ...COMPANY_ACCEPTED_FIELDS },
      });
    } else {
      await tx.companyMember.update({
        where: { id: invite.id },
        data: { ...COMPANY_ACCEPTED_FIELDS, userId: caller.id },
      });
    }
  });
  if (placeholderId !== caller.id) await removeOrphanedPlaceholderUser(prisma, placeholderId);
  await scheduleSeatSync(invite.companyId);
  return null;
}

/**
 * Accept an invite as a signed-in person. If the invite was issued to a
 * placeholder and the caller is a real user with the same (lower-cased)
 * email, the membership moves to the caller's own row and the orphaned
 * placeholder is removed — in one transaction.
 */
export async function acceptInvite(
  prisma: PrismaClient,
  token: string,
  caller: { id: string; email: string },
): Promise<{ ok: true; inviteType: InviteType; slug: string } | InviteServiceError> {
  const lookup = await findInviteByToken(prisma, token);
  if (!lookup) return { error: "NOT_FOUND", message: "Invitation not found" };
  const problem = await checkInvite(lookup, caller.email, new Date());
  if (problem) return problem;

  // The slug goes back to the person who has just become a member, never to
  // the anonymous lookup: it tells the page which workspace or company to open.
  if (lookup.kind === "workspace") {
    const failure = await acceptWorkspaceInvite(prisma, lookup.invite, caller);
    if (failure) return failure;
    return { ok: true, inviteType: "workspace", slug: lookup.invite.workspace.slug };
  }
  const failure = await acceptCompanyInvite(prisma, lookup.invite, caller);
  if (failure) return failure;
  return { ok: true, inviteType: "company", slug: lookup.invite.company.slug };
}

/**
 * Decline an invite: the pending membership row is removed, a placeholder
 * user left with no membership at all is removed, seats are re-synced. The
 * same email-equality rule as accept applies (contracts/api-changes.md).
 */
export async function declineInvite(
  prisma: PrismaClient,
  token: string,
  caller: { id: string; email: string },
): Promise<{ ok: true; inviteType: InviteType } | InviteServiceError> {
  const lookup = await findInviteByToken(prisma, token);
  if (!lookup) return { error: "NOT_FOUND", message: "Invitation not found" };
  const problem = await checkInvite(lookup, caller.email, new Date());
  if (problem) return problem;

  if (lookup.kind === "workspace") {
    const invite = lookup.invite;
    await prisma.$transaction((tx) => endWorkspaceInvites(tx, { id: invite.id }));
    await removeOrphanedPlaceholderUser(prisma, invite.userId);
    await projectAccessChanged({ workspaceId: invite.workspaceId });
    await syncWorkspaceCompanySeatsById(prisma, invite.workspaceId);
    return { ok: true, inviteType: "workspace" };
  }
  const invite = lookup.invite;
  await prisma.companyMember.delete({ where: { id: invite.id } });
  await removeOrphanedPlaceholderUser(prisma, invite.userId);
  await scheduleSeatSync(invite.companyId);
  return { ok: true, inviteType: "company" };
}

/**
 * Withdraw (owner/admin removing a still-pending member): the row is
 * removed, the token dies with it, an orphaned placeholder user is removed,
 * seats are re-synced. NOT_PENDING for a row that is not an invitation —
 * active members are removed through the ordinary remove-member paths,
 * which never delete a user.
 */
export async function withdrawWorkspaceInvite(
  prisma: PrismaClient,
  workspaceId: string,
  memberId: string,
  actorId: string,
): Promise<{ ok: true } | InviteServiceError> {
  const member = await prisma.workspaceMember.findFirst({
    where: { id: memberId, workspaceId },
    select: { id: true, userId: true, role: true, roleId: true, inviteTokenHash: true, user: { select: { clerkId: true } } },
  });
  if (!member) return { error: "NOT_FOUND", message: "Member not found" };
  if (!isPendingInvite(member)) {
    return { error: "NOT_PENDING", message: "This is not a pending invite — use delete or deactivate" };
  }
  await prisma.$transaction((tx) => endWorkspaceInvites(tx, { id: member.id }));
  await removeOrphanedPlaceholderUser(prisma, member.userId);
  await projectAccessChanged({ workspaceId });
  await logRoleAudit(prisma, workspaceId, actorId, "invite_withdrawn", {
    roleId: member.roleId ?? undefined,
    targetType: "user",
    targetId: member.userId,
    before: { type: member.role },
  });
  await syncWorkspaceCompanySeatsById(prisma, workspaceId);
  return { ok: true };
}

export async function withdrawCompanyInvite(
  prisma: PrismaClient,
  companyId: string,
  targetUserId: string,
): Promise<{ ok: true } | InviteServiceError> {
  const member = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId: targetUserId } },
    select: { id: true, userId: true, inviteTokenHash: true, user: { select: { clerkId: true } } },
  });
  if (!member) return { error: "NOT_FOUND", message: "Member not found" };
  if (!isPendingInvite(member)) {
    return { error: "NOT_PENDING", message: "This is not a pending invite — use remove instead" };
  }
  await prisma.companyMember.delete({ where: { id: member.id } });
  await removeOrphanedPlaceholderUser(prisma, member.userId);
  await scheduleSeatSync(companyId);
  return { ok: true };
}

/**
 * Resend: a NEW token replaces the hash and the expiry moves to 14 days
 * from now. Returns the token so the route can build the email link — the
 * route must send it ONLY in the email.
 */
export async function resendWorkspaceInvite(
  prisma: PrismaClient,
  workspaceId: string,
  memberId: string,
): Promise<{ ok: true; token: string; email: string } | InviteServiceError> {
  const member = await prisma.workspaceMember.findFirst({
    where: { id: memberId, workspaceId },
    select: { id: true, inviteTokenHash: true, user: { select: { email: true, clerkId: true } } },
  });
  if (!member) return { error: "NOT_FOUND", message: "Member not found" };
  if (!isPendingInvite(member)) {
    return { error: "NOT_PENDING", message: "This member has already accepted — no invite to resend" };
  }
  const issued = issueInviteToken();
  await prisma.workspaceMember.update({
    where: { id: member.id },
    data: { invitedAt: new Date(), inviteTokenHash: issued.tokenHash, inviteExpiresAt: issued.expiresAt },
  });
  return { ok: true, token: issued.token, email: normalizeInviteEmail(member.user.email) };
}

export async function resendCompanyInvite(
  prisma: PrismaClient,
  companyId: string,
  targetUserId: string,
  actorUserId: string,
  opts: {
    /** Asked AFTER the permission and pending checks, so a caller who may not
     *  resend cannot use up the target's daily allowance. False = refuse. */
    withinDailyAllowance?: () => Promise<boolean>;
  } = {},
): Promise<{ ok: true; token: string; email: string } | InviteServiceError> {
  // Same permission as inviting: an active company ADMIN or OWNER. A resend
  // sends an email, kills the previous link and moves the expiry.
  const actor = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId: actorUserId } },
    select: { isActive: true, role: true },
  });
  if (!actor || !actor.isActive || (actor.role !== "OWNER" && actor.role !== "ADMIN")) {
    return { error: "FORBIDDEN", message: "Requires Company ADMIN or OWNER" };
  }
  const member = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId: targetUserId } },
    select: { id: true, role: true, inviteTokenHash: true, user: { select: { email: true, clerkId: true } } },
  });
  if (!member) return { error: "NOT_FOUND", message: "Member not found" };
  // An installation shows the new link to the person who asks for it: an admin could take the owner's place with it.
  if (member.role === "OWNER" && actor.role !== "OWNER") {
    return { error: "FORBIDDEN", message: "Only the company OWNER can resend an invitation for an owner" };
  }
  if (!isPendingInvite(member)) {
    return { error: "NOT_PENDING", message: "This member has already accepted — no invite to resend" };
  }
  if (opts.withinDailyAllowance && !(await opts.withinDailyAllowance())) {
    return { error: "RATE_LIMIT_EXCEEDED", message: "This invite has been resent too many times today." };
  }
  const issued = issueInviteToken();
  await prisma.companyMember.update({
    where: { id: member.id },
    data: { invitedAt: new Date(), inviteTokenHash: issued.tokenHash, inviteExpiresAt: issued.expiresAt },
  });
  return { ok: true, token: issued.token, email: normalizeInviteEmail(member.user.email) };
}

/**
 * A link proves one invitation. A placeholder's other rows are stored active, so they are switched off
 * here: those with a link keep it and are accepted with it, and one without (copied with a duplicated
 * workspace) waits for an admin.
 */
async function switchOffOtherMemberships(
  tx: Prisma.TransactionClient,
  userId: string,
  acceptedMemberId: string,
  now: Date,
): Promise<void> {
  const others = { userId, id: { not: acceptedMemberId } };
  const expired = { ...others, inviteTokenHash: { not: null }, inviteExpiresAt: { not: null, lt: now } };
  await endWorkspaceInvites(tx, expired);
  await tx.companyMember.deleteMany({ where: expired });
  await tx.workspaceMember.updateMany({ where: others, data: { isActive: false } });
  await tx.companyMember.updateMany({ where: others, data: { isActive: false } });
}

/** Rolls the acceptance back when another request was faster. */
class InviteClaimLost extends Error {}

const USED: InviteServiceError = {
  error: INVITE_USED,
  message: "This invitation has already been used.",
};

const ACCOUNT_EXISTS: InviteServiceError = {
  error: INVITE_ACCOUNT_EXISTS,
  message: "This invitation is for an existing account. Sign in, then accept the invitation.",
};

export type AcceptInviteWithPasswordResult =
  | { ok: true; inviteType: InviteType; slug: string; sessionToken: string }
  | InviteServiceError
  | AuthRefusal;

/**
 * Community edition: placeholder invitee sets name and password, accepts THIS link only, and
 * receives a session. Password is checked before the link is claimed.
 */
export async function acceptInviteWithPassword(
  prisma: PrismaClient,
  redis: Redis | null,
  input: {
    token: string;
    name: string;
    password: string;
    sessionCookie: string | null;
    ipAddress: string;
    userAgent: string | null;
  },
): Promise<AcceptInviteWithPasswordResult> {
  if (input.sessionCookie) {
    const live = await findLiveSession(prisma, input.sessionCookie);
    if (live) {
      return {
        error: INVITE_SIGNED_IN_AS_OTHER,
        message: "Sign out, then open the invitation link again to join with a new account.",
      };
    }
  }

  const lookup = await findInviteByToken(prisma, input.token);
  if (!lookup) return { error: "NOT_FOUND", message: "Invitation not found" };

  const now = new Date();
  const state = inviteState(lookup.invite, now);
  if (state === "expired") {
    return { error: INVITE_EXPIRED, message: "This invitation has expired." };
  }
  if (state === "used") {
    return USED;
  }

  const invitee = await prisma.user.findUnique({
    where: { id: lookup.invite.userId },
    select: { id: true, clerkId: true, email: true, deletedAt: true },
  });
  if (!invitee || invitee.deletedAt !== null) {
    return { error: "NOT_FOUND", message: "Invitation not found" };
  }
  if (!invitee.clerkId.startsWith("placeholder_")) {
    return ACCOUNT_EXISTS;
  }

  const passwordReasons = validateNewPassword(input.password, { email: invitee.email });
  if (passwordReasons.length > 0) return passwordRejected(passwordReasons);

  const limit = await registerAttempt(redis, invitee.email, input.ipAddress);
  if (!limit.allowed) return tooManyAttempts(limit);

  const passwordHash = await hashPassword(input.password);

  let sessionToken: string;
  try {
    sessionToken = await prisma.$transaction(async (tx) => {
      // The person first: two links of one placeholder used at the same moment then wait for each
      // other here, instead of each holding the membership that the other needs.
      const person = await tx.user.updateMany({
        where: { id: invitee.id, clerkId: invitee.clerkId, deletedAt: null },
        data: { clerkId: newLocalClerkId(), name: input.name },
      });
      if (person.count !== 1) throw new InviteClaimLost();

      const open = {
        id: lookup.invite.id,
        inviteTokenHash: hashInviteToken(input.token),
        invitedAt: { not: null },
        OR: [{ inviteExpiresAt: null }, { inviteExpiresAt: { gte: now } }],
      };
      const claim =
        lookup.kind === "workspace"
          ? await tx.workspaceMember.updateMany({
              where: { ...open, deactivatedAt: null },
              data: { ...WORKSPACE_ACCEPTED_FIELDS },
            })
          : await tx.companyMember.updateMany({ where: open, data: { ...COMPANY_ACCEPTED_FIELDS } });
      if (claim.count !== 1) throw new InviteClaimLost();

      await tx.localCredential.create({
        data: { userId: invitee.id, passwordHash, passwordChangedAt: now },
      });
      await switchOffOtherMemberships(tx, invitee.id, lookup.invite.id, now);
      if (lookup.kind === "workspace") {
        await joinInvitedProjects(tx, [lookup.invite.id]);
        await joinCompanyOfWorkspace(tx, lookup.invite.workspaceId, invitee.id, { identityProven: false });
      }

      const session = await createSession(tx, {
        userId: invitee.id,
        secondFactorAt: null,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
        ipAddress: input.ipAddress,
      });
      return session.token;
    });
  } catch (err) {
    if (!(err instanceof InviteClaimLost)) throw err;
    const still = await findInviteByToken(prisma, input.token);
    return still && inviteState(still.invite, now) === "ok" ? ACCOUNT_EXISTS : USED;
  }

  if (lookup.kind === "workspace") {
    const { id: memberId, workspaceId, workspace } = lookup.invite;
    await projectAccessChanged({ workspaceId });
    await syncWorkspaceCompanySeatsById(prisma, workspaceId);
    await publishMemberJoined(prisma, [{ memberId, workspaceId, userId: invitee.id, actorId: invitee.id }]);
    return { ok: true, inviteType: "workspace", slug: workspace.slug, sessionToken };
  }
  await scheduleSeatSync(lookup.invite.companyId);
  return { ok: true, inviteType: "company", slug: lookup.invite.company.slug, sessionToken };
}
