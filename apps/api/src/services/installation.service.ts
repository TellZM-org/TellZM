/**
 * Rules of an installation that somebody runs for their own company (spec 081, research R5).
 * On the cloud, where people bring their own companies, none of them applies.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { getPort } from "../edition/registry.js";

type Db = Prisma.TransactionClient | PrismaClient;

/** True when the people of this server belong to its company, instead of each bringing their own. */
export function isOwnInstallation(): boolean {
  return !getPort("companies").createsCompanyForNewUser();
}

/** Who owns the company of an installation also administers the installation (FR-034). Never on the cloud. */
export async function makeOwnerAdministrator(db: Db, userId: string): Promise<void> {
  if (!isOwnInstallation()) return;
  await db.user.update({ where: { id: userId }, data: { isSystemAdmin: true } });
}

/** True when nobody else who can still sign in is an administrator. */
export async function isLastAdministrator(db: Db, userId: string): Promise<boolean> {
  const others = await db.user.count({ where: { isSystemAdmin: true, deletedAt: null, id: { not: userId } } });
  return others === 0;
}

/** An installation owner who is demoted or removed should not keep server-wide administration. */
export async function revokeOwnerAdministratorIfNoLongerOwner(db: Db, userId: string): Promise<void> {
  if (!isOwnInstallation()) return;
  const user = await db.user.findUnique({ where: { id: userId }, select: { isSystemAdmin: true } });
  if (!user?.isSystemAdmin) return;
  // LAST_OWNER on company role demotion should make the last-owner case impossible here.
  if (await isLastAdministrator(db, userId)) return;
  await db.user.update({ where: { id: userId }, data: { isSystemAdmin: false } });
}
