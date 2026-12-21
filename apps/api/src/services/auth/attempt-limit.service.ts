import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { Redis } from "ioredis";
import { normalizeEmail } from "../../lib/normalize-email.js";

export const REDIS_COMMAND_TIMEOUT_MS = 500;

/** Account + address: 5 per 15 minutes (research R3). */
const PAIR_LIMIT = 5;
const PAIR_WINDOW_SEC = 15 * 60;

/** Account alone: 50 per hour. */
const ACCOUNT_LIMIT = 50;
const ACCOUNT_WINDOW_SEC = 60 * 60;

/** Address alone: 30 per 15 minutes. */
const IP_LIMIT = 30;
const IP_WINDOW_SEC = 15 * 60;

const KEY_PREFIX = "auth:attempt:";

/** A successful sign-in from this address waives the per-account limit (spec 081 T114). */
const TRUST_WINDOW_SEC = 30 * 24 * 60 * 60;

/** Count attempts per /64 for IPv6 (and IPv4-mapped addresses as IPv4). */
export function normalizeAttemptLimitAddress(ipAddress: string): string {
  const trimmed = ipAddress.trim();
  if (isIP(trimmed) === 4) return trimmed;
  const mapped = trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
  if (isIP(mapped) === 4) return mapped;
  if (isIP(trimmed) === 6) return ipv6NetworkPrefix64(trimmed);
  return trimmed;
}

function ipv6NetworkPrefix64(ip: string): string {
  const lower = ip.toLowerCase();
  const halves = lower.split("::");
  let groups: string[];
  if (halves.length === 2) {
    const head = halves[0] === "" ? [] : halves[0]!.split(":");
    const tail = halves[1] === "" ? [] : halves[1]!.split(":");
    const missing = 8 - head.length - tail.length;
    groups = [...head, ...Array<string>(Math.max(0, missing)).fill("0"), ...tail];
  } else {
    groups = lower.split(":");
  }
  while (groups.length < 8) groups.push("0");
  return groups.slice(0, 4).join(":");
}

export type AttemptLimitResult =
  | { allowed: true }
  /** `firstBlock` is true once per window, so that a flood leaves one line in the security log. */
  | { allowed: false; retryAfterSeconds: number; firstBlock: boolean };

type MemoryBucket = {
  count: number;
  windowStartMs: number;
  windowSec: number;
};

const MEMORY_KEY_LIMIT = 10_000;
const memoryBuckets = new Map<string, MemoryBucket>();

function accountKey(email: string): string {
  const norm = normalizeEmail(email);
  const hash = createHash("sha256").update(norm, "utf8").digest("hex");
  return `${KEY_PREFIX}acct:${hash}`;
}

function pairKey(email: string, ipAddress: string): string {
  const norm = normalizeEmail(email);
  const hash = createHash("sha256")
    .update(`${norm}\0${normalizeAttemptLimitAddress(ipAddress)}`, "utf8")
    .digest("hex");
  return `${KEY_PREFIX}pair:${hash}`;
}

function ipKey(ipAddress: string): string {
  const hash = createHash("sha256").update(normalizeAttemptLimitAddress(ipAddress), "utf8").digest("hex");
  return `${KEY_PREFIX}ip:${hash}`;
}

function trustedAddressKey(email: string, ipAddress: string): string {
  const norm = normalizeEmail(email);
  const hash = createHash("sha256")
    .update(`${norm}\0${normalizeAttemptLimitAddress(ipAddress)}`, "utf8")
    .digest("hex");
  return `${KEY_PREFIX}trust:${hash}`;
}

function pruneMemoryIfNeeded(): void {
  if (memoryBuckets.size <= MEMORY_KEY_LIMIT) return;
  const first = memoryBuckets.keys().next().value as string | undefined;
  if (first) memoryBuckets.delete(first);
}

function memoryIncrement(key: string, windowSec: number, nowMs: number): { count: number; ttlSec: number } {
  pruneMemoryIfNeeded();
  let bucket = memoryBuckets.get(key);
  if (!bucket || nowMs - bucket.windowStartMs >= windowSec * 1000) {
    bucket = { count: 0, windowStartMs: nowMs, windowSec };
    memoryBuckets.set(key, bucket);
  }
  bucket.count += 1;
  const elapsedSec = Math.floor((nowMs - bucket.windowStartMs) / 1000);
  const ttlSec = Math.max(1, windowSec - elapsedSec);
  return { count: bucket.count, ttlSec };
}

