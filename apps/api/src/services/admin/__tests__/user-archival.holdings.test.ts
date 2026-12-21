import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { getHoldings } from "../user-archival.service.js";
import { CATEGORIES } from "../user-archival.categories.js";
import { CATEGORY_KEYS } from "../user-archival.types.js";

let userId: string, workspaceId: string, projectId: string;

beforeEach(async () => {
  await prisma.task.deleteMany({});
  await prisma.page.deleteMany({});
  await prisma.projectMember.deleteMany({});
  await prisma.project.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  const u = await prisma.user.create({
    data: { clerkId: "user_arch_1", email: "arch1@example.com", name: "Sara" },
  });
  userId = u.id;
  const ws = await prisma.workspace.create({ data: { name: "WS", slug: "ws-arch", company: { create: { name: "Co", slug: "co-arch" } } } });
  workspaceId = ws.id;
  const p = await prisma.project.create({ data: { workspaceId, name: "P", slug: "p-arch" } });
  projectId = p.id;
});

describe("getHoldings", () => {
  it("returns zero for every category when the user holds nothing", async () => {
    const h = await getHoldings(prisma, userId);
    expect(h.tasks).toBe(0);
    expect(h.pages).toBe(0);
    expect(h.diagrams).toBe(0);
    expect(h.projects).toBe(0);
    expect(h.teams).toBe(0);
    expect(h.processes).toBe(0);
    expect(h.routines).toBe(0);
  });

  it("counts assigned tasks", async () => {
    await prisma.task.create({
      data: { workspaceId, projectId, title: "T1", assigneeId: userId, creatorId: userId, status: "todo" },
    });
    await prisma.task.create({
      data: { workspaceId, projectId, title: "T2", assigneeId: userId, creatorId: userId, status: "todo" },
    });
    const h = await getHoldings(prisma, userId);
    expect(h.tasks).toBe(2);
  });

  it("counts owned pages", async () => {
    await prisma.page.create({ data: { workspaceId, title: "Pg", ownerId: userId } });
    const h = await getHoldings(prisma, userId);
    expect(h.pages).toBe(1);
  });

  it("counts only OWNER project memberships, not plain membership", async () => {
    await prisma.projectMember.create({ data: { projectId, userId, role: "OWNER" } });
    const other = await prisma.project.create({ data: { workspaceId, name: "P2", slug: "p2-arch" } });
    await prisma.projectMember.create({ data: { projectId: other.id, userId, role: "MEMBER" } });
    const h = await getHoldings(prisma, userId);
    expect(h.projects).toBe(1);
  });

  it("does not count authorship — a task the user created but does not own", async () => {
    const someoneElse = await prisma.user.create({
      data: { clerkId: "user_arch_2", email: "arch2@example.com", name: "Ali" },
    });
    await prisma.task.create({
      data: {
        workspaceId, projectId, title: "Created not assigned",
        creatorId: userId, status: "todo", assigneeId: someoneElse.id,
      },
    });
    const h = await getHoldings(prisma, userId);
    expect(h.tasks).toBe(0);
  });

  it("does not count soft-deleted tasks", async () => {
    await prisma.task.create({
      data: { workspaceId, projectId, title: "Live", assigneeId: userId, creatorId: userId, status: "todo" },
    });
    await prisma.task.create({
      data: {
        workspaceId, projectId, title: "Deleted", assigneeId: userId, creatorId: userId, status: "todo",
        deletedAt: new Date(),
      },
    });
    const h = await getHoldings(prisma, userId);
    expect(h.tasks).toBe(1);
  });
});

describe("CATEGORIES registry coverage", () => {
  it("declares exactly one entry per CategoryKey", () => {
    expect(CATEGORIES.map((c) => c.key).sort()).toEqual([...CATEGORY_KEYS].sort());
  });
});
