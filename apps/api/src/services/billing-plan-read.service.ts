import type { BillingPlan, PrismaClient } from "@prisma/client";
import type { BillingDb } from "../edition/ports.js";

/** Read a catalog plan row by key (billing tables exist in every edition). */
export async function getBillingPlanByKey(
  prisma: BillingDb | PrismaClient,
  key: string,
): Promise<BillingPlan | null> {
  return prisma.billingPlan.findUnique({
    where: { key },
  });
}
