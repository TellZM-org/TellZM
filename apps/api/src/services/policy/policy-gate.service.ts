/**
 * The company SSO / two-factor decision for one request, in one place.
 *
 * The REST policy plugin (plugins/policy-enforcement.plugin.ts) and the page
 * room (plugins/socket-page-room.ts) both call `evaluateRequestPolicy`, so the
 * room reaches the decision the REST page routes reach, from the same functions
 * (`resolveCompanyId` + `resolveEffectivePolicy`, `isSsoSession`, `decide`) and with the
 * same mode handling and the same fail-open behaviour when the policy cannot be read.
 *
 * What a caller supplies is only what a socket has too: the user, the claims of
 * the token (`fva`, `sid`), and the route params that name a company (none for
 * a page route). Exemptions by path and by machine identity stay with the REST plugin.
 */
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import type { AuthClaims } from "../../plugins/auth.plugin.js";
import { resolveCompanyId, resolveEffectivePolicy, type EffectivePolicy } from "./policy-resolve.service.js";
import { decide, type PolicyOutcome } from "./policy-check.service.js";
import { effectiveSsoMode, checkSso } from "../../edition/policy.js";
import { recordViolation } from "./violation.service.js";

type PolicyExistsCache = { readonly expiresAt: number } | null;

/** Negative-result cache for "does any CompanyAuthPolicy row exist at all?".
 *  Deliberately asymmetric: only ever holds a cached *negative*, never a
 *  positive. See anyPolicyRowsExist for why. */
let policyExistsCache: PolicyExistsCache = null;

/** How long a confirmed "no policy rows anywhere" result may be trusted
 *  before the next request re-checks. A newly-enabled policy therefore takes
 *  effect up to this long after being saved — a harmless delay, and far
 *  cheaper than a DB round trip on every authenticated request for a feature
 *  zero companies use today. */
const POLICY_EXISTS_NEGATIVE_TTL_MS = 60_000;

/** Drop the short "no policy anywhere" shortcut so the next request re-reads the database. */
export function clearPolicyExistsNegativeCache(): void {
  policyExistsCache = null;
}

/** Test-only: clear cached state between test cases. */
export function __resetPolicyExistsCacheForTests(): void {
  clearPolicyExistsNegativeCache();
}

/**
 * Whether any company anywhere has ever saved a CompanyAuthPolicy row.
 *
 * The cache is asymmetric on purpose:
 *  - A negative result ("no rows exist") is cached for POLICY_EXISTS_NEGATIVE_TTL_MS,
 *    so the common case (no company uses this feature) costs one query per
 *    minute across the whole process instead of one per request.
 *  - A positive result is never cached. The spec's rollback story is "set
 *    mode to off for instant effect with no deploy" — caching a positive
 *    here would mean a company that flips back to `off` keeps being treated
 *    as policy-active for up to a minute, silently breaking that guarantee.
 *  - A DB error is treated the same as "no policy" (fail open, per the
 *    unguarded-DB-call fix below) but is never cached: a transient outage
 *    must not be remembered as a confirmed negative, or a real policy could
 *    go unenforced for the rest of the TTL after the DB recovers.
 *
 * `now` is a parameter (defaulting to Date.now()) so tests can move the
 * clock without sleeping 60s.
 */
export async function anyPolicyRowsExist(prisma: PrismaClient, now: number = Date.now()): Promise<boolean> {
  if (policyExistsCache && policyExistsCache.expiresAt > now) return false;

  let row: { companyId: string } | null;
  try {
    row = await prisma.companyAuthPolicy.findFirst({ select: { companyId: true } });
  } catch {
    // Fail open, do not cache: the next request retries against the DB
    // rather than trusting a transient failure for a minute.
    return false;
  }

  if (row === null) {
    policyExistsCache = { expiresAt: now + POLICY_EXISTS_NEGATIVE_TTL_MS };
    return false;
  }
  return true;
}

export type PolicyDecision = { policy: EffectivePolicy; outcome: PolicyOutcome };

/**
 * The policy decision for this user with these claims, or null when nothing is
 * enforced (no policy anywhere, both controls off, or the policy cannot be read:
 * a transient database error must never take the product down for everybody, so
 * it fails open and is logged).
 */
export async function evaluateRequestPolicy(
  deps: { prisma: PrismaClient; redis: Redis; log: { error: (obj: unknown, msg?: string) => void } },
  userId: string,
  claims: AuthClaims,
  params: Record<string, string>,
): Promise<PolicyDecision | null> {
  // Cheap, cached short-circuit: skip the per-request resolution work
  // entirely while no company anywhere has a policy row.
  if (!(await anyPolicyRowsExist(deps.prisma))) return null;

  let policy: EffectivePolicy;
  try {
    const companyId = await resolveCompanyId(deps.prisma, params);
    policy = await resolveEffectivePolicy(deps.prisma, userId, companyId);
  } catch (err) {
    deps.log.error({ err }, "[policy] failed to resolve company/policy — failing open");
    return null;
  }
  const enforcedPolicy = {
    ...policy,
    ssoMode: effectiveSsoMode(policy.ssoMode),
  };
  if (enforcedPolicy.ssoMode === "off" && enforcedPolicy.mfaMode === "off") return null;

  let ssoSession: boolean | "unknown" = false;
  if (enforcedPolicy.ssoMode !== "off") {
    ssoSession = await checkSso({
      redis: deps.redis,
      claims,
      policy: enforcedPolicy,
    });
  }

  return { policy: enforcedPolicy, outcome: decide(enforcedPolicy, claims, ssoSession) };
}

/**
 * Records the audit row for a decision that blocks (mode `enforce`) or would
 * block (mode `warn`), through `recordViolation` (which de-duplicates to one
 * row per user, control and company per hour). Not awaited; a failure is
 * logged and swallowed. The REST plugin and the page room both call this, so
 * there is one writer.
 */
export function recordPolicyDecision(
  deps: { prisma: PrismaClient; redis: Redis; log: { error: (obj: unknown, msg?: string) => void } },
  userId: string,
  decision: PolicyDecision,
): void {
  const { policy, outcome } = decision;
  if (outcome.action === "allow" || !outcome.control) return;
  void recordViolation(deps.prisma, deps.redis, {
    companyId: policy.companyId,
    userId,
    control: outcome.control,
    mode: outcome.action === "block" ? "enforce" : "warn",
  }).catch((err: unknown) => {
    // recordViolation guards its own awaits today and cannot currently
    // reject, but that guarantee lives in the callee, not here. An
    // unguarded await added there later would otherwise become an
    // unhandled rejection, which terminates the process under Node 20's
    // default — catch defensively at the call site too.
    deps.log.error({ err }, "[policy] recordViolation rejected unexpectedly");
  });
}
