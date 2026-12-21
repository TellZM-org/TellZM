import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { isCommonPassword } from "./common-passwords.js";
import { PasswordVerifyBusyError } from "./errors.js";

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

export const SCRYPT_N = 65536;
export const SCRYPT_R = 8;
export const SCRYPT_P = 2;
const KEY_LEN = 32;
const SALT_LEN = 16;

const MAX_N = 1 << 20;
const MAX_R = 32;
const MAX_P = 8;

const SCRYPT_QUEUE_LIMIT = 50;
const MAX_CONCURRENT_SCRYPT = 2;

type ScryptParams = { N: number; r: number; p: number };

let testScryptOverride: ScryptParams | null = null;

/** Smaller scrypt cost for tests only; production cannot set this. */
export function __setScryptParamsForTests(params: ScryptParams | null): void {
  if (process.env["VITEST"] !== "true" && process.env["VITEST"] !== "1") return;
  testScryptOverride = params;
}

function activeScryptParams(): ScryptParams {
  if (testScryptOverride) return testScryptOverride;
  return { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P };
}

function maxmemFor(params: ScryptParams): number {
  return 128 * params.N * params.r * Math.max(params.p, 1) * 2;
}

function normalizePassword(password: string): string {
  return password.normalize("NFKC");
}

function codePointCount(password: string): number {
  return [...normalizePassword(password)].length;
}

function formatStored(params: ScryptParams, salt: Buffer, key: Buffer): string {
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString("hex")}$${key.toString("hex")}`;
}

function parseStored(stored: string): { params: ScryptParams; salt: Buffer; key: Buffer } | null {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4] ?? "";
  const keyHex = parts[5] ?? "";
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N <= 0 ||
    r <= 0 ||
    p <= 0 ||
    N > MAX_N ||
    r > MAX_R ||
    p > MAX_P
  ) {
    return null;
  }
  if (!/^[0-9a-f]*$/i.test(saltHex) || saltHex.length !== SALT_LEN * 2) return null;
  if (!/^[0-9a-f]*$/i.test(keyHex) || keyHex.length !== KEY_LEN * 2) return null;
  return {
    params: { N, r, p },
    salt: Buffer.from(saltHex, "hex"),
    key: Buffer.from(keyHex, "hex"),
  };
}

async function runScrypt(
  password: string,
  salt: Buffer,
  params: ScryptParams,
): Promise<Buffer> {
  const derived = (await scryptAsync(normalizePassword(password), salt, KEY_LEN, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: maxmemFor(params),
  })) as Buffer;
  return derived;
}

let inFlight = 0;
const waiters: Array<() => void> = [];

/** Every scrypt run takes 64 MB, so new hashes wait in the same line as checks. */
async function withScryptSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_CONCURRENT_SCRYPT) {
    if (waiters.length >= SCRYPT_QUEUE_LIMIT) throw new PasswordVerifyBusyError();
    // The one that finishes hands its place over, so nobody can step in between.
    await new Promise<void>((resolve) => waiters.push(resolve));
  } else {
    inFlight += 1;
  }
  try {
    return await fn();
  } finally {
    const next = waiters.shift();
    if (next) next();
    else inFlight -= 1;
  }
}

/** Fixed hash used for unknown accounts — same queue and scrypt path as a real row. */
const DUMMY_STORED = formatStored(
  { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
  randomBytes(SALT_LEN),
  randomBytes(KEY_LEN),
);

export async function hashPassword(password: string): Promise<string> {
  const params = activeScryptParams();
  const salt = randomBytes(SALT_LEN);
  const key = await withScryptSlot(() => runScrypt(password, salt, params));
  return formatStored(params, salt, key);
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<{ ok: boolean; needsRehash: boolean }> {
  return withScryptSlot(async () => {
    const parsed = parseStored(stored);
    if (!parsed) return { ok: false, needsRehash: false };
    let derived: Buffer;
    try {
      derived = await runScrypt(password, parsed.salt, parsed.params);
    } catch {
      return { ok: false, needsRehash: false };
    }
    const ok =
      derived.length === parsed.key.length && timingSafeEqual(derived, parsed.key);
    const needsRehash =
      ok &&
      (parsed.params.N !== SCRYPT_N ||
        parsed.params.r !== SCRYPT_R ||
        parsed.params.p !== SCRYPT_P);
    return { ok, needsRehash };
  });
}

export async function verifyAgainstNothing(password: string): Promise<boolean> {
  const result = await verifyPassword(password, DUMMY_STORED);
  return result.ok;
}

export type PasswordValidationContext = {
  email: string;
};

export type PasswordRejectReason =
  | "too_short"
  | "too_long"
  | "common"
  | "matches_email"
  | "matches_email_local";

export function validateNewPassword(
  password: string,
  ctx: PasswordValidationContext,
): PasswordRejectReason[] {
  const reasons: PasswordRejectReason[] = [];
  const normalized = normalizePassword(password);
  const len = codePointCount(password);
  if (len < 12) reasons.push("too_short");
  if (len > 128) reasons.push("too_long");
  if (isCommonPassword(normalized)) reasons.push("common");
  const lower = normalized.toLowerCase();
  const email = ctx.email.trim().toLowerCase();
  if (email && lower === email) reasons.push("matches_email");
  const local = email.split("@")[0] ?? "";
  if (local.length >= 3 && lower === local) reasons.push("matches_email_local");
  return reasons;
}
