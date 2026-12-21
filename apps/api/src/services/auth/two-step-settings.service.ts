import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { TwoStepError } from "./errors.js";
import { confirmPassword, type SignedInPerson } from "./password-change.service.js";
import type { AuthResult } from "./refusals.js";
import {
  confirmEnrolment,
  disableTwoStep,
  newRecoveryCodes,
  startEnrolment,
  type StartEnrolmentResult,
} from "./totp.service.js";

const MESSAGES: Record<TwoStepError["code"], string> = {
  no_credential: "This account has no password here.",
  already_enabled: "Two-step sign-in is already on.",
  not_enabled: "Two-step sign-in is off.",
  enrolment_not_started: "Start the set-up of two-step sign-in again.",
  invalid_code: "That code is not correct.",
};

async function answer<T>(work: () => Promise<T>): Promise<AuthResult<T>> {
  try {
    return { data: await work() };
  } catch (err) {
    if (!(err instanceof TwoStepError)) throw err;
    const error = err.code === "invalid_code" ? "AUTH_INVALID_CODE" : "AUTH_TWO_STEP_STATE";
    return { error, message: MESSAGES[err.code], details: { reason: err.code } };
  }
}

export async function startTwoStep(
  db: PrismaClient,
  redis: Redis | null,
  person: SignedInPerson,
  password: string,
): Promise<AuthResult<StartEnrolmentResult>> {
  const confirmed = await confirmPassword(db, redis, person, password);
  return "error" in confirmed ? confirmed : answer(() => startEnrolment(db, person.userId));
}

/** This session has now shown a second factor; the others have not, and must when it is required. */
export async function confirmTwoStep(
  db: PrismaClient,
  person: SignedInPerson,
  code: string,
): Promise<AuthResult<{ recoveryCodes: string[] }>> {
  return answer(async () => {
    const recoveryCodes = await confirmEnrolment(db, person.userId, code);
    await db.localSession.updateMany({
      where: { id: person.sessionId, userId: person.userId },
      data: { secondFactorAt: new Date() },
    });
    return { recoveryCodes };
  });
}

export async function turnOffTwoStep(
  db: PrismaClient,
  redis: Redis | null,
  person: SignedInPerson,
  password: string,
): Promise<AuthResult<{ enabled: false }>> {
  const confirmed = await confirmPassword(db, redis, person, password);
  if ("error" in confirmed) return confirmed;
  await db.$transaction(async (tx) => {
    await disableTwoStep(tx, person.userId);
    await tx.localSession.updateMany({ where: { userId: person.userId }, data: { secondFactorAt: null } });
  });
  return { data: { enabled: false } };
}

export async function renewRecoveryCodes(
  db: PrismaClient,
  redis: Redis | null,
  person: SignedInPerson,
  password: string,
): Promise<AuthResult<{ recoveryCodes: string[] }>> {
  const confirmed = await confirmPassword(db, redis, person, password);
  if ("error" in confirmed) return confirmed;
  return answer(async () => ({ recoveryCodes: await newRecoveryCodes(db, person.userId) }));
}
