import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { PRODUCT_NAME } from "@axon/shared-types";
import { appUrl } from "../../lib/public-urls.js";
import { normalizeEmail } from "../../lib/normalize-email.js";
import { isMailAvailable, sendMail } from "../mail/transport.js";
import { clearAttempts, registerAttempt, registerForgotAttempt } from "./attempt-limit.service.js";
import { hashPassword, validateNewPassword, verifyPassword } from "./password.service.js";
import { WRONG_CURRENT_PASSWORD, passwordRejected, tooManyAttempts, type AuthRefusal, type AuthResult } from "./refusals.js";
import { endUserAccess } from "../access-cutoff.service.js";
import { disconnectLocalSessionSockets } from "./session-cutoff.service.js";
import { endAllSessions, endOtherSessions, withDbTransaction, type DbClient } from "./session.service.js";

const MAILED_LINK_VALID_MS = 60 * 60 * 1000;

const LINK_INVALID: AuthRefusal = {
  error: "AUTH_LINK_INVALID",
  message: "This link has expired or was already used. Ask for a new one.",
};

/** A signed-in person who wants to change something about how they sign in. */
export type SignedInPerson = { userId: string; email: string; sessionId: string; ipAddress: string };

function hashLinkToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Asks for the password again, with the limits of a sign-in: an open browser must not be a place to
 * guess it. Returns the stored hash, so that a later write can insist that it did not change.
 */
export async function confirmPassword(
  db: PrismaClient,
  redis: Redis | null,
  person: SignedInPerson,
  password: string,
): Promise<AuthResult<{ passwordHash: string }>> {
  const limit = await registerAttempt(redis, person.email, person.ipAddress);
  if (!limit.allowed) return tooManyAttempts(limit);
  const credential = await db.localCredential.findUnique({
    where: { userId: person.userId },
    select: { passwordHash: true },
  });
  if (!credential || !(await verifyPassword(password, credential.passwordHash)).ok) return WRONG_CURRENT_PASSWORD;
  await clearAttempts(redis, person.email, person.ipAddress);
  return { data: { passwordHash: credential.passwordHash } };
}

export async function changePassword(
  db: PrismaClient,
  redis: Redis | null,
  person: SignedInPerson,
  input: { current: string; next: string },
): Promise<AuthResult<{ changed: true }>> {
  const reasons = validateNewPassword(input.next, { email: person.email });
  if (reasons.length > 0) return passwordRejected(reasons);
  const confirmed = await confirmPassword(db, redis, person, input.current);
  if ("error" in confirmed) return confirmed;
  const passwordHash = await hashPassword(input.next);
  const now = new Date();
  const result = await db.$transaction(async (tx) => {
    const { count } = await tx.localCredential.updateMany({
      where: { userId: person.userId, passwordHash: confirmed.data.passwordHash },
      data: { passwordHash, passwordChangedAt: now },
    });
    if (count === 0) return WRONG_CURRENT_PASSWORD;
    const endedOther = await endOtherSessions(tx, person.userId, person.sessionId, "password_change", now);
    await tx.passwordReset.updateMany({ where: { userId: person.userId, usedAt: null }, data: { usedAt: now } });
    return { data: { changed: true as const }, endedOther };
  });
  if ("data" in result) void disconnectLocalSessionSockets(result.endedOther);
  if ("data" in result) return { data: result.data };
  return result;
}

/**
 * A link to choose a new password, shown or sent once: only the hash of its secret is kept. The
 * secret stands after `#`, so it reaches no server log. A new link cancels the earlier ones.
 */
export async function createPasswordResetLink(
  db: DbClient,
  input: { userId: string; createdById: string | null; validForMs: number },
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  await withDbTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${input.userId} FOR UPDATE`; // one link at a time
    await tx.passwordReset.updateMany({ where: { userId: input.userId, usedAt: null }, data: { usedAt: now } });
    await tx.passwordReset.create({
      data: {
        userId: input.userId,
        tokenHash: hashLinkToken(token),
        createdById: input.createdById,
        expiresAt: new Date(now.getTime() + input.validForMs),
      },
    });
  });
  return `${appUrl()}/sign-in/reset#token=${token}`;
}

export async function refuseTooManyForgotten(
  redis: Redis | null,
  email: string,
  ipAddress: string,
): Promise<AuthRefusal | null> {
  const limit = await registerForgotAttempt(redis, email, ipAddress);
  return limit.allowed ? null : tooManyAttempts(limit);
}

/**
 * Runs after the answer was sent, so that neither the answer nor its time tells who exists. Without
 * a mail transport it does nothing: a new link would cancel the one an admin has just handed over.
 */
export async function mailPasswordResetLink(db: PrismaClient, email: string): Promise<void> {
  if (!isMailAvailable()) return;
  const person = await db.user.findFirst({
    where: { email: normalizeEmail(email), deletedAt: null, localCredential: { isNot: null } },
    select: { id: true, email: true },
  });
  if (!person) return;
  const link = await createPasswordResetLink(db, {
    userId: person.id,
    createdById: null,
    validForMs: MAILED_LINK_VALID_MS,
  });
  await sendMail({
    to: [person.email],
    subject: `Choose a new ${PRODUCT_NAME} password`,
    html: `<p>Someone asked for a new password for your ${PRODUCT_NAME} account. This link works once, for one hour:</p>
<p><a href="${link}">Choose a new password</a></p>
<p>If it was not you, do nothing. Your password stays as it is.</p>`,
  });
}

export async function resetPassword(
  db: PrismaClient,
  redis: Redis | null,
  input: { token: string; next: string; ipAddress: string },
): Promise<AuthResult<{ changed: true }>> {
  const tokenHash = hashLinkToken(input.token);
  // Counted under the link, not under the person: their own sign-in tries stay untouched.
  const limit = await registerAttempt(redis, `link:${tokenHash}`, input.ipAddress);
  if (!limit.allowed) return tooManyAttempts(limit);
  const link = await db.passwordReset.findFirst({
    where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() }, user: { deletedAt: null } },
    select: { id: true, userId: true, user: { select: { email: true } } },
  });
  if (!link) return LINK_INVALID;
  const reasons = validateNewPassword(input.next, { email: link.user.email });
  if (reasons.length > 0) return passwordRejected(reasons); // the link is not used up
  const passwordHash = await hashPassword(input.next);
  const now = new Date();
  const result = await db.$transaction(async (tx) => {
    const { count } = await tx.passwordReset.updateMany({
      where: { id: link.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (count === 0) return LINK_INVALID;
    const person = await tx.user.findUnique({
      where: { id: link.userId },
      select: { clerkId: true, deletedAt: true },
    });
    if (!person || person.deletedAt || person.clerkId.startsWith("placeholder_")) return LINK_INVALID;
    // Created when missing: an installation restored from another one has people without a password.
    await tx.localCredential.upsert({
      where: { userId: link.userId },
      create: { userId: link.userId, passwordHash, passwordChangedAt: now },
      update: { passwordHash, passwordChangedAt: now },
    });
    const ended = await endAllSessions(tx, link.userId, "password_reset", now);
    // Whoever had a session could have connected an assistant with it, and its tokens outlive the password.
    await tx.assistantConnection.updateMany({ where: { userId: link.userId, revokedAt: null }, data: { revokedAt: now } });
    return { data: { changed: true as const }, ended };
  });
  if ("data" in result) {
    await disconnectLocalSessionSockets(result.ended);
    await endUserAccess({ prisma: db, redis }, link.userId);
    return { data: result.data };
  }
  return result;
}
