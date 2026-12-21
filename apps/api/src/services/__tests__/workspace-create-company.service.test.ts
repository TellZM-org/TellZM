/**
 * createWorkspace — the new workspace must be filed under the company the caller
 * selected (the switcher's active company), not their oldest company membership.
 * Uses the real Prisma testcontainer; setup truncates User (cascades to
 * CompanyMember). Companies persist, so each test uses unique slugs.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { createWorkspace } from "../workspace.service.js";

let seq = 0;
async function seedUser(): Promise<string> {
  seq += 1;
  const id = `wsco-user-${seq}-${Math.random().toString(36).slice(2, 8)}`;
  await prisma.user.create({ data: { id, clerkId: `clerk-${id}`, email: `${id}@test.co`, name: `User ${id}` } });
  return id;
}
async function seedCompany(userId: string, joinedAt: Date, tag: string): Promise<string> {
  const c = await prisma.company.create({
    data: { name: tag, slug: `${tag}-${Math.random().toString(36).slice(2, 8)}` },
  });
  await prisma.companyMember.create({
    data: { companyId: c.id, userId, role: "OWNER", isActive: true, joinedAt },
  });
  return c.id;
}
const wsInput = (extra: Record<string, unknown>) => ({
  name: "Survey WS",
  slug: `ws-${Math.random().toString(36).slice(2, 8)}`,
  ...extra,
});
function companyIdOf(r: unknown): string | undefined {
  return (r as { data?: { companyId?: string } }).data?.companyId;
}

describe("createWorkspace — company assignment", () => {
  it("files under the supplied active company, not the oldest membership", async () => {
    const userId = await seedUser();
    const oldest = await seedCompany(userId, new Date("2020-01-01"), "oldco");
    const selected = await seedCompany(userId, new Date("2024-01-01"), "selco");

    const r = await createWorkspace(prisma, userId, wsInput({ companyId: selected }));

    expect(companyIdOf(r)).toBe(selected);
    expect(companyIdOf(r)).not.toBe(oldest);
  });

  it("falls back to the oldest membership when no company is supplied", async () => {
    const userId = await seedUser();
    const oldest = await seedCompany(userId, new Date("2020-01-01"), "oldco");
    await seedCompany(userId, new Date("2024-01-01"), "selco");

    const r = await createWorkspace(prisma, userId, wsInput({}));

    expect(companyIdOf(r)).toBe(oldest);
  });

  it("rejects (FORBIDDEN) a company the caller is not an active member of", async () => {
    const userId = await seedUser();
    await seedCompany(userId, new Date("2020-01-01"), "mine");
    const foreign = await prisma.company.create({
      data: { name: "Foreign Co", slug: `foreign-${Math.random().toString(36).slice(2, 8)}` },
    });

    const r = await createWorkspace(prisma, userId, wsInput({ companyId: foreign.id }));

    expect((r as { error?: string }).error).toBe("FORBIDDEN");
  });
});
