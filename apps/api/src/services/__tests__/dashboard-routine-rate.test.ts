/** The home page multiplies the routine completion rate by 100, so it must be a share: 82 once showed as 8200%. */
import { describe, it, expect } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { getDashboardSummary } from "../dashboard.service.js";

describe("getDashboardSummary — routine completion rate", () => {
  it("is the share of this week's runs that are completed, from 0 to 1", async () => {
    const user = await prisma.user.create({ data: { clerkId: "user_rate", email: "rate@example.com", name: "Rate" } });
    const company = await prisma.company.create({ data: { name: "Rate", slug: "rate" } });
    const workspace = await prisma.workspace.create({
      data: { name: "Rate", slug: "rate", companyId: company.id, members: { create: { userId: user.id, role: "OWNER" } } },
    });
    const now = new Date();
    await prisma.routine.create({
      data: {
        workspaceId: workspace.id,
        creatorId: user.id,
        name: "Check",
        frequency: "DAILY",
        daysOfWeek: [],
        startDate: now,
        participants: { create: { userId: user.id } },
        runs: { create: (["COMPLETED", "COMPLETED", "COMPLETED", "MISSED"] as const).map((status) => ({ status, scheduledAt: now })) },
      },
    });
    const result = await getDashboardSummary(prisma, user.id, workspace.id);
    if ("error" in result) throw new Error(result.message);
    expect(result.data.insights.routineCompletionRate).toBe(0.75);
  });
});
