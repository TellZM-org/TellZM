import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getCompanyRole } from "../../lib/company-access.js";
import { hasFullRights } from "../administrators.js";
import { getProjectAccess } from "../project-access/index.js";
import type { DuplicateRequest } from "./types.js";

export type DuplicationAuthz = "ok" | "not_found" | "forbidden" | "projects_closed";

export const PROJECTS_CLOSED_MESSAGE =
  "You can only duplicate a workspace when you can see all its projects: the copy would open them to you";

/**
 * The queue job id for a duplication request, derived from the actor and the
 * caller-supplied Idempotency-Key. The raw key is a shared namespace (two
 * users could collide, one could probe another's job, and a ":" in it makes
 * the queue library throw) — the derivation makes it per-actor and opaque.
 */
export function duplicationJobId(actorId: string, idempotencyKey: string): string {
  return createHash("sha256").update(`${actorId}:${idempotencyKey}`).digest("hex");
}

/**
 * Authorises a workspace duplication request. An outsider (no active
 * membership of the source workspace), a non-admin of the target company and
 * a soft-deleted target company all get "not_found" so the caller cannot
 * confirm those entities exist; only a member without all rights gets the more
 * precise "forbidden". An owner or admin who does not see every project gets
 * "projects_closed": the copy holds all of them and belongs to whoever made it
 * (spec 086, R19).
 */
export async function authorizeDuplication(
  prisma: PrismaClient,
  params: { sourceWorkspaceId: string; targetCompanyId: string; actorId: string },
): Promise<DuplicationAuthz> {
  const membership = await prisma.workspaceMember.findFirst({
    where: {
      workspaceId: params.sourceWorkspaceId,
      userId: params.actorId,
      isActive: true,
      workspace: { deletedAt: null },
    },
    select: { id: true },
  });

  if (!membership) return "not_found";
  if (!(await hasFullRights(prisma, { workspaceId: params.sourceWorkspaceId, userId: params.actorId }))) return "forbidden";

  const targetCompany = await prisma.company.findUnique({
    where: { id: params.targetCompanyId },
    select: { deletedAt: true },
  });
  if (!targetCompany || targetCompany.deletedAt) return "not_found";

  const companyRole = await getCompanyRole(prisma, params.targetCompanyId, params.actorId);
  if (!companyRole || (companyRole !== "OWNER" && companyRole !== "ADMIN")) return "not_found";

  const access = await getProjectAccess(prisma, params.actorId, params.sourceWorkspaceId);
  return access.all ? "ok" : "projects_closed";
}

export function isJobActor(
  jobData: Pick<DuplicateRequest, "actorId">,
  userId: string,
): boolean {
  return jobData.actorId === userId;
}
