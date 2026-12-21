import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { archiveUser, unarchiveUser } from "../user-archival.service.js";

let sara: string, ali: string, admin: string, wsA: string, projA: string;

const ACTOR = () => ({ id: admin, email: "admin@example.com", name: "Admin" });

beforeEach(async () => {
  await prisma.userArchivalAudit.deleteMany({});
  await prisma.task.deleteMany({});
  await prisma.project.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.companyMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  admin = (await prisma.user.create({
    data: { clerkId: "user_ad1", email: "admin@example.com", name: "Admin", isSystemAdmin: true },
  })).id;
  sara = (await prisma.user.create({
    data: { clerkId: "user_au1", email: "sara@example.com", name: "Sara" },
  })).id;
  ali = (await prisma.user.create({
    data: { clerkId: "user_au2", email: "ali@example.com", name: "Ali" },
  })).id;
  wsA = (await prisma.workspace.create({
    data: { name: "Alpha", slug: "ws-aud-a", company: { create: { name: "Co", slug: "co-aud-a" } } },
  })).id;
  projA = (await prisma.project.create({ data: { workspaceId: wsA, name: "PA", slug: "p-aud-a" } })).id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: sara, isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: ali, isActive: true } });
});

describe("archive writes an audit record", () => {
  it("records actor, target and per-category detail", async () => {
    await prisma.task.create({
      data: { workspaceId: wsA, projectId: projA, title: "T", assigneeId: sara, creatorId: sara, status: "todo" },
    });

    await archiveUser(prisma, sara, { reassignments: [{ category: "tasks", toUserId: ali }] }, ACTOR());

    const rows = await prisma.userArchivalAudit.findMany({});
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.action).toBe("ARCHIVE");
    expect(row.actorUserId).toBe(admin);
    expect(row.actorEmail).toBe("admin@example.com");
    expect(row.targetUserId).toBe(sara);
    expect(row.targetEmail).toBe("sara@example.com");

    const detail = row.detail as { categories: Array<{ category: string; toEmail: string; reassigned: number }>; workspacesDelisted: number };
    expect(detail.workspacesDelisted).toBe(1);
    const tasks = detail.categories.find((c) => c.category === "tasks");
    expect(tasks?.reassigned).toBe(1);
    expect(tasks?.toEmail).toBe("ali@example.com"); // snapshotted, not just an id
  });

  it("records nothing extra when no category was ticked", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR());
    const row = (await prisma.userArchivalAudit.findMany({}))[0]!;
    const detail = row.detail as { categories: unknown[] };
    expect(detail.categories).toEqual([]);
  });

  it("snapshots survive a later rename", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR());
    await prisma.user.update({ where: { id: admin }, data: { name: "Renamed" } });
    const row = (await prisma.userArchivalAudit.findMany({}))[0]!;
    expect(row.actorName).toBe("Admin");
  });

  it("a failed audit write rolls the whole archive back", async () => {
    const exploding = async () => {
      throw new Error("audit boom");
    };

    await expect(
      archiveUser(prisma, sara, { reassignments: [] }, ACTOR(), undefined, null, exploding),
    ).rejects.toThrow("audit boom");

    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user?.deletedAt).toBeNull();                       // not archived
    const member = await prisma.workspaceMember.findFirst({ where: { workspaceId: wsA, userId: sara } });
    expect(member?.isActive).toBe(true);                      // not delisted
    expect(await prisma.userArchivalAudit.count()).toBe(0);   // no partial record
  });
});

describe("un-archive writes its own audit record", () => {
  it("records the restored counts", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR());
    await unarchiveUser(prisma, sara, ACTOR());

    const rows = await prisma.userArchivalAudit.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[1]!.action).toBe("UNARCHIVE");

    const detail = rows[1]!.detail as { workspacesRestored: number; unrestorableMemberships: number };
    expect(detail.workspacesRestored).toBe(1);
    expect(detail.unrestorableMemberships).toBe(0);
  });

  it("writes nothing when the user was not archived", async () => {
    await unarchiveUser(prisma, sara, ACTOR());
    expect(await prisma.userArchivalAudit.count()).toBe(0);
  });

  it("a failed audit write rolls the un-archive back", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR());
    const exploding = async () => {
      throw new Error("audit boom");
    };

    await expect(unarchiveUser(prisma, sara, ACTOR(), null, exploding)).rejects.toThrow("audit boom");

    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user?.deletedAt).not.toBeNull();   // still archived
    expect(await prisma.userArchivalAudit.count()).toBe(1); // only the ARCHIVE row
  });
});
