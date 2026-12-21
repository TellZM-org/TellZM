import type { Redis } from "ioredis";
import { normalizeEmail } from "../../lib/normalize-email.js";
import { clearAttempts, registerAttempt } from "./attempt-limit.service.js";
import { PasswordVerifyBusyError } from "./errors.js";
import { hashPassword, verifyAgainstNothing, verifyPassword } from "./password.service.js";
import { WRONG_PASSWORD, tooManyAttempts, type AuthRefusal, type AuthResult } from "./refusals.js";
import { recordSecurityEvent } from "./security-event.service.js";
import {
  createSession,
  endSession,
  findLiveSession,
  touchSession,
  type DbClient,
} from "./session.service.js";
import { issueSessionToken } from "./session-token.js";
import { issueSignInChallenge, passwordFingerprint, verifySignInChallenge } from "./sign-in-challenge.js";
import { verifySecondFactor } from "./totp.service.js";

/** Where a request comes from, for the limits and the list of sessions. */
export type Visitor = { ipAddress: string; userAgent: string | null };

export type SignInResult =
  | { kind: "session"; sessionToken: string }
  | { kind: "second_factor"; challenge: string };

const CHALLENGE_EXPIRED: AuthRefusal = {
  error: "AUTH_CHALLENGE_EXPIRED",
  message: "That took too long. Sign in again with your password.",
};

async function findPerson(db: DbClient, email: string) {
  return db.user.findFirst({
    where: { email: normalizeEmail(email), deletedAt: null },
    select: { id: true, localCredential: { select: { passwordHash: true, totpEnabledAt: true } } },
  });
}

/** Counts this try. The answer is the same whether or not the person exists. */
async function refuseTooMany(
  db: DbClient,
  redis: Redis | null,
  email: string,
  ipAddress: string,
): Promise<AuthRefusal | null> {
  const limit = await registerAttempt(redis, email, ipAddress);
  if (limit.allowed) return null;
  if (limit.firstBlock) {
    const person = await findPerson(db, email);
    await recordSecurityEvent(db, {
      type: "sign_in_blocked_too_many_attempts",
      actorId: null,
      subjectUserId: person?.id ?? null,
      ipAddress,
    });
  }
  return tooManyAttempts(limit);
}

/** Renews a hash made with older parameters. Returns the hash that is stored now. */
async function renewHash(db: DbClient, userId: string, password: string, stored: string): Promise<string> {
  try {
    const next = await hashPassword(password);
    const { count } = await db.localCredential.updateMany({
      where: { userId, passwordHash: stored },
      data: { passwordHash: next },
    });
    return count === 1 ? next : stored;
  } catch (err) {
    if (err instanceof PasswordVerifyBusyError) return stored; // next time
    throw err;
  }
}

export async function signIn(
  db: DbClient,
  redis: Redis | null,
  input: { email: string; password: string } & Visitor,
): Promise<AuthResult<SignInResult>> {
  const blocked = await refuseTooMany(db, redis, input.email, input.ipAddress);
  if (blocked) return blocked;

  const person = await findPerson(db, input.email);
  const credential = person?.localCredential;
  if (!person || !credential) {
    await verifyAgainstNothing(input.password); // costs the same, so time does not tell who exists
    return WRONG_PASSWORD;
  }
  const verified = await verifyPassword(input.password, credential.passwordHash);
  if (!verified.ok) return WRONG_PASSWORD;
  const passwordHash = verified.needsRehash
    ? await renewHash(db, person.id, input.password, credential.passwordHash)
    : credential.passwordHash;

  if (credential.totpEnabledAt !== null) {
    // The counters stay: who knows the password must not get endless tries at the code.
    return {
      data: { kind: "second_factor", challenge: issueSignInChallenge({ userId: person.id, passwordHash }) },
    };
  }
  return finishSignIn(db, redis, input.email, { userId: person.id, secondFactorAt: null, ...visitorOf(input) });
}

export async function completeSecondFactor(
  db: DbClient,
  redis: Redis | null,
  input: { challenge: string; code: string } & Visitor,
): Promise<AuthResult<SignInResult>> {
  const challenge = verifySignInChallenge(input.challenge);
  if (!challenge) return CHALLENGE_EXPIRED;
  const person = await db.user.findUnique({
    where: { id: challenge.userId },
    select: {
      email: true,
      deletedAt: true,
      localCredential: { select: { passwordHash: true, totpEnabledAt: true } },
    },
  });
  const credential = person?.localCredential;
  if (!person || person.deletedAt !== null || !credential?.totpEnabledAt) return CHALLENGE_EXPIRED;
  if (passwordFingerprint(credential.passwordHash) !== challenge.passwordFingerprint) return CHALLENGE_EXPIRED;

  const blocked = await refuseTooMany(db, redis, person.email, input.ipAddress);
  if (blocked) return blocked;
  if (!(await verifySecondFactor(db, challenge.userId, input.code))) {
    return { error: "AUTH_INVALID_CODE", message: "That code is not correct, or it was used before." };
  }
  return finishSignIn(db, redis, person.email, {
    userId: challenge.userId,
    secondFactorAt: new Date(),
    ...visitorOf(input),
  });
}

function visitorOf(input: Visitor): Visitor {
  return { ipAddress: input.ipAddress, userAgent: input.userAgent?.slice(0, 300) ?? null };
}

async function finishSignIn(
  db: DbClient,
  redis: Redis | null,
  email: string,
  session: { userId: string; secondFactorAt: Date | null } & Visitor,
): Promise<AuthResult<SignInResult>> {
  const { token } = await createSession(db, session);
  await clearAttempts(redis, email, session.ipAddress);
  return { data: { kind: "session", sessionToken: token } };
}

/** The cookie's session for a token that lives 60 seconds. */
export async function exchangeSessionCookie(
  db: DbClient,
  sessionToken: string | null,
): Promise<AuthResult<{ token: string; expiresAt: Date }>> {
  const session = sessionToken === null ? null : await findLiveSession(db, sessionToken);
  if (!session) return { error: "AUTH_NO_SESSION", message: "You are not signed in." };
  await touchSession(db, session.sessionId);
  return {
    data: issueSessionToken({
      sub: session.sub,
      sid: session.sessionId,
      firstFactorAt: session.createdAt,
      secondFactorAt: session.secondFactorAt,
    }),
  };
}

export async function signOut(db: DbClient, sessionToken: string | null): Promise<string | null> {
  const session = sessionToken === null ? null : await findLiveSession(db, sessionToken);
  if (!session) return null;
  return endSession(db, { sessionId: session.sessionId, userId: session.userId, reason: "sign_out" });
}
