import type { PrismaClient } from "@prisma/client";

/**
 * The notice recipients for a numeric-limit refusal (FR-037): the automation's
 * creator while they are still an ACTIVE, non-deleted member of the
 * workspace's company; otherwise the company's active owners.
 */
export async function resolveRefusalRecipients(
  prisma: PrismaClient,
  workspaceId: string,
  creatorUserId: string,
): Promise<string[]> {
  const company = await prisma.company.findFirst({
    where: { deletedAt: null, workspaces: { some: { id: workspaceId } } },
    select: { id: true },
  });
  if (!company) return [];

  const creator = await prisma.companyMember.findFirst({
    where: {
      companyId: company.id,
      userId: creatorUserId,
      isActive: true,
      archivedAt: null,
      user: { deletedAt: null },
    },
    select: { userId: true },
  });
  if (creator) return [creatorUserId];

  const owners = await prisma.companyMember.findMany({
    where: {
      companyId: company.id,
      role: "OWNER",
      isActive: true,
      archivedAt: null,
      user: { deletedAt: null, isDemoUser: false },
    },
    select: { userId: true },
  });
  return [...new Set(owners.map((o) => o.userId))];
}
