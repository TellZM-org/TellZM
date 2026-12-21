/**
 * The compliance decision. Pure on purpose: no Prisma, no Redis, no request —
 * this is the part that must never be wrong, and a pure function lets the
 * whole mode matrix be covered cheaply.
 */
import type { AuthClaims } from "../../plugins/auth.plugin.js";
import type { EffectivePolicy } from "./policy-resolve.service.js";

export type PolicyOutcome = {
  readonly action: "allow" | "warn" | "block";
  readonly control: "sso" | "mfa" | null;
  readonly reason: string | null;
};

const ALLOW: PolicyOutcome = Object.freeze({ action: "allow", control: null, reason: null });

/**
 * Clerk's `fva` is [firstFactorAge, secondFactorAge] in seconds; -1 in the
 * second position means no second factor has ever been verified. A missing or
 * malformed claim counts as "no second factor" — absence of evidence is not
 * evidence of compliance.
 */
export function hasSecondFactor(claims: AuthClaims): boolean {
  return claims.fva !== null && claims.fva[1] !== -1;
}

/**
 * `ssoSession` is "unknown" when Redis could not answer. Under `enforce` that
 * fails closed; under `warn` it fails open. The alternative — treating an
 * infrastructure outage as a policy verdict — would either lock out a whole
 * company or silently pass everyone.
 */
export function decide(
  policy: EffectivePolicy,
  claims: AuthClaims,
  ssoSession: boolean | "unknown",
): PolicyOutcome {
  const outcomes: PolicyOutcome[] = [];

  // SSO first: it gates how the user authenticates at all, so when both
  // controls fail it is the more useful thing to send them to.
  if (policy.ssoMode !== "off") {
    const compliant = ssoSession === true;
    const unknown = ssoSession === "unknown";
    const failing = policy.ssoMode === "enforce" ? !compliant : !compliant && !unknown;
    if (failing) {
      outcomes.push({
        action: policy.ssoMode === "enforce" ? "block" : "warn",
        control: "sso",
        reason: unknown ? "sso_state_unavailable" : "session_not_sso",
      });
    }
  }

  if (policy.mfaMode !== "off" && !hasSecondFactor(claims)) {
    outcomes.push({
      action: policy.mfaMode === "enforce" ? "block" : "warn",
      control: "mfa",
      reason: "no_second_factor",
    });
  }

  if (outcomes.length === 0) return ALLOW;
  return outcomes.find((o) => o.action === "block") ?? outcomes[0]!;
}
