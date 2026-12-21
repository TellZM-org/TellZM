import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { archiveUser, unarchiveUser } from "../user-archival.service.js";
import type { ArchivalAuditActor } from "@axon/shared-types";

const ACTOR: ArchivalAuditActor = { id: "test-actor", email: "actor@example.com", name: "Actor" };

let sara: string, ali: string, wsA: string, wsGone: string, projA: string, coA: string, coGone: string;

beforeEach(async () => {
  await prisma.task.deleteMany({});
  await prisma.project.deleteMany({});
  await prisma.assistantConnection.deleteMany({});
  await prisma.oAuthClient.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.companyMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  sara = (await prisma.user.create({
    data: { clerkId: "user_ua1", email: "ua1@example.com", name: "Sara" },
  })).id;
  ali = (await prisma.user.create({
    data: { clerkId: "user_ua2", email: "ua2@example.com", name: "Ali" },
  })).id;
  const workspaceA = await prisma.workspace.create({
    data: { name: "Alpha", slug: "ws-ua-a", company: { create: { name: "Co", slug: "co-ua-a" } } },
  });
  wsA = workspaceA.id;
  coA = workspaceA.companyId;
  const workspaceGone = await prisma.workspace.create({
    data: { name: "Gone", slug: "ws-ua-gone", company: { create: { name: "Co2", slug: "co-ua-b" } } },
  });
  wsGone = workspaceGone.id;
  coGone = workspaceGone.companyId;
  projA = (await prisma.project.create({
    data: { workspaceId: wsA, name: "PA", slug: "p-ua-a" },
  })).id;

  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: sara, isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: ali, isActive: true } });
  // Deliberately removed from this one BEFORE archiving.
  await prisma.workspaceMember.create({
    data: { workspaceId: wsGone, userId: sara, isActive: false, deactivatedAt: new Date() },
  });

  await prisma.companyMember.create({ data: { companyId: coA, userId: sara, isActive: true } });
  // Deliberately removed from this company BEFORE archiving — mirrors wsGone above.
  await prisma.companyMember.create({
    data: { companyId: coGone, userId: sara, isActive: false },
  });
});

