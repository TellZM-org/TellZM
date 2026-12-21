import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { archiveUser } from "../user-archival.service.js";
import { isServiceError } from "../../../lib/service-result.js";
import type { ArchivalAuditActor } from "@axon/shared-types";

const ACTOR: ArchivalAuditActor = { id: "test-actor", email: "actor@example.com", name: "Actor" };

let sara: string, wsA: string, projA: string;

beforeEach(async () => {
  await prisma.comment.deleteMany({});
  await prisma.task.deleteMany({});
  await prisma.page.deleteMany({});
  await prisma.projectMember.deleteMany({});
  await prisma.project.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  sara = (
    await prisma.user.create({
      data: { clerkId: "user_nd", email: "nd@example.com", name: "Sara" },
    })
  ).id;
  wsA = (
    await prisma.workspace.create({
      data: { name: "Alpha", slug: "alpha-nd", company: { create: { name: "Co", slug: "co-nd" } } },
    })
  ).id;
  projA = (await prisma.project.create({ data: { workspaceId: wsA, name: "PA", slug: "p-nd-a" } })).id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: sara, isActive: true } });
});

describe("archiving never deletes anything", () => {
  it("keeps every row and every attribution when nothing is reassigned", async () => {
    const task = await prisma.task.create({
      data: {
        workspaceId: wsA,
        projectId: projA,
        title: "T",
        assigneeId: sara,
        creatorId: sara,
        status: "todo",
      },
    });
    const page = await prisma.page.create({ data: { workspaceId: wsA, title: "Pg", ownerId: sara } });
    await prisma.projectMember.create({ data: { projectId: projA, userId: sara, role: "OWNER" } });

    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);

    // The user row survives — this is what lets orphaned content show a name.
    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user).not.toBeNull();
    expect(user?.name).toBe("Sara");
    expect(user?.deletedAt).not.toBeNull(); // archived, not deleted

    // Every piece of content survives, still attributed to Sara.
    const t = await prisma.task.findUnique({ where: { id: task.id } });
    expect(t).not.toBeNull();
    expect(t?.assigneeId).toBe(sara);
    expect(t?.creatorId).toBe(sara);

    const p = await prisma.page.findUnique({ where: { id: page.id } });
    expect(p).not.toBeNull();
    expect(p?.ownerId).toBe(sara);

    const pm = await prisma.projectMember.findMany({ where: { userId: sara } });
    expect(pm).toHaveLength(1);
    expect(pm[0]?.role).toBe("OWNER");

    // The membership row survives too — just deactivated, never removed.
    const membership = await prisma.workspaceMember.findFirst({ where: { workspaceId: wsA, userId: sara } });
    expect(membership).not.toBeNull();
    expect(membership?.isActive).toBe(false);
  });

  it("never rewrites authorship even when every category is reassigned", async () => {
    const ali = await prisma.user.create({
      data: { clerkId: "user_nd2", email: "nd2@example.com", name: "Ali" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: wsA, userId: ali.id, isActive: true },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId: wsA,
        projectId: projA,
        title: "T",
        assigneeId: sara,
        creatorId: sara,
        status: "todo",
      },
    });
    const page = await prisma.page.create({ data: { workspaceId: wsA, title: "Pg", ownerId: sara } });
    await prisma.projectMember.create({ data: { projectId: projA, userId: sara, role: "OWNER" } });

    const result = await archiveUser(
      prisma,
      sara,
      {
        reassignments: [
          { category: "tasks", toUserId: ali.id },
          { category: "pages", toUserId: ali.id },
          { category: "projects", toUserId: ali.id },
        ],
      },
      ACTOR,
    );
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);

    // Responsibility moved...
    const t = await prisma.task.findUnique({ where: { id: task.id } });
    expect(t?.assigneeId).toBe(ali.id);
    const p = await prisma.page.findUnique({ where: { id: page.id } });
    expect(p?.ownerId).toBe(ali.id);

    // ...but nothing was deleted, and history did not move.
    expect(t?.creatorId).toBe(sara); // authorship never rewritten
    expect(await prisma.task.findUnique({ where: { id: task.id } })).not.toBeNull();
    expect(await prisma.page.findUnique({ where: { id: page.id } })).not.toBeNull();

    // "projects" reassignment gives the recipient OWNER without touching or
    // removing the archived user's own membership row — it is the historical
    // record of who used to own this project.
    const saraMembership = await prisma.projectMember.findFirst({ where: { projectId: projA, userId: sara } });
    expect(saraMembership).not.toBeNull();
    expect(saraMembership?.role).toBe("OWNER");
    const aliMembership = await prisma.projectMember.findFirst({ where: { projectId: projA, userId: ali.id } });
    expect(aliMembership).not.toBeNull();
    expect(aliMembership?.role).toBe("OWNER");

    // The user row itself is never deleted, only archived.
    const saraRow = await prisma.user.findUnique({ where: { id: sara } });
    expect(saraRow).not.toBeNull();
    expect(saraRow?.deletedAt).not.toBeNull();
  });
});
