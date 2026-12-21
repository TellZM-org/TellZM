/**
 * Records policy violations — the entire point of `warn` mode, which exists to
 * measure adoption before anyone is blocked.
 *
 * Deduped to one row per (user, control, company) per hour: a warned user
 * generates a violation on every request otherwise, and a table nobody can
 * query is the same as no telemetry at all. The company is part of the key
 * because the readout `AuthPolicyViolation` exists to serve is per-company —
 * a violation tripped in one company must not suppress the same user's
 * violation in another.
 */
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";

const DEDUPE_TTL_SECONDS = 3600;

export async function recordViolation(
  prisma: PrismaClient,
  redis: Redis,
  args: {
    companyId: string | null;
    userId: string;
    control: "sso" | "mfa";
    mode: string;
  },
): Promise<boolean> {
  // companyId is part of the key: the readout is per-company, so a violation
  // in one company must not suppress the same user's violation in another.
  // Write volume barely changes — a user belongs to one or two companies.
  const key = `policy:violation:${args.userId}:${args.control}:${args.companyId ?? ""}`;
  try {
    const fresh = await redis.set(key, "1", "EX", DEDUPE_TTL_SECONDS, "NX");
    if (fresh === null) return false;
  } catch {
    // Redis down: fall through and write. Duplicate rows are a far smaller
    // problem than losing the only signal warn mode produces.
  }

  try {
    await prisma.authPolicyViolation.create({
      data: {
        // The column is non-null; "" marks a violation with no company context.
        companyId: args.companyId ?? "",
        userId: args.userId,
        control: args.control,
        mode: args.mode,
      },
    });
    return true;
  } catch (err) {
    console.error("[policy] failed to record violation:", err instanceof Error ? err.message : err);
    return false;
  }
}
