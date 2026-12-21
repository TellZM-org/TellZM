/**
 * Helpers that derive a default Company id for a user — used by code paths
 * that create workspaces and need to thread companyId through.
 *
 * Rules:
 *   1. If the user is already an active CompanyMember of some Company,
 *      return the oldest (joinedAt ASC).
 *   2. In an installation (spec 081) everybody belongs to its company: return that one and
 *      add the person as a MEMBER. An open invitation or a membership that was switched off
 *      stays as it is. Null before the installation is set up; nothing is created.
 *   3. Otherwise auto-create a "{Name}'s Organization" Company with the user
 *      as OWNER. Slug derived from the user id (collision-safe).
 */
import type { PrismaClient } from "@prisma/client";
import { scheduleSeatSync } from "../edition/entitlements.js";
import { insertCompany } from "./company-insert.service.js";
import { isOwnInstallation } from "./installation.service.js";

export async function getOrCreatePersonalCompany(
  prisma: PrismaClient,
  userId: string,
): Promise<string | null> {
  const existing = await prisma.companyMember.findFirst({
    where: { userId, isActive: true },
    orderBy: { joinedAt: "asc" },
    select: { companyId: true },
  });
  if (existing) return existing.companyId;

  if (isOwnInstallation()) {
    const company = await prisma.company.findFirst({
      where: { deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (!company) return null;
    await prisma.companyMember.createMany({
      data: [{ companyId: company.id, userId, role: "MEMBER", isActive: true }],
      skipDuplicates: true,
    });
    return company.id;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true },
  });
  const ownerName = user?.name ?? user?.email?.split("@")[0] ?? "User";
  const slugBase = ownerName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "user";
  const slug = `${slugBase}-org-${userId.slice(-8)}`;

  const inserted = await prisma.$transaction((tx) =>
    insertCompany(tx, { name: `${ownerName}'s Organization`, slug }, userId),
  );
  if ("error" in inserted) return null;
  await scheduleSeatSync(inserted.data.id);
  return inserted.data.id;
}
