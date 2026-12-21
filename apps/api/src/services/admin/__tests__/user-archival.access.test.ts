import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { resolveAccessibleWorkspaceIds } from "../user-archival.service.js";

let userId: string, wsA: string, wsB: string;

beforeEach(async () => {
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  const u = await prisma.user.create({
    data: { clerkId: "user_acc_1", email: "acc1@example.com", name: "Ali" },
  });
  userId = u.id;
  wsA = (
    await prisma.workspace.create({
      data: { name: "A", slug: "ws-a", company: { create: { name: "Co", slug: "co-acc-a" } } },
    })
  ).id;
  wsB = (
    await prisma.workspace.create({
      data: { name: "B", slug: "ws-b", company: { create: { name: "Co", slug: "co-acc-b" } } },
    })
  ).id;
});

describe("resolveAccessibleWorkspaceIds", () => {
  it("returns workspaces where the user is an active member", async () => {
    await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId, isActive: true } });
    expect(await resolveAccessibleWorkspaceIds(prisma, userId)).toEqual([wsA]);
  });

  it("excludes inactive memberships", async () => {
    await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId, isActive: true } });
    await prisma.workspaceMember.create({ data: { workspaceId: wsB, userId, isActive: false } });
    const ids = await resolveAccessibleWorkspaceIds(prisma, userId);
    expect(ids).toEqual([wsA]);
    expect(ids).not.toContain(wsB);
  });

  it("returns an empty array for a user with no memberships", async () => {
    expect(await resolveAccessibleWorkspaceIds(prisma, userId)).toEqual([]);
  });

  it("excludes an active membership in a soft-deleted workspace", async () => {
    const wsC = (
      await prisma.workspace.create({
        data: {
          name: "C",
          slug: "ws-c",
          company: { create: { name: "Co", slug: "co-acc-c" } },
          deletedAt: new Date(),
        },
      })
    ).id;
    await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId, isActive: true } });
    await prisma.workspaceMember.create({ data: { workspaceId: wsC, userId, isActive: true } });
    const ids = await resolveAccessibleWorkspaceIds(prisma, userId);
    expect(ids).toEqual([wsA]);
    expect(ids).not.toContain(wsC);
  });
});