const LUA_INCREMENT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
return {n, ttl}
`;

/** Null when Redis fails or takes too long: a command to a lost Redis can wait for ever. */
async function withTimeout<T>(command: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), REDIS_COMMAND_TIMEOUT_MS);
  });
  try {
    return await Promise.race([command, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function redisIncrement(
  redis: Redis,
  key: string,
  windowSec: number,
): Promise<{ count: number; ttlSec: number } | null> {
  const result = await withTimeout(
    redis.eval(LUA_INCREMENT, 1, key, String(windowSec)) as Promise<[number, number]>,
  );
  if (!result) return null;
  const [count, ttl] = result;
  return { count, ttlSec: ttl > 0 ? ttl : windowSec };
}

async function increment(
  redis: Redis | null,
  key: string,
  windowSec: number,
  nowMs: number,
): Promise<{ count: number; ttlSec: number }> {
  const shared = redis && (await redisIncrement(redis, key, windowSec));
  return shared || memoryIncrement(key, windowSec, nowMs);
}

async function accountLimitTrusted(redis: Redis | null, email: string, ipAddress: string): Promise<boolean> {
  if (!redis) return false;
  const n = await withTimeout(redis.exists(trustedAddressKey(email, ipAddress)));
  return n === 1;
}

/**
 * Counts one try and says whether it may go on. The order matters: a try that the address or the
 * pair limit already stops is not counted against the account, so one address cannot use up the
 * member's 50 tries and lock them out everywhere (spec 081 T037).
 */
export async function registerAttempt(
  redis: Redis | null,
  email: string,
  ipAddress: string,
  now: Date = new Date(),
): Promise<AttemptLimitResult> {
  const limits: Array<{ key: string; limit: number; windowSec: number }> = [
    { key: ipKey(ipAddress), limit: IP_LIMIT, windowSec: IP_WINDOW_SEC },
    { key: pairKey(email, ipAddress), limit: PAIR_LIMIT, windowSec: PAIR_WINDOW_SEC },
  ];
  if (!(await accountLimitTrusted(redis, email, ipAddress))) {
    limits.push({ key: accountKey(email), limit: ACCOUNT_LIMIT, windowSec: ACCOUNT_WINDOW_SEC });
  }
  return countAll(redis, now, limits);
}

/** First-time setup code tries: 10 per 15 minutes from one address only. */
export async function registerSetupAttempt(
  redis: Redis | null,
  ipAddress: string,
  now: Date = new Date(),
): Promise<AttemptLimitResult> {
  return countAll(redis, now, [
    { key: `${ipKey(ipAddress)}:setup`, limit: 10, windowSec: 15 * 60 },
  ]);
}

/** Requests for a reset mail: 5 an hour for one person, 30 an hour from one address. */
export async function registerForgotAttempt(
  redis: Redis | null,
  email: string,
  ipAddress: string,
  now: Date = new Date(),
): Promise<AttemptLimitResult> {
  return countAll(redis, now, [
    { key: `${ipKey(ipAddress)}:forgot`, limit: 30, windowSec: 60 * 60 },
    { key: `${accountKey(email)}:forgot`, limit: 5, windowSec: 60 * 60 },
  ]);
}

/** Stops at the first limit that is reached; the later ones are then not counted. */
async function countAll(
  redis: Redis | null,
  now: Date,
  limits: ReadonlyArray<{ key: string; limit: number; windowSec: number }>,
): Promise<AttemptLimitResult> {
  for (const { key, limit, windowSec } of limits) {
    const { count, ttlSec } = await increment(redis, key, windowSec, now.getTime());
    if (count > limit) {
      return { allowed: false, retryAfterSeconds: ttlSec, firstBlock: count === limit + 1 };
    }
  }
  return { allowed: true };
}

/** After a correct sign-in. The address count stays, or one known account would reset it. */
export async function clearAttempts(
  redis: Redis | null,
  email: string,
  ipAddress: string,
): Promise<void> {
  const keys = [pairKey(email, ipAddress), accountKey(email)];
  for (const key of keys) memoryBuckets.delete(key);
  if (redis) {
    await withTimeout(redis.del(...keys));
    await withTimeout(redis.set(trustedAddressKey(email, ipAddress), "1", "EX", TRUST_WINDOW_SEC));
  }
}

/** An owner who was let in again from the server must not be stopped by the attempts of others. */
export async function clearAccountAttempts(redis: Redis | null, email: string): Promise<void> {
  const key = accountKey(email);
  memoryBuckets.delete(key);
  if (redis) await withTimeout(redis.del(key));
}

/** Test-only: reset in-process buckets. */
export function __resetAttemptLimitMemoryForTests(): void {
  memoryBuckets.clear();
}
