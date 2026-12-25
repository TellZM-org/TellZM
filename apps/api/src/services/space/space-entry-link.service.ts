import type { PrismaClient, SpaceEntryLink } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import { followsProject, namesOfOpen } from "../linked-entity.service.js";

/** A link to something the viewer cannot open: it stays in the list, without the id (spec 086). */
type ClosedEntryLink = Omit<SpaceEntryLink, "targetId"> & { targetId: null; closed: true };

export async function linkEntry(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  entryId: string,
  target: { type: string; id: string },
): Promise<ServiceResult<SpaceEntryLink>> {
  if (followsProject(target.type)) {
    const nameOf = await namesOfOpen(prisma, userId, workspaceId, [target]);
    if (nameOf(target) === null) return { error: "NOT_FOUND", message: "Not found" };
  }
  const key = { entryId, targetType: target.type, targetId: target.id };
  return { data: await prisma.spaceEntryLink.upsert({ where: { entryId_targetType_targetId: key }, create: key, update: {} }) };
}

export async function listEntryLinks(
  prisma: PrismaClient,
  viewerId: string,
  workspaceId: string,
  entryId: string,
): Promise<(SpaceEntryLink | ClosedEntryLink)[]> {
  const links = await prisma.spaceEntryLink.findMany({ where: { entryId }, orderBy: { createdAt: "desc" } });
  const nameOf = await namesOfOpen(prisma, viewerId, workspaceId, links.map((link) => ({ type: link.targetType, id: link.targetId })));
  return links.map((link) =>
    !followsProject(link.targetType) || nameOf({ type: link.targetType, id: link.targetId }) !== null
      ? link
      : { ...link, targetId: null, closed: true },
  );
}

export async function unlinkEntry(prisma: PrismaClient, entryId: string, linkId: string): Promise<ServiceResult<{ ok: true }>> {
  const { count } = await prisma.spaceEntryLink.deleteMany({ where: { id: linkId, entryId } });
  return count === 0 ? { error: "NOT_FOUND", message: "Link not found" } : { data: { ok: true } };
}
