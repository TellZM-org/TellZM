/**
 * Read/write access to a company's own auth policy row, plus the compliance
 * counts that make `warn` mode worth having.
 *
 * Authorisation here is deliberately stricter than the generic
 * company-member.service.ts pattern (which lets any active member *read*
 * company data and reserves ADMIN/OWNER for writes): this surface controls
 * whether SSO/2FA is enforced for the whole company, so a plain MEMBER may
 * not even read it. `requireCompanyAdmin` gates both directions.
 */
import type { PrismaClient } from "@prisma/client";
import type { PolicyMode } from "./policy-resolve.service.js";
import { assertCapability } from "../../edition/entitlements.js";
import { ssoPolicyWritable } from "../../edition/policy.js";
import type { DetailedError } from "../../lib/service-result.js";
import { clearPolicyExistsNegativeCache } from "./policy-gate.service.js";
import { disconnectSessionsWithoutSecondFactor } from "../auth/session-cutoff.service.js";

export type PolicyReadout = {
  ssoMode: PolicyMode;
  mfaMode: PolicyMode;
  compliance: {
    members: number;
    withoutSecondFactor: number;
    recentViolations: number;
  };
};

export type PolicyWriteInput = {
  ssoMode?: PolicyMode;
  mfaMode?: PolicyMode;
};

// Widened from { error: "FORBIDDEN" } only: the sso plan-capability refusal
// (PLAN_CAPABILITY_REQUIRED + details) must reach the route so it can answer
// through sendPlanError (spec 078 review — single sign-on policy bypass).
type ServiceError = DetailedError;
type ServiceOk<T> = { data: T };

/** Violations counted for the readout window. */
const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A stored mode string that isn't one of the three valid values normalises
 * to "off", matching policy-resolve.service.ts's asMode(). PUT is the only
 * validating writer today, but a seeded or hand-edited row could still hold
 * a typo — echoing it back verbatim would tell an admin a policy is
 * enforcing when policy-resolve.service.ts is actually treating it as off.
 * The API must report the mode that is actually in force, not the raw
 * column value.
 */
function normalizeMode(value: string | undefined): PolicyMode {
  if (value === "off" || value === "warn" || value === "enforce") return value;
  return "off";
}

async function requireCompanyAdmin(
  prisma: PrismaClient,
  companyId: string,
  userId: string,
): Promise<boolean> {
  const m = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId } },
    select: { role: true, isActive: true },
  });
  if (!m || !m.isActive) return false;
  return m.role === "OWNER" || m.role === "ADMIN";
}

export async function getPolicyReadout(
  prisma: PrismaClient,
  companyId: string,
  actorId: string,
): Promise<ServiceOk<PolicyReadout> | ServiceError> {
  if (!(await requireCompanyAdmin(prisma, companyId, actorId))) {
    return { error: "FORBIDDEN", message: "Requires Company ADMIN or OWNER" };
  }

  const [policy, members, recentViolations, mfaViolators] = await Promise.all([
    prisma.companyAuthPolicy.findUnique({ where: { companyId } }),
    prisma.companyMember.count({ where: { companyId, isActive: true } }),
    prisma.authPolicyViolation.count({
      where: { companyId, occurredAt: { gte: new Date(Date.now() - RECENT_WINDOW_MS) } },
    }),
    // Second-factor state lives in Clerk, not our database, so the honest
    // number here is how many distinct members have tripped the mfa control
    // recently rather than a live enrolment count.
    prisma.authPolicyViolation.findMany({
      where: {
        companyId,
        control: "mfa",
        occurredAt: { gte: new Date(Date.now() - RECENT_WINDOW_MS) },
      },
      select: { userId: true },
      distinct: ["userId"],
    }),
  ]);

  return {
    data: {
      ssoMode: normalizeMode(policy?.ssoMode),
      mfaMode: normalizeMode(policy?.mfaMode),
      compliance: {
        members,
        withoutSecondFactor: mfaViolators.length,
        recentViolations,
      },
    },
  };
}

export async function upsertPolicy(
  prisma: PrismaClient,
  companyId: string,
  actorId: string,
  input: PolicyWriteInput,
): Promise<ServiceOk<{ ssoMode: PolicyMode; mfaMode: PolicyMode }> | ServiceError> {
  if (!(await requireCompanyAdmin(prisma, companyId, actorId))) {
    return { error: "FORBIDDEN", message: "Requires Company ADMIN or OWNER" };
  }

  // Spec 078 R25/T165 — turning the sign-in policy ON (warn or enforce) is
  // gated on the sso plan capability. Turning it OFF (or leaving it alone
  // while touching mfa) is never gated: the "off" switch is the stated
  // rollback path for a bad enforce policy and must always work. Reading is
  // never gated either.
  if (input.ssoMode === "warn" || input.ssoMode === "enforce") {
    if (!ssoPolicyWritable()) {
      return { error: "NOT_AVAILABLE", message: "Single sign-on is not part of this edition" };
    }
    const capGate = await assertCapability(prisma, { companyId }, "sso", {
      actorUserId: actorId,
    });
    if (!capGate.ok) return capGate.error;
  }

  const row = await prisma.companyAuthPolicy.upsert({
    where: { companyId },
    create: {
      companyId,
      ssoMode: input.ssoMode ?? "off",
      mfaMode: input.mfaMode ?? "off",
    },
    update: {
      ...(input.ssoMode !== undefined ? { ssoMode: input.ssoMode } : {}),
      ...(input.mfaMode !== undefined ? { mfaMode: input.mfaMode } : {}),
    },
  });

  clearPolicyExistsNegativeCache();
  if (input.mfaMode === "enforce") await disconnectSessionsWithoutSecondFactor(prisma, companyId);

  return {
    data: {
      ssoMode: normalizeMode(row.ssoMode),
      mfaMode: normalizeMode(row.mfaMode),
    },
  };
}
