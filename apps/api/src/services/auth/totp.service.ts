import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { PRODUCT_NAME } from "@axon/shared-types";
import { decryptString, encryptString } from "../../lib/crypto.js";
import { TwoStepError } from "./errors.js";
import { withDbTransaction, type DbClient } from "./session.service.js";

const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_TOLERANCE_STEPS = 1;
const SECRET_BYTES = 20;
const RECOVERY_CODE_COUNT = 10;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function encryptionKey(): string {
  const key = process.env["ENCRYPTION_KEY"];
  if (!key) throw new Error("ENCRYPTION_KEY is required");
  return key;
}

function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(input: string): Buffer | null {
  const cleaned = input.replace(/=+$/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function hotp(secret: Buffer, counter: bigint, digits: number = TOTP_DIGITS): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(counter);
  const hmac = createHmac("sha1", secret).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const code =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  const otp = code % 10 ** digits;
  return otp.toString().padStart(digits, "0");
}

export function totpAt(secret: Buffer, timeMs: number): { code: string; step: number } {
  const step = Math.floor(timeMs / 1000 / TOTP_STEP_SECONDS);
  return { code: hotp(secret, BigInt(step)), step };
}

function normalizeTotpCode(code: string): string {
  return code.replace(/\s+/g, "");
}

/** Dashes, spaces and capitals do not matter: people type these from paper. */
function hashRecoveryCode(code: string): string {
  const normalized = code.toLowerCase().replace(/[\s-]+/g, "");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

function generateRecoveryCodes(): string[] {
  const codes: string[] = [];
  for (let i = 0; i < RECOVERY_CODE_COUNT; i += 1) {
    const raw = randomBytes(8).toString("hex");
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`);
  }
  return codes;
}

function otpauthUri(secretBase32: string, accountEmail: string): string {
  const label = encodeURIComponent(`${PRODUCT_NAME}:${accountEmail}`);
  const issuer = encodeURIComponent(PRODUCT_NAME);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${issuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
}

export type StartEnrolmentResult = {
  secretBase32: string;
  otpauthUri: string;
};

export async function startEnrolment(
  db: DbClient,
  userId: string,
): Promise<StartEnrolmentResult> {
  const cred = await db.localCredential.findUnique({
    where: { userId },
    select: { totpEnabledAt: true, user: { select: { email: true } } },
  });
  if (!cred) throw new TwoStepError("no_credential");
  if (cred.totpEnabledAt !== null) throw new TwoStepError("already_enabled");
  const secretBytes = randomBytes(SECRET_BYTES);
  const secretBase32 = encodeBase32(secretBytes);
  const secretEnc = encryptString(secretBase32, encryptionKey());
  // Only while two-step is still off: a confirmation that lands between the read and this write
  // would otherwise have its secret replaced, and lock the person out.
  const started = await db.localCredential.updateMany({
    where: { userId, totpEnabledAt: null },
    data: { totpSecretEnc: secretEnc, totpLastStep: null },
  });
  if (started.count === 0) throw new TwoStepError("already_enabled");
  return { secretBase32, otpauthUri: otpauthUri(secretBase32, cred.user.email) };
}

async function replaceRecoveryCodes(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await tx.recoveryCode.deleteMany({ where: { userId } });
  await tx.recoveryCode.createMany({
    data: codes.map((code) => ({ userId, codeHash: hashRecoveryCode(code) })),
  });
  return codes;
}

export async function confirmEnrolment(
  db: DbClient,
  userId: string,
  code: string,
  now: Date = new Date(),
): Promise<string[]> {
  const cred = await db.localCredential.findUnique({
    where: { userId },
    select: { totpEnabledAt: true, totpLastStep: true, totpSecretEnc: true },
  });
  if (!cred) throw new TwoStepError("no_credential");
  if (cred.totpEnabledAt !== null) throw new TwoStepError("already_enabled");
  if (!cred.totpSecretEnc) throw new TwoStepError("enrolment_not_started");
  const secret = decodeBase32(decryptString(cred.totpSecretEnc, encryptionKey()));
  const match = secret && verifyTotpCode(secret, normalizeTotpCode(code), cred.totpLastStep, now);
  if (!match) throw new TwoStepError("invalid_code");
  return withDbTransaction(db, async (tx) => {
    // One write decides: still off, and still the secret this code was checked against.
    const enabled = await tx.localCredential.updateMany({
      where: { userId, totpEnabledAt: null, totpSecretEnc: cred.totpSecretEnc },
      data: { totpEnabledAt: now, totpLastStep: match.step },
    });
    if (enabled.count === 0) throw new TwoStepError("invalid_code");
    return replaceRecoveryCodes(tx, userId);
  });
}

function verifyTotpCode(
  secret: Buffer,
  code: string,
  lastStep: number | null,
  now: Date,
): { step: number } | null {
  const timeMs = now.getTime();
  const currentStep = Math.floor(timeMs / 1000 / TOTP_STEP_SECONDS);
  for (let delta = -TOTP_TOLERANCE_STEPS; delta <= TOTP_TOLERANCE_STEPS; delta += 1) {
    const step = currentStep + delta;
    if (lastStep !== null && step <= lastStep) continue;
    const { code: expected } = totpAt(secret, step * TOTP_STEP_SECONDS * 1000);
    const a = Buffer.from(code, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length === b.length && timingSafeEqual(a, b)) return { step };
  }
  return null;
}

async function claimTotpStep(
  db: DbClient,
  userId: string,
  step: number,
): Promise<boolean> {
  const result = await db.$executeRaw`
    UPDATE "LocalCredential"
    SET "totpLastStep" = ${step}
    WHERE "userId" = ${userId}
      AND ("totpLastStep" IS NULL OR "totpLastStep" < ${step})
  `;
  return result > 0;
}

async function tryRecoveryCode(db: DbClient, userId: string, code: string, now: Date): Promise<boolean> {
  const hash = hashRecoveryCode(code);
  const result = await db.$executeRaw`
    UPDATE "RecoveryCode"
    SET "usedAt" = ${now}
    WHERE "userId" = ${userId}
      AND "codeHash" = ${hash}
      AND "usedAt" IS NULL
  `;
  return result > 0;
}

export async function verifySecondFactor(
  db: DbClient,
  userId: string,
  code: string,
  now: Date = new Date(),
): Promise<boolean> {
  const cred = await db.localCredential.findUnique({
    where: { userId },
    select: { totpEnabledAt: true, totpLastStep: true, totpSecretEnc: true },
  });
  if (!cred?.totpEnabledAt || !cred.totpSecretEnc) return false;
  const secret = decodeBase32(decryptString(cred.totpSecretEnc, encryptionKey()));
  if (!secret) return false;
  const normalized = normalizeTotpCode(code);
  if (/^[0-9]{6}$/.test(normalized)) {
    const match = verifyTotpCode(secret, normalized, cred.totpLastStep, now);
    if (!match) return false;
    return claimTotpStep(db, userId, match.step);
  }
  return tryRecoveryCode(db, userId, code, now);
}

export async function newRecoveryCodes(db: DbClient, userId: string): Promise<string[]> {
  const cred = await db.localCredential.findUnique({
    where: { userId },
    select: { totpEnabledAt: true },
  });
  if (!cred?.totpEnabledAt) throw new TwoStepError("not_enabled");
  return withDbTransaction(db, (tx) => replaceRecoveryCodes(tx, userId));
}

export async function disableTwoStep(db: DbClient, userId: string): Promise<void> {
  await withDbTransaction(db, async (tx) => {
    await tx.recoveryCode.deleteMany({ where: { userId } });
    await tx.localCredential.update({
      where: { userId },
      data: {
        totpSecretEnc: null,
        totpEnabledAt: null,
        totpLastStep: null,
      },
    });
  });
}

/** Exported for RFC 6238 test vectors (secret as raw bytes). */
export function generateTotpCodeForSecret(
  secret: Buffer,
  timeMs: number,
  digits: number = TOTP_DIGITS,
): string {
  const step = Math.floor(timeMs / 1000 / TOTP_STEP_SECONDS);
  return hotp(secret, BigInt(step), digits);
}
