import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { archiveUser } from "../user-archival.service.js";
import type { ArchivalAuditActor } from "@axon/shared-types";

const ACTOR: ArchivalAuditActor = { id: "test-actor", email: "actor@example.com", name: "Actor" };

let sara: string, wsActive: string, wsAlready: string;

beforeEach(async () => {
  await prisma.workspaceMember.deleteMany({});
  await prisma.companyMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  sara = (await prisma.user.create({
    data: { clerkId: "user_mk1", email: "mk1@example.com", name: "Sara" },
  })).id;
  wsActive = (await prisma.workspace.create({
    data: { name: "Active", slug: "ws-mk-active", company: { create: { name: "Co", slug: "co-mk-a" } } },
  })).id;
  wsAlready = (await prisma.workspace.create({
    data: { name: "Already", slug: "ws-mk-already", company: { create: { name: "Co2", slug: "co-mk-b" } } },
  })).id;

  await prisma.workspaceMember.create({ data: { workspaceId: wsActive, userId: sara, isActive: true } });
  // Deliberately removed from this workspace BEFORE archiving.
  await prisma.workspaceMember.create({
    data: { workspaceId: wsAlready, userId: sara, isActive: false, deactivatedAt: new Date() },
  });
});

describe("archiveUser marks only what it deactivates", () => {
  it("marks the row it flipped", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const row = await prisma.workspaceMember.findFirst({ where: { workspaceId: wsActive, userId: sara } });
    expect(row?.isActive).toBe(false);
    expect(row?.archivedAt).not.toBeNull();
  });

  it("leaves an already-inactive row unmarked and untouched", async () => {
    const before = await prisma.workspaceMember.findFirst({ where: { workspaceId: wsAlready, userId: sara } });
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const after = await prisma.workspaceMember.findFirst({ where: { workspaceId: wsAlready, userId: sara } });

    expect(after?.archivedAt).toBeNull();               // never marked
    expect(after?.isActive).toBe(false);                // still inactive
    expect(after?.deactivatedAt?.getTime()).toBe(before?.deactivatedAt?.getTime()); // untouched
  });

  it("counts only rows actually deactivated", async () => {
    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if ("error" in result) throw new Error(result.error);
    expect(result.data.workspacesDelisted).toBe(1);     // not 2
  });
});
