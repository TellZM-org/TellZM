/**
 * Works out which company governs a request, and what its policy says.
 *
 * Policy attaches to the company whose data is being touched, so a member of
 * one strict company and one lax company is held to the strict rule only on
 * the strict company's data. Requests that name no company at all
 * (/users/me, /workspaces, /companies) would otherwise be an enforcement
 * hole, so those fall back to the strictest policy the user is subject to
 * anywhere.
 */
import type { PrismaClient } from "@prisma/client";

export type PolicyMode = "off" | "warn" | "enforce";

export type EffectivePolicy = {
  companyId: string | null;
  ssoMode: PolicyMode;
  mfaMode: PolicyMode;
};

const RANK: Record<PolicyMode, number> = { off: 0, warn: 1, enforce: 2 };

function asMode(value: string, companyId: string): PolicyMode {
  if (value === "warn" || value === "enforce" || value === "off") return value;
  // Unknown values mean "off", not "enforce": a typo must never lock a company
  // out of its own account, which is the failure the warn-first design exists
  // to prevent. But it must not be silent either — a corrupt row would
  // otherwise disable a security control with nothing to show for it.
  console.error(
    `[policy] company ${companyId} has an unrecognised policy mode ${JSON.stringify(value)} — treating as "off"`,
  );
  return "off";
}

function strictest(a: PolicyMode, b: PolicyMode): PolicyMode {
  return RANK[a] >= RANK[b] ? a : b;
}

/** Company context for this request, or null when it names none. */
export async function resolveCompanyId(
  prisma: PrismaClient,
  params: Record<string, string>,
): Promise<string | null> {
  const direct = params["companyId"];
  if (direct) return direct;

  const workspaceId = params["workspaceId"];
  if (workspaceId) {
    const ws = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { companyId: true },
    });
    return ws?.companyId ?? null;
  }
  return null;
}

export async function resolveEffectivePolicy(
  prisma: PrismaClient,
  userId: string,
  companyId: string | null,
): Promise<EffectivePolicy> {
  if (companyId) {
    const row = await prisma.companyAuthPolicy.findUnique({ where: { companyId } });
    return {
      companyId,
      ssoMode: row ? asMode(row.ssoMode, companyId) : "off",
      mfaMode: row ? asMode(row.mfaMode, companyId) : "off",
    };
  }

  // No context: the user must satisfy the strictest rule they are subject to.
  const memberships = await prisma.companyMember.findMany({
    where: { userId, isActive: true },
    select: { companyId: true },
  });
  if (memberships.length === 0) return { companyId: null, ssoMode: "off", mfaMode: "off" };

  const policies = await prisma.companyAuthPolicy.findMany({
    where: { companyId: { in: memberships.map((m) => m.companyId) } },
  });

  let ssoMode: PolicyMode = "off";
  let mfaMode: PolicyMode = "off";
  for (const p of policies) {
    ssoMode = strictest(ssoMode, asMode(p.ssoMode, p.companyId));
    mfaMode = strictest(mfaMode, asMode(p.mfaMode, p.companyId));
  }
  return { companyId: null, ssoMode, mfaMode };
}
