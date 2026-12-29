import type { Prisma, PrismaClient } from "@prisma/client";
import type { CompanySignInSettingsResponse } from "@axon/shared-types";
import type { Redis } from "ioredis";
import { PRODUCT_NAME } from "@axon/shared-types";
import { isMailAvailable, sendMail } from "../mail/transport.js";
import { createNotification } from "../notification.service.js";
import { upsertPolicy } from "../policy/auth-policy.service.js";
import { isPendingInvite } from "../invite.service.js";
import { createPasswordResetLink } from "./password-change.service.js";
import { endUserAccess } from "../access-cutoff.service.js";
import { recordSecurityEvent } from "./security-event.service.js";
import { disconnectLocalSessionSockets } from "./session-cutoff.service.js";
import { endAllSessions } from "./session.service.js";
import { disableTwoStep } from "./totp.service.js";

const ADMIN_LINK_VALID_MS = 24 * 60 * 60 * 1000;

const OWNS_SHARED_WORKSPACE = {
  role: "OWNER",
  isActive: true,
  inviteTokenHash: null,
  workspace: { isPersonal: false, deletedAt: null },
} satisfies Prisma.WorkspaceMemberWhereInput;

export type AdminAuthErrorCode =
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "AUTH_ADMIN_CANNOT_ACT_ON_OWNER"
  | "AUTH_ADMIN_SELF_ACTION"
  | "AUTH_ADMIN_TARGET_PENDING"
  | "AUTH_ADMIN_REQUIRE_TWO_STEP";

export type AdminAuthError = { error: AdminAuthErrorCode; message: string };

type ActiveMember = {
  userId: string;
  role: "OWNER" | "ADMIN" | "MEMBER";
  user: { clerkId: string; email: string; isSystemAdmin: boolean };
};

async function loadCompanyMemberTarget(
  db: PrismaClient,
  companyId: string,
  userId: string,
): Promise<
  | { state: "missing" }
  | { state: "pending_placeholder" }
  | { state: "active"; member: ActiveMember }
> {
  const row = await db.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId } },
    select: {
      isActive: true,
      role: true,
      inviteTokenHash: true,
      user: { select: { clerkId: true, email: true, isSystemAdmin: true } },
    },
  });
  if (!row) return { state: "missing" };
  if (row.user.clerkId.startsWith("placeholder_") && isPendingInvite(row)) {
    return { state: "pending_placeholder" };
  }
  if (!row.isActive || isPendingInvite(row)) return { state: "missing" };
  return {
    state: "active",
    member: { userId, role: row.role, user: row.user },
  };
}

async function assertCompanyAdmin(
  db: PrismaClient,
  companyId: string,
  actorId: string,
): Promise<{ role: "OWNER" | "ADMIN" } | AdminAuthError> {
  const actor = await db.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId: actorId } },
    select: { isActive: true, role: true },
  });
  if (!actor || !actor.isActive || (actor.role !== "OWNER" && actor.role !== "ADMIN")) {
    return { error: "FORBIDDEN", message: "Requires Company ADMIN or OWNER" };
  }
  return { role: actor.role };
}

async function guardMemberTarget(
  db: PrismaClient,
  companyId: string,
  actorId: string,
  targetUserId: string,
  opts: { allowSelf: boolean },
): Promise<
  | { actorRole: "OWNER" | "ADMIN"; target: ActiveMember }
  | AdminAuthError
> {
  const admin = await assertCompanyAdmin(db, companyId, actorId);
  if ("error" in admin) return admin;

  if (!opts.allowSelf && actorId === targetUserId) {
    return {
      error: "AUTH_ADMIN_SELF_ACTION",
      message: "Use your account settings for your own password and two-step sign-in.",
    };
  }

  const loaded = await loadCompanyMemberTarget(db, companyId, targetUserId);
  if (loaded.state === "missing") {
    return { error: "NOT_FOUND", message: "Member not found" };
  }
  if (loaded.state === "pending_placeholder") {
    return {
      error: "AUTH_ADMIN_TARGET_PENDING",
      message: "This person has not finished joining yet — there is no password to reset.",
    };
  }
  const target = loaded.member;

  if (target.role === "OWNER" && admin.role !== "OWNER") {
    return {
      error: "AUTH_ADMIN_CANNOT_ACT_ON_OWNER",
      message: "Only another owner can reset an owner's sign-in settings.",
    };
  }

  // A new password opens everything this person can open, so the actor must hold at least as much.
  const refusal = {
    error: "FORBIDDEN",
    message: "This person's account reaches further than this company. Ask someone who manages all of it.",
  } as const;
  if (target.user.isSystemAdmin) {
    const actor = await db.user.findUnique({ where: { id: actorId }, select: { isSystemAdmin: true } });
    if (!actor?.isSystemAdmin) return refusal;
  }
  const elsewhere = await db.companyMember.findMany({
    where: { userId: targetUserId, companyId: { not: companyId }, isActive: true, company: { deletedAt: null } },
    select: { companyId: true, role: true },
  });
  for (const other of elsewhere) {
    const held = await assertCompanyAdmin(db, other.companyId, actorId);
    if ("error" in held || (other.role === "OWNER" && held.role !== "OWNER")) return refusal;
  }
  // The owner of a shared workspace answers only to the owner of the company it belongs to (spec 088).
  const owned = await db.workspaceMember.findMany({
    where: { userId: targetUserId, ...OWNS_SHARED_WORKSPACE },
    select: { workspace: { select: { companyId: true } } },
  });
  for (const ownedCompanyId of new Set([...(owned.length > 0 ? [companyId] : []), ...owned.map(({ workspace }) => workspace.companyId)])) {
    const held = await assertCompanyAdmin(db, ownedCompanyId, actorId);
    if ("error" in held || held.role !== "OWNER") {
      return {
        error: "AUTH_ADMIN_CANNOT_ACT_ON_OWNER",
        message: "This person owns a shared workspace. Only the owner of the company can reset their sign-in.",
      };
    }
  }

  return { actorRole: admin.role, target };
}

