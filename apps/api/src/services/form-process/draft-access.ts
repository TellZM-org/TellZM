import type { PrismaClient } from "@prisma/client";
import { hasCapability } from "../permission-resolver.service.js";

/**
 * Whether somebody works on the drafts of processes: they belong to everybody who may start processes. Asked by the
 * routes and by the live room of a draft. A draft that is closed answers like one that does not exist.
 */
export async function openDraft(
  prisma: PrismaClient,
  draftId: string,
  userId: string,
): Promise<{ ok: true; workspaceId: string } | { ok: false }> {
  const draft = await prisma.processInstanceDraft.findUnique({ where: { id: draftId }, select: { workspaceId: true } });
  // Without an active membership a person has no right in the workspace.
  if (!draft || !(await hasCapability(prisma, userId, draft.workspaceId, "trigger_processes"))) return { ok: false };
  return { ok: true, workspaceId: draft.workspaceId };
}
