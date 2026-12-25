import type { PrismaClient } from "@prisma/client";
import { decideScopedAccess } from "../../permission-resolver.service.js";

export type RunAsCheck = "ok" | "person_left" | "no_right";

type ReportOwner = { workspaceId: string; createdById: string };

/**
 * Whether figures may be saved with this person's access: an active member who may manage the report. Asked at each
 * run, so that no way to remove a person or a right can be forgotten (spec 084, research R9).
 */
export async function checkRunAs(db: PrismaClient, report: ReportOwner, userId: string | null): Promise<RunAsCheck> {
  if (!userId) return "person_left";
  const member = await db.workspaceMember.findFirst({
    where: { workspaceId: report.workspaceId, userId, isActive: true, user: { deletedAt: null, anonymisedAt: null } },
    select: { id: true },
  });
  if (!member) return "person_left";
  const decision = await decideScopedAccess(db, userId, report.workspaceId, "manage_reports", [report.createdById]);
  return decision === "allowed" ? "ok" : "no_right";
}
