import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { archiveUser } from "../user-archival.service.js";
import { isServiceError } from "../../../lib/service-result.js";
import type { Category } from "../user-archival.categories.js";
import type { CategoryKey } from "../user-archival.types.js";
import type { ArchivalAuditActor } from "@axon/shared-types";

const ACTOR: ArchivalAuditActor = { id: "test-actor", email: "actor@example.com", name: "Actor" };

let sara: string, ali: string, wsA: string, wsB: string, projA: string, projB: string;

beforeEach(async () => {
  await prisma.task.deleteMany({});
  await prisma.projectMember.deleteMany({});
  await prisma.project.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  sara = (await prisma.user.create({
    data: { clerkId: "user_s", email: "sara@example.com", name: "Sara" },
  })).id;
  ali = (await prisma.user.create({
    data: { clerkId: "user_a", email: "ali@example.com", name: "Ali" },
  })).id;

  wsA = (
    await prisma.workspace.create({
      data: { name: "Alpha", slug: "alpha", company: { create: { name: "Co", slug: "co-arch3-a" } } },
    })
  ).id;
  wsB = (
    await prisma.workspace.create({
      data: { name: "Marketing", slug: "marketing", company: { create: { name: "Co", slug: "co-arch3-b" } } },
    })
  ).id;
  projA = (await prisma.project.create({ data: { workspaceId: wsA, name: "PA", slug: "p-arch3-a" } })).id;
  projB = (await prisma.project.create({ data: { workspaceId: wsB, name: "PB", slug: "p-arch3-b" } })).id;

  // Sara is in both workspaces; Ali only in Alpha.
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: sara, isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsB, userId: sara, isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: ali, isActive: true } });
});

