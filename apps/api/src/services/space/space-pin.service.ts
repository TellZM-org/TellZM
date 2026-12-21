import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";

export async function pinEntry(prisma: PrismaClient, spaceId: string, entryId: string, pinnedById: string): Promise<ServiceResult<{ id: string }>> {
  // A pin ties an entry to a space, so it must be a live entry OF this space.
  // Unchecked, a caller could pin another tenant's entry into its own space —
  // and `listPins` returns pinned entries with their contents (`include: entry`),
  // turning a missing guard into a cross-tenant read.
  const [space, entry] = await Promise.all([
    prisma.space.findFirst({ where: { id: spaceId, deletedAt: null }, select: { tableId: true } }),
    prisma.baseRecord.findFirst({ where: { id: entryId, deletedAt: null }, select: { tableId: true } }),
  ]);
  if (!space || !entry || entry.tableId !== space.tableId) {
    return { error: "NOT_FOUND", message: "Entry not found in this space" };
  }
  const count = await prisma.spacePin.count({ where: { spaceId } });
  if (count >= 5) return { error: "LIMIT_REACHED", message: "Maximum 5 pinned entries" };
  const existing = await prisma.spacePin.findFirst({ where: { spaceId, entryId } });
  if (existing) return { error: "ALREADY_PINNED", message: "Entry is already pinned" };
  const pin = await prisma.spacePin.create({ data: { spaceId, entryId, pinnedById, sortOrder: count } });
  return { data: { id: pin.id } };
}

/**
 * Remove a pin. When `spaceId` is given the pin must belong to that space —
 * callers that were authorized against a space should pass it, or a pin id from
 * another space (or workspace) would be accepted.
 */
export async function unpinEntry(prisma: PrismaClient, pinId: string, spaceId?: string): Promise<ServiceResult<{ ok: boolean }>> {
  const pin = await prisma.spacePin.findUnique({ where: { id: pinId } });
  if (!pin || (spaceId !== undefined && pin.spaceId !== spaceId)) return { error: "NOT_FOUND", message: "Pin not found" };
  await prisma.spacePin.delete({ where: { id: pinId } });
  return { data: { ok: true } };
}

export async function listPins(prisma: PrismaClient, spaceId: string) {
  return prisma.spacePin.findMany({
    where: { spaceId },
    include: { entry: true },
    orderBy: { sortOrder: "asc" },
  });
}
