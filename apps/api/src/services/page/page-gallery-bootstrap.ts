import type { PrismaClient } from "@prisma/client";
import { isOwnInstallation } from "../installation.service.js";
import { seedGallery } from "./page-gallery-seed.js";

const LOCK_KEY = "tellzm:page-gallery-seed";

/**
 * Fills the page gallery of a self-hosted installation once, after its owner exists. On the cloud the
 * gallery is filled by hand. The lock keeps two API processes that start together from doing it twice.
 */
export async function ensurePageGallerySeeded(prisma: PrismaClient): Promise<void> {
  if (!isOwnInstallation()) return;

  const existing = await prisma.pageTemplateCategory.count();
  if (existing > 0) return;

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK_KEY}))`;
    const again = await tx.pageTemplateCategory.count();
    if (again > 0) return;

    const author =
      (await tx.user.findFirst({
        where: { isSystemAdmin: true, deletedAt: null },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      })) ??
      (await tx.user.findFirst({
        where: { deletedAt: null },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      }));
    if (!author) return;

    await seedGallery(tx, author.id);
  });
}