export async function adminCreatePasswordResetLink(
  db: PrismaClient,
  input: { companyId: string; targetUserId: string; actorId: string; ipAddress: string | null },
): Promise<{ ok: true; resetUrl: string } | AdminAuthError> {
  const guard = await guardMemberTarget(db, input.companyId, input.actorId, input.targetUserId, {
    allowSelf: false,
  });
  if ("error" in guard) return guard;

  const credential = await db.localCredential.findUnique({
    where: { userId: input.targetUserId },
    select: { userId: true },
  });
  if (!credential) {
    return {
      error: "AUTH_ADMIN_TARGET_PENDING",
      message: "This person has no password on this installation.",
    };
  }

  const resetUrl = await createPasswordResetLink(db, {
    userId: input.targetUserId,
    createdById: input.actorId,
    validForMs: ADMIN_LINK_VALID_MS,
  });
  await recordSecurityEvent(db, {
    type: "password_reset_by_admin",
    actorId: input.actorId,
    subjectUserId: input.targetUserId,
    ipAddress: input.ipAddress,
  });
  return { ok: true, resetUrl };
}

export async function adminResetMemberTwoStep(
  db: PrismaClient,
  input: { companyId: string; targetUserId: string; actorId: string; ipAddress: string | null },
): Promise<{ ok: true } | AdminAuthError> {
  const guard = await guardMemberTarget(db, input.companyId, input.actorId, input.targetUserId, {
    allowSelf: false,
  });
  if ("error" in guard) return guard;

  const credential = await db.localCredential.findUnique({
    where: { userId: input.targetUserId },
    select: { totpEnabledAt: true },
  });
  if (!credential?.totpEnabledAt) {
    return { ok: true };
  }

  const now = new Date();
  let endedSessions: string[] = [];
  await db.$transaction(async (tx) => {
    await disableTwoStep(tx, input.targetUserId);
    endedSessions = await endAllSessions(tx, input.targetUserId, "two_step_reset", now);
    await recordSecurityEvent(tx, {
      type: "two_step_reset_by_admin",
      actorId: input.actorId,
      subjectUserId: input.targetUserId,
      ipAddress: input.ipAddress,
    });
  });
  void disconnectLocalSessionSockets(endedSessions);
  await endUserAccess({ prisma: db, redis: null }, input.targetUserId);

  if (isMailAvailable()) {
    await sendMail({
      to: [guard.target.user.email],
      subject: `Two-step sign-in was reset on your ${PRODUCT_NAME} account`,
      html: `<p>A company administrator turned off two-step sign-in on your account and ended your open sessions. Set it up again from your account settings if you want it back.</p>`,
    }).catch(() => undefined);
  }

  await createNotification(db, {
    userIds: [input.targetUserId],
    about: null,
    type: "auth.two_step_reset",
    title: "Two-step sign-in was reset",
    body: "A company administrator turned off two-step sign-in and ended your open sessions.",
  });

  await endUserAccess({ prisma: db }, input.targetUserId);

  return { ok: true };
}

export async function adminSetTwoStepRequirement(
  db: PrismaClient,
  input: { companyId: string; required: boolean; actorId: string; ipAddress: string | null },
): Promise<{ ok: true; required: boolean } | AdminAuthError> {
  const admin = await assertCompanyAdmin(db, input.companyId, input.actorId);
  if ("error" in admin) return admin;

  if (input.required) {
    const actorCredential = await db.localCredential.findUnique({
      where: { userId: input.actorId },
      select: { totpEnabledAt: true },
    });
    if (!actorCredential?.totpEnabledAt) {
      return {
        error: "AUTH_ADMIN_REQUIRE_TWO_STEP",
        message: "Turn on two-step sign-in on your own account before requiring it for everyone.",
      };
    }
  }

  const nextMode = input.required ? ("enforce" as const) : ("off" as const);
  const written = await upsertPolicy(db, input.companyId, input.actorId, { mfaMode: nextMode });
  if ("error" in written) {
    return { error: "FORBIDDEN", message: written.message };
  }

  await recordSecurityEvent(db, {
    type: input.required ? "two_step_requirement_on" : "two_step_requirement_off",
    actorId: input.actorId,
    subjectUserId: null,
    ipAddress: input.ipAddress,
  });
  return { ok: true, required: input.required };
}

export async function adminGetCompanySignInSettings(
  db: PrismaClient,
  companyId: string,
  actorId: string,
): Promise<{ ok: true; data: CompanySignInSettingsResponse } | AdminAuthError> {
  const admin = await assertCompanyAdmin(db, companyId, actorId);
  if ("error" in admin) return admin;

  const [policy, rows] = await Promise.all([
    db.companyAuthPolicy.findUnique({ where: { companyId }, select: { mfaMode: true } }),
    db.companyMember.findMany({
      where: { companyId, isActive: true },
      select: {
        userId: true,
        user: { select: { localCredential: { select: { totpEnabledAt: true } } } },
      },
    }),
  ]);

  const twoStepRequired = policy?.mfaMode === "enforce";
  const members = rows.map((row) => {
    const credential = row.user.localCredential;
    return {
      userId: row.userId,
      hasPassword: credential !== null,
      twoStep: credential?.totpEnabledAt != null,
    };
  });

  return { ok: true, data: { twoStepRequired, members } };
}
