/**
 * Validates `assignedToCompanyId` values on top-level workspace assets
 * (Project / BaseTable / Page / ProcessTemplate / Form).
 *
 * Allowed values:
 *   - null  (unassigned; default)
 *   - the workspace's owner Company
 *   - any Company that holds an active CompanyAccessGrant for this workspace
 *     (CompanyAccessGrant lands in Phase C — the helper falls back gracefully
 *     if the model isn't generated yet)
 *
 * Note: this validator does NOT enforce the "actor must be a member of the
 * target Company" rule from spec §6.1 (clarification 2026-06-06 Q3). That
 * actor-side check happens in each entity-update service alongside this
 * helper.
 */
import type { PrismaClient } from "@prisma/client";

export class AssignmentNotAuthorizedError extends Error {
  constructor(target: string | null, reason: string) {
    super(
      target === null
        ? `Cannot unassign: ${reason}`
        : `Cannot assign to company ${target}: ${reason}`,
    );
    this.name = "AssignmentNotAuthorizedError";
  }
}

export async function assertCanAssignTo(
  prisma: PrismaClient,
  workspaceId: string,
  targetCompanyId: string | null,
): Promise<void> {
  if (targetCompanyId === null) return;
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { companyId: true },
  });
  if (!ws) {
    throw new AssignmentNotAuthorizedError(targetCompanyId, "workspace not found");
  }
  if (ws.companyId === targetCompanyId) return;

  // Phase C: CompanyAccessGrant. The wrapper try/catch lets this helper ship
  // before the grant table exists; once C1 lands, this branch becomes the
  // primary mechanism for agency Companies to receive assignments.
  try {
    const anyPrisma = prisma as unknown as {
      companyAccessGrant?: {
        findFirst: (args: unknown) => Promise<{ id: string } | null>;
      };
    };
    if (anyPrisma.companyAccessGrant?.findFirst) {
      const grant = await anyPrisma.companyAccessGrant.findFirst({
        where: { workspaceId, agencyCompanyId: targetCompanyId, revokedAt: null },
        select: { id: true },
      });
      if (grant) return;
    }
  } catch {
    // Grant table not generated yet — fall through to reject.
  }

  throw new AssignmentNotAuthorizedError(
    targetCompanyId,
    "not the workspace owner and no active grant",
  );
}