describe("unarchiveUser", () => {
  it("clears the archive marker on the user", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const result = await unarchiveUser(prisma, sara, ACTOR);
    if ("error" in result) throw new Error(result.error);

    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user?.deletedAt).toBeNull();
  });

  it("restores only the memberships archiving deactivated", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const result = await unarchiveUser(prisma, sara, ACTOR);
    if ("error" in result) throw new Error(result.error);

    const restored = await prisma.workspaceMember.findFirst({ where: { workspaceId: wsA, userId: sara } });
    expect(restored?.isActive).toBe(true);
    expect(restored?.archivedAt).toBeNull();

    const stillGone = await prisma.workspaceMember.findFirst({ where: { workspaceId: wsGone, userId: sara } });
    expect(stillGone?.isActive).toBe(false);          // never re-granted
    expect(stillGone?.deactivatedAt).not.toBeNull();  // and its own marker survives

    expect(result.data.workspacesRestored).toBe(1);
  });

  it("restores only the company memberships archiving deactivated", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);

    // Archiving must have marked and deactivated the active company row.
    const archived = await prisma.companyMember.findFirst({ where: { companyId: coA, userId: sara } });
    expect(archived?.isActive).toBe(false);
    expect(archived?.archivedAt).not.toBeNull();

    const result = await unarchiveUser(prisma, sara, ACTOR);
    if ("error" in result) throw new Error(result.error);

    const restored = await prisma.companyMember.findFirst({ where: { companyId: coA, userId: sara } });
    expect(restored?.isActive).toBe(true);
    expect(restored?.archivedAt).toBeNull();

    const stillGone = await prisma.companyMember.findFirst({ where: { companyId: coGone, userId: sara } });
    expect(stillGone?.isActive).toBe(false);        // never re-granted
    expect(stillGone?.archivedAt).toBeNull();        // never marked — it was already inactive before archiving

    expect(result.data.companiesRestored).toBe(1);
  });

  it("round trip leaves membership state identical", async () => {
    const before = await prisma.workspaceMember.findMany({
      where: { userId: sara }, orderBy: { workspaceId: "asc" },
      select: { workspaceId: true, isActive: true, deactivatedAt: true },
    });

    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    await unarchiveUser(prisma, sara, ACTOR);

    const after = await prisma.workspaceMember.findMany({
      where: { userId: sara }, orderBy: { workspaceId: "asc" },
      select: { workspaceId: true, isActive: true, deactivatedAt: true },
    });
    expect(after).toEqual(before);
  });

  it("does not return reassigned work", async () => {
    const task = await prisma.task.create({
      data: { workspaceId: wsA, projectId: projA, title: "T", assigneeId: sara, creatorId: sara, status: "todo" },
    });
    await archiveUser(prisma, sara, { reassignments: [{ category: "tasks", toUserId: ali }] }, ACTOR);
    await unarchiveUser(prisma, sara, ACTOR);

    const t = await prisma.task.findUnique({ where: { id: task.id } });
    expect(t?.assigneeId).toBe(ali); // stays with the successor
  });

  it("leaves assistant connections revoked", async () => {
    const oauthClient = await prisma.oAuthClient.create({
      data: {
        name: "Claude",
        vendor: "anthropic",
        clientId: "oc-ua-1",
        redirectUris: ["https://example.com/callback"],
      },
    });
    await prisma.assistantConnection.create({
      data: {
        userId: sara,
        workspaceId: wsA,
        oauthClientId: oauthClient.id,
        accessTokenHash: "access-hash-ua-1",
        refreshTokenHash: "refresh-hash-ua-1",
        accessTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    await unarchiveUser(prisma, sara, ACTOR);

    const conns = await prisma.assistantConnection.findMany({ where: { userId: sara } });
    expect(conns).toHaveLength(1); // guards against .every() being vacuously true on an empty array
    expect(conns.every((c) => c.revokedAt !== null)).toBe(true);
  });

  it("is idempotent on a user who is not archived", async () => {
    const result = await unarchiveUser(prisma, sara, ACTOR);
    expect("error" in result).toBe(false);
    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user?.deletedAt).toBeNull();
  });

  it("returns NOT_FOUND for an unknown user", async () => {
    const result = await unarchiveUser(prisma, "nope", ACTOR);
    expect("error" in result && result.error).toBe("NOT_FOUND");
  });

  it("reports unrestorableMemberships instead of a bare zero when a membership was deactivated without the archivedAt marker", async () => {
    // Simulates a user archived by code that predates the archivedAt marker:
    // the membership row is isActive: false but archivedAt stays null, so
    // unarchiveUser's restore filter (archivedAt: { not: null }) cannot
    // touch it. Mark the user archived directly rather than via archiveUser,
    // since archiveUser always sets archivedAt on the rows it deactivates —
    // there's no way to reach this state through the current code path,
    // which is exactly the historical-data problem this field exists for.
    await prisma.user.update({ where: { id: sara }, data: { deletedAt: new Date() } });
    await prisma.workspaceMember.updateMany({
      where: { workspaceId: wsA, userId: sara },
      data: { isActive: false, archivedAt: null, deactivatedAt: new Date() },
    });

    const result = await unarchiveUser(prisma, sara, ACTOR);
    if ("error" in result) throw new Error(result.error);

    // Restored 0 marked rows (there were none) — indistinguishable from "no
    // memberships" without the count below.
    expect(result.data.workspacesRestored).toBe(0);

    const membership = await prisma.workspaceMember.findFirst({ where: { workspaceId: wsA, userId: sara } });
    expect(membership?.isActive).toBe(false); // still stuck inactive — never auto-restored

    // Three rows remain isActive: false: wsA (the unmarked row set up
    // above), wsGone (deliberately deactivated before archiving), and
    // coGone (same, on the company side) — none of which the restore
    // filter (archivedAt: { not: null }) can touch.
    expect(result.data.unrestorableMemberships).toBe(3);
  });

  it("second archive after an unarchive matches the state of the first archive, and a pre-archival deactivation stays untouched throughout", async () => {
    const first = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if ("error" in first) throw new Error(first.error);

    const afterFirstArchive = await prisma.workspaceMember.findMany({
      where: { userId: sara }, orderBy: { workspaceId: "asc" },
      select: { workspaceId: true, isActive: true, archivedAt: true },
    });
    const wsGoneAfterFirstArchive = afterFirstArchive.find((m) => m.workspaceId === wsGone);
    // The admin-deactivated row must be untouched by archiving: still
    // inactive, still carrying no archivedAt of its own.
    expect(wsGoneAfterFirstArchive?.isActive).toBe(false);
    expect(wsGoneAfterFirstArchive?.archivedAt).toBeNull();

    const unarchived = await unarchiveUser(prisma, sara, ACTOR);
    if ("error" in unarchived) throw new Error(unarchived.error);

    const wsGoneAfterUnarchive = await prisma.workspaceMember.findFirst({
      where: { workspaceId: wsGone, userId: sara },
    });
    expect(wsGoneAfterUnarchive?.isActive).toBe(false); // still untouched
    expect(wsGoneAfterUnarchive?.archivedAt).toBeNull();

    const second = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if ("error" in second) throw new Error(second.error);

    const afterSecondArchive = await prisma.workspaceMember.findMany({
      where: { userId: sara }, orderBy: { workspaceId: "asc" },
      select: { workspaceId: true, isActive: true, archivedAt: true },
    });
    // archivedAt is a timestamp that legitimately differs between the two
    // archive calls, so compare shape (workspaceId + isActive) rather than
    // exact archivedAt values, and separately assert archivedAt got set both
    // times on the row un-archive actually restored.
    expect(afterSecondArchive.map((m) => ({ workspaceId: m.workspaceId, isActive: m.isActive }))).toEqual(
      afterFirstArchive.map((m) => ({ workspaceId: m.workspaceId, isActive: m.isActive })),
    );

    const wsGoneAfterSecondArchive = afterSecondArchive.find((m) => m.workspaceId === wsGone);
    expect(wsGoneAfterSecondArchive?.isActive).toBe(false); // untouched a third time
    expect(wsGoneAfterSecondArchive?.archivedAt).toBeNull(); // archiveUser only marks isActive: true rows

    const wsAAfterSecondArchive = afterSecondArchive.find((m) => m.workspaceId === wsA);
    expect(wsAAfterSecondArchive?.isActive).toBe(false);
    expect(wsAAfterSecondArchive?.archivedAt).not.toBeNull(); // re-marked by the second archive
  });
});