describe("archiveUser", () => {
  it("reassigns a ticked category and archives the user", async () => {
    await prisma.task.create({
      data: { workspaceId: wsA, projectId: projA, title: "T", assigneeId: sara, creatorId: sara, status: "todo" },
    });

    const result = await archiveUser(prisma, sara, {
      reassignments: [{ category: "tasks", toUserId: ali }],
    }, ACTOR);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);

    expect(result.data.categories[0]?.reassigned).toBe(1);
    const task = await prisma.task.findFirst({});
    expect(task?.assigneeId).toBe(ali);

    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user).not.toBeNull();          // never deleted
    expect(user?.deletedAt).not.toBeNull(); // archived
  });

  it("skips items in workspaces the recipient cannot reach, and reports them", async () => {
    await prisma.task.create({
      data: { workspaceId: wsA, projectId: projA, title: "reachable", assigneeId: sara, creatorId: sara, status: "todo" },
    });
    await prisma.task.create({
      data: { workspaceId: wsB, projectId: projB, title: "unreachable", assigneeId: sara, creatorId: sara, status: "todo" },
    });

    const result = await archiveUser(prisma, sara, {
      reassignments: [{ category: "tasks", toUserId: ali }],
    }, ACTOR);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);

    const tasks = result.data.categories.find((c) => c.category === "tasks");
    expect(tasks?.reassigned).toBe(1);
    expect(tasks?.skipped).toBe(1);
    expect(tasks?.workspacesRecipientCannotReach).toContain("Marketing");

    const left = await prisma.task.findFirst({ where: { title: "unreachable" } });
    expect(left?.assigneeId).toBe(sara); // orphaned, not deleted, not moved
  });

  it("leaves unticked categories completely untouched", async () => {
    await prisma.page.create({ data: { workspaceId: wsA, title: "Pg", ownerId: sara } });

    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);

    const page = await prisma.page.findFirst({});
    expect(page).not.toBeNull();
    expect(page?.ownerId).toBe(sara);
  });

  it("delists the user from workspaces without deleting the membership rows", async () => {
    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);

    expect(result.data.workspacesDelisted).toBe(2);
    const rows = await prisma.workspaceMember.findMany({ where: { userId: sara } });
    expect(rows).toHaveLength(2);                     // rows survive
    expect(rows.every((r) => r.isActive === false)).toBe(true);
  });

  it("refuses when a reassignment names an unknown category", async () => {
    const result = await archiveUser(prisma, sara, {
      reassignments: [{ category: "not-a-real-category" as unknown as CategoryKey, toUserId: ali }],
    }, ACTOR);
    expect(isServiceError(result) && result.error).toBe("UNKNOWN_CATEGORY");

    // Refusal changes nothing.
    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user?.deletedAt).toBeNull();
  });

  it("refuses when the recipient is the user being archived", async () => {
    const result = await archiveUser(prisma, sara, {
      reassignments: [{ category: "tasks", toUserId: sara }],
    }, ACTOR);
    expect(isServiceError(result) && result.error).toBe("INVALID_RECIPIENT");
  });

  it("refuses when the recipient is themselves archived", async () => {
    await prisma.user.update({ where: { id: ali }, data: { deletedAt: new Date() } });
    const result = await archiveUser(prisma, sara, {
      reassignments: [{ category: "tasks", toUserId: ali }],
    }, ACTOR);
    expect(isServiceError(result) && result.error).toBe("INVALID_RECIPIENT");
  });

  it("refuses to archive the last system admin", async () => {
    await prisma.user.update({ where: { id: sara }, data: { isSystemAdmin: true } });
    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    expect(isServiceError(result) && result.error).toBe("LAST_ADMIN");
  });

  it("is idempotent — archiving an already-archived user succeeds and changes nothing", async () => {
    const first = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if (isServiceError(first)) throw new Error(`unexpected error: ${first.error}`);
    const afterFirst = await prisma.user.findUnique({ where: { id: sara } });

    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    expect(isServiceError(result)).toBe(false);
    if (isServiceError(result)) throw new Error("unreachable");

    // The second call reports a true no-op, not a re-run.
    expect(result.data.categories).toEqual([]);
    expect(result.data.workspacesDelisted).toBe(0);
    expect(result.data.companiesDelisted).toBe(0);

    // The original archival timestamp is untouched — a repeat call must not
    // rewrite when the person was actually archived.
    const afterSecond = await prisma.user.findUnique({ where: { id: sara } });
    expect(afterSecond?.deletedAt?.getTime()).toBe(afterFirst?.deletedAt?.getTime());
  });

  it("allows re-archiving an already-archived last system admin instead of misfiring LAST_ADMIN", async () => {
    // Sara is the only system admin and is already archived (set directly,
    // bypassing archiveUser — a genuinely non-archived last admin should
    // still be refused; this test is about the re-archive path only). If
    // the idempotency short-circuit ran after the LAST_ADMIN guard instead
    // of before it, the guard would count zero live admins (sara is
    // excluded by her own deletedAt) and misfire LAST_ADMIN on a call that
    // cannot reduce the live admin count any further.
    await prisma.user.update({
      where: { id: sara },
      data: { isSystemAdmin: true, deletedAt: new Date() },
    });
    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    expect(isServiceError(result)).toBe(false);
  });

  it("rolls everything back when a reassignment fails partway", async () => {
    const task = await prisma.task.create({
      data: { workspaceId: wsA, projectId: projA, title: "T", assigneeId: sara, creatorId: sara, status: "todo" },
    });

    // A category that performs a real write via the tx it is handed, and
    // *then* throws — standing in for a constraint violation or a dropped
    // connection mid-handover. Throwing before any write would leave this
    // test unable to distinguish "rolled back" from "never wrote in the
    // first place" (e.g. it would stay green even if the three archiveUser
    // writes were mistakenly issued against `prisma` instead of `tx`).
    const exploding: Category[] = [
      {
        key: "tasks",
        count: async () => 1,
        reassign: async (tx, uid, toUid) => {
          await tx.task.updateMany({ where: { assigneeId: uid }, data: { assigneeId: toUid } });
          throw new Error("boom");
        },
      },
    ];

    await expect(
      archiveUser(prisma, sara, { reassignments: [{ category: "tasks", toUserId: ali }] }, ACTOR, exploding),
    ).rejects.toThrow("boom");

    // Nothing stuck: the user is still active, the membership still active,
    // and — the part that actually proves rollback, not just "never ran" —
    // the in-transaction reassignment the exploding category performed
    // before throwing was undone too.
    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user?.deletedAt).toBeNull();
    const membership = await prisma.workspaceMember.findFirst({
      where: { userId: sara, workspaceId: wsA },
    });
    expect(membership?.isActive).toBe(true);
    const t = await prisma.task.findUnique({ where: { id: task.id } });
    expect(t?.assigneeId).toBe(sara);
  });
});
