/**
 * Tests for company.service — list/read/update (create lives in ee/companies).
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import * as svc from "../company.service.js";

async function seedCompany(
  db: PrismaClient,
  userId: string,
  name: string,
  slug: string,
): Promise<{ id: string }> {
  const company = await db.company.create({ data: { name, slug } });
  await db.companyMember.create({
    data: { companyId: company.id, userId, role: "OWNER", isActive: true },
  });
  return { id: company.id };
}

describe("company.service", () => {
  let userId: string;

  beforeEach(async () => {
    await prisma.company.deleteMany({});
    const u = await prisma.user.create({
      data: {
        clerkId: `c_${Math.random().toString(36).slice(2, 9)}`,
        email: `t-${Math.random().toString(36).slice(2, 7)}@local`,
        name: "Tester",
        updatedAt: new Date(),
      },
    });
    userId = u.id;
  });

  describe("listMyCompanies", () => {
    it("returns Companies the caller is an active member of, oldest first", async () => {
      const a = await seedCompany(prisma, userId, "A", "co-list-a");
      const b = await seedCompany(prisma, userId, "B", "co-list-b");
      const list = await svc.listMyCompanies(prisma, userId);
      const ids = list.data.map((c) => c.id).sort();
      expect(ids).toEqual([a.id, b.id].sort());
    });

    it("skips Companies where the caller is deactivated", async () => {
      const c = await seedCompany(prisma, userId, "X", "co-list-x");
      await prisma.companyMember.updateMany({
        where: { companyId: c.id, userId },
        data: { isActive: false },
      });
      const list = await svc.listMyCompanies(prisma, userId);
      expect(list.data.find((co) => co.id === c.id)).toBeUndefined();
    });
  });

  describe("updateCompany", () => {
    it("renames a Company when caller is OWNER", async () => {
      const created = await seedCompany(prisma, userId, "Old", "old-name");
      const r = await svc.updateCompany(prisma, created.id, { name: "New" }, userId);
      expect("data" in r).toBe(true);
      if (!("data" in r)) return;
      expect(r.data.name).toBe("New");
    });

    it("returns FORBIDDEN when caller is plain MEMBER", async () => {
      const otherUser = await prisma.user.create({
        data: {
          clerkId: `c_${Math.random().toString(36).slice(2, 9)}`,
          email: `o-${Math.random().toString(36).slice(2, 7)}@local`,
          updatedAt: new Date(),
        },
      });
      const created = await seedCompany(prisma, userId, "X", "x-co-upd");
      await prisma.companyMember.create({
        data: { companyId: created.id, userId: otherUser.id, role: "MEMBER" },
      });
      const r = await svc.updateCompany(prisma, created.id, { name: "Y" }, otherUser.id);
      expect("error" in r && r.error).toBe("FORBIDDEN");
    });

    it("rejects a slug that collides with another Company", async () => {
      await seedCompany(prisma, userId, "A", "upd-collision-a");
      const b = await seedCompany(prisma, userId, "B", "upd-collision-b");
      const r = await svc.updateCompany(prisma, b.id, { slug: "upd-collision-a" }, userId);
      expect("error" in r && r.error).toBe("SLUG_CONFLICT");
    });
  });

  it("returns plan from company effectivePlanKey, not legacy company.plan", async () => {
    const created = await seedCompany(prisma, userId, "Acme", "eff-plan-co");
    await prisma.company.update({
      where: { id: created.id },
      data: { effectivePlanKey: "PRO", plan: "FREE" },
    });
    const got = await svc.getCompany(prisma, created.id, userId);
    expect("data" in got).toBe(true);
    if (!("data" in got)) return;
    expect(got.data.plan).toBe("PRO");
  });
});
