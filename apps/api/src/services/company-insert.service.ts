/**
 * The one place that creates a company for people (spec 081 T061, FR-030). How many an
 * installation may have is the edition's answer (edition/ports.ts, companies.companyLimit).
 */
import type { Company, Prisma } from "@prisma/client";
import { getPort } from "../edition/registry.js";
import { makeOwnerAdministrator } from "./installation.service.js";

export type CompanyLimitReached = { error: "COMPANY_LIMIT_REACHED"; message: string };

export async function insertCompany(
  tx: Prisma.TransactionClient,
  data: { name: string; slug: string; pendingCheckoutUntil?: Date },
  ownerId: string,
): Promise<{ data: Company } | CompanyLimitReached> {
  const limit = getPort("companies").companyLimit();
  if (limit !== null) {
    // Held until the transaction ends: of two people at the same moment, the second counts the first one's company.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('tellzm:company-limit'))`;
    if ((await tx.company.count({ where: { deletedAt: null } })) >= limit) {
      return {
        error: "COMPANY_LIMIT_REACHED",
        message:
          limit === 1
            ? "This installation has one company. Several companies are available on TellZM cloud."
            : `This installation may have ${limit} companies.`,
      };
    }
  }
  const company = await tx.company.create({ data });
  await tx.companyMember.create({ data: { companyId: company.id, userId: ownerId, role: "OWNER", isActive: true } });
  await makeOwnerAdministrator(tx, ownerId);
  return { data: company };
}
