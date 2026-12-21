import type { PrismaClient } from "@prisma/client";
import type { AuthTwoStepStatusResponse } from "@axon/shared-types";
import { resolveEffectivePolicy } from "../policy/policy-resolve.service.js";

export async function getTwoStepStatus(
  db: PrismaClient,
  userId: string,
): Promise<AuthTwoStepStatusResponse> {
  const [credential, recoveryCodesLeft, policy] = await Promise.all([
    db.localCredential.findUnique({
      where: { userId },
      select: { totpEnabledAt: true },
    }),
    db.recoveryCode.count({ where: { userId, usedAt: null } }),
    resolveEffectivePolicy(db, userId, null),
  ]);
  const enabled = credential?.totpEnabledAt !== null && credential?.totpEnabledAt !== undefined;
  return {
    enabled,
    required: policy.mfaMode === "enforce",
    recoveryCodesLeft: enabled ? recoveryCodesLeft : 0,
  };
}