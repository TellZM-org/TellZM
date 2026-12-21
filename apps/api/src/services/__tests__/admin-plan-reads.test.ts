import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import * as admin from "../admin.service.js";

describe("admin.service effective plan reads", () => {
  beforeEach(async () => {
    await prisma.workspace.deleteMany({});
    await prisma.company.deleteMany({});
  });

  it("listWorkspaces maps plan from company.effectivePlanKey", async () => {
    const co = await prisma.company.create({
      data: {
        name: "Pro Co",
        slug: "pro-co-admin",
        effectivePlanKey: "PRO",
        plan: "FREE",
      },
    });
    await prisma.workspace.create({
      data: {
        name: "Ws",
        slug: "ws-admin-plan",
        companyId: co.id,
        plan: "FREE",
      },
    });

    const result = await admin.listWorkspaces(prisma, {});
    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.plan).toBe("PRO");
  });

  it("listWorkspaces filters by company effectivePlanKey", async () => {
    const proCo = await prisma.company.create({
      data: { name: "P", slug: "filter-pro", effectivePlanKey: "PRO" },
    });
    const freeCo = await prisma.company.create({
      data: { name: "F", slug: "filter-free", effectivePlanKey: "FREE" },
    });
    await prisma.workspace.create({
      data: { name: "P ws", slug: "ws-filter-pro", companyId: proCo.id },
    });
    await prisma.workspace.create({
      data: { name: "F ws", slug: "ws-filter-free", companyId: freeCo.id },
    });

    const proOnly = await admin.listWorkspaces(prisma, { plan: "PRO" });
    expect(proOnly.data).toHaveLength(1);
    expect(proOnly.data[0]?.slug).toBe("ws-filter-pro");
  });

  it("getStats workspacesByPlan uses company effectivePlanKey", async () => {
    const co = await prisma.company.create({
      data: { name: "S", slug: "stats-co", effectivePlanKey: "STARTER" },
    });
    await prisma.workspace.create({
      data: { name: "A", slug: "ws-stats-a", companyId: co.id, plan: "FREE" },
    });
    await prisma.workspace.create({
      data: { name: "B", slug: "ws-stats-b", companyId: co.id, plan: "FREE" },
    });

    const stats = await admin.getStats(prisma);
    expect(stats.data.workspacesByPlan["STARTER"]).toBe(2);
    expect(stats.data.workspacesByPlan["FREE"]).toBeUndefined();
  });
});
