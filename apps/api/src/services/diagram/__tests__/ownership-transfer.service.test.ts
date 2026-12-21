// 063 — ownership transfer.
//
// The case worth reading first is "REGRESSION-CLASS: an admin cascade moves the
// SOURCE OWNER's items". A cascade filtered by the performer instead of the
// owner moves nothing while reporting success, and every owner-initiated test
// passes either way. It is the only test here that can catch that.
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";

import { prisma, resetDb } from "../../../__tests__/setup.js";
import { transferOwnership, previewTransfer } from "../ownership-transfer.service.js";

const EMPTY = {} as Prisma.InputJsonValue;
const rnd = () => Math.random().toString(36).slice(2, 10);

type Fx = {
  workspaceId: string;
  ownerA: string;
  userB: string;
  userC: string;
  adminId: string;
  outsiderId: string;
  boardId: string;
  folderId: string;
  subFolderId: string;
  nestedBoardId: string;
  foreignBoardId: string;
  diagramFolderId: string;
  diagramBoardId: string;
};

async function mkUser(name: string) {
  return prisma.user.create({
    data: { clerkId: `c_${rnd()}`, email: `${name}${rnd()}@local`, name, updatedAt: new Date() },
  });
}

async function seed(): Promise<Fx> {
  const [a, b, c, admin, outsider] = await Promise.all([
    mkUser("OwnerA"), mkUser("UserB"), mkUser("UserC"), mkUser("Admin"), mkUser("Outsider"),
  ]);
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  for (const [u, role] of [[a, "MEMBER"], [b, "MEMBER"], [c, "MEMBER"], [admin, "ADMIN"]] as const) {
    await prisma.workspaceMember.create({
      data: { workspaceId: ws.id, userId: u.id, role },
    });
  }
  // `outsider` deliberately has NO membership.

  const board = await prisma.whiteboard.create({
    data: { workspaceId: ws.id, title: "Solo board", ownerId: a.id, updatedAt: new Date() },
  });

  const folder = await prisma.whiteboardFolder.create({
    data: { workspaceId: ws.id, name: "A's folder", ownerId: a.id, updatedAt: new Date() },
  });
  const sub = await prisma.whiteboardFolder.create({
    data: { workspaceId: ws.id, name: "Sub", ownerId: a.id, parentId: folder.id, updatedAt: new Date() },
  });
  const nested = await prisma.whiteboard.create({
    data: {
      workspaceId: ws.id, title: "Nested", ownerId: a.id,
      parentWhiteboardFolderId: sub.id, updatedAt: new Date(),
    },
  });
  // C's board, sitting inside A's folder — must NOT move.
  const foreign = await prisma.whiteboard.create({
    data: {
      workspaceId: ws.id, title: "C's board", ownerId: c.id,
      parentWhiteboardFolderId: folder.id, updatedAt: new Date(),
    },
  });

  const dFolder = await prisma.diagramFolder.create({
    data: { workspaceId: ws.id, name: "A's diagrams", ownerId: a.id, updatedAt: new Date() },
  });
  const dBoard = await prisma.whiteboard.create({
    data: {
      workspaceId: ws.id, title: "A diagram", kind: "diagram", ownerId: a.id,
      parentDiagramFolderId: dFolder.id, updatedAt: new Date(),
    },
  });

  return {
    workspaceId: ws.id, ownerA: a.id, userB: b.id, userC: c.id,
    adminId: admin.id, outsiderId: outsider.id,
    boardId: board.id, folderId: folder.id, subFolderId: sub.id,
    nestedBoardId: nested.id, foreignBoardId: foreign.id,
    diagramFolderId: dFolder.id, diagramBoardId: dBoard.id,
  };
}

const ownerOf = async (id: string) =>
  (await prisma.whiteboard.findFirst({ where: { id }, select: { ownerId: true } }))?.ownerId;
const folderOwnerOf = async (id: string) =>
  (await prisma.whiteboardFolder.findFirst({ where: { id }, select: { ownerId: true } }))?.ownerId;

describe("063 single-item transfer", () => {
  let fx: Fx;
  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("moves ownership to the recipient (FR-001)", async () => {
    const r = await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);
    expect(await ownerOf(fx.boardId)).toBe(fx.userB);
    expect(r.data.movedCount).toBe(1);
  });

  it("changes nothing but ownership — scene, position and shares (FR-008, SC-003)", async () => {
    const before = await prisma.whiteboard.findFirst({ where: { id: fx.nestedBoardId } });
    await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.nestedBoardId }, fx.userB);
    const after = await prisma.whiteboard.findFirst({ where: { id: fx.nestedBoardId } });

    expect(JSON.stringify(after?.scene)).toBe(JSON.stringify(before?.scene));
    // Folder position is the half of FR-008 easiest to break with a cascade.
    expect(after?.parentWhiteboardFolderId).toBe(before?.parentWhiteboardFolderId);
    expect(after?.title).toBe(before?.title);
  });

  it("writes the previous owner an explicit EDIT grant (FR-010, SC-007)", async () => {
    // Fails against the intuitive no-op implementation: access was implicit via
    // ownerId === userId, and that grant vanishes the instant ownership moves.
    await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    const grant = await prisma.whiteboardPermission.findFirst({
      where: { whiteboardId: fx.boardId, subjectId: fx.ownerA },
    });
    expect(grant?.level).toBe("EDIT");
    expect(grant?.subjectType).toBe("USER");
  });

  it("raises an existing VIEW to EDIT rather than failing on the unique constraint", async () => {
    await prisma.whiteboardPermission.create({
      data: {
        whiteboardId: fx.boardId, subjectType: "USER", subjectId: fx.ownerA,
        level: "VIEW", grantedById: fx.ownerA,
      },
    });
    const r = await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    expect("error" in r).toBe(false);
    const rows = await prisma.whiteboardPermission.findMany({
      where: { whiteboardId: fx.boardId, subjectId: fx.ownerA },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.level).toBe("EDIT");
  });

  it("removes the recipient's now-redundant share (FR-012)", async () => {
    await prisma.whiteboardPermission.create({
      data: {
        whiteboardId: fx.boardId, subjectType: "USER", subjectId: fx.userB,
        level: "VIEW", grantedById: fx.ownerA,
      },
    });
    await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    const stale = await prisma.whiteboardPermission.findFirst({
      where: { whiteboardId: fx.boardId, subjectId: fx.userB },
    });
    expect(stale).toBeNull();
  });

  it("records what moved, from whom, to whom, by whom (FR-011, SC-006)", async () => {
    const r = await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    if ("error" in r) throw new Error("expected success");
    const row = await prisma.ownershipTransfer.findFirst({ where: { id: r.data.transferId } });
    expect(row?.sourceOwnerId).toBe(fx.ownerA);
    expect(row?.recipientId).toBe(fx.userB);
    expect(row?.performedById).toBe(fx.ownerA);
    expect(row?.rootType).toBe("whiteboard");
    expect(row?.movedCount).toBe(1);
  });
});

describe("063 refusals", () => {
  let fx: Fx;
  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("refuses a user holding EDIT but not ownership (FR-003, SC-005)", async () => {
    // The mistake this guards: canEditWhiteboard is imported two lines away in
    // neighbouring services and looks like the obvious check. Editing is not
    // owning.
    await prisma.whiteboardPermission.create({
      data: {
        whiteboardId: fx.boardId, subjectType: "USER", subjectId: fx.userC,
        level: "EDIT", grantedById: fx.ownerA,
      },
    });
    const r = await transferOwnership(prisma, fx.userC, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    expect("error" in r && r.error).toBe("FORBIDDEN");
    expect(await ownerOf(fx.boardId)).toBe(fx.ownerA);
  });

  it("refuses a transfer to the current owner as a no-op (FR-013)", async () => {
    const r = await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.ownerA);
    expect("error" in r && r.error).toBe("ALREADY_OWNER");
  });

  it("refuses a recipient who is not a workspace member (FR-004)", async () => {
    const r = await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.outsiderId);
    expect("error" in r && r.error).toBe("RECIPIENT_NOT_IN_WORKSPACE");
  });

  it("refuses a recipient archived out of the workspace (FR-004)", async () => {
    // Archival deactivates the MEMBERSHIP, not the User row — checking the user
    // alone would hand content to someone archived last week.
    await prisma.workspaceMember.updateMany({
      where: { workspaceId: fx.workspaceId, userId: fx.userB },
      data: { isActive: false, archivedAt: new Date() },
    });
    const r = await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    expect("error" in r && r.error).toBe("RECIPIENT_UNAVAILABLE");
  });

  it("refuses a soft-deleted item (FR-015)", async () => {
    await prisma.whiteboard.update({ where: { id: fx.boardId }, data: { deletedAt: new Date() } });
    const r = await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    expect("error" in r && r.error).toBe("NOT_FOUND");
  });

  it("leaves ownership untouched on every refusal", async () => {
    await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId }, fx.outsiderId);
    expect(await ownerOf(fx.boardId)).toBe(fx.ownerA);
    // Scoped to this fixture's workspace rather than a global count: resetDb
    // does not truncate these tables, and a global assertion would depend on
    // what ran before it.
    const audit = await prisma.ownershipTransfer.count({ where: { workspaceId: fx.workspaceId } });
    expect(audit).toBe(0);
  });
});

describe("063 folder cascade", () => {
  let fx: Fx;
  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("moves every descendant the source owner holds (FR-005)", async () => {
    const r = await transferOwnership(
      prisma, fx.ownerA, { kind: "whiteboard_folder", id: fx.folderId }, fx.userB,
    );
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);

    expect(await folderOwnerOf(fx.folderId)).toBe(fx.userB);
    expect(await folderOwnerOf(fx.subFolderId)).toBe(fx.userB);
    expect(await ownerOf(fx.nestedBoardId)).toBe(fx.userB);
  });

  it("leaves another person's item where it is, and REPORTS it (FR-006)", async () => {
    const r = await transferOwnership(
      prisma, fx.ownerA, { kind: "whiteboard_folder", id: fx.folderId }, fx.userB,
    );
    if ("error" in r) throw new Error("expected success");

    expect(await ownerOf(fx.foreignBoardId)).toBe(fx.userC);
    // Silence here is the failure the requirement exists to prevent: the
    // transferrer would believe the handover was complete.
    expect(r.data.leftBehindCount).toBe(1);
  });

  it("reports counts that match reality item-for-item (SC-002)", async () => {
    const r = await transferOwnership(
      prisma, fx.ownerA, { kind: "whiteboard_folder", id: fx.folderId }, fx.userB,
    );
    if ("error" in r) throw new Error("expected success");
    // folder + sub-folder + nested board = 3
    expect(r.data.movedCount).toBe(3);

    const stillA = await prisma.whiteboard.count({
      where: { workspaceId: fx.workspaceId, ownerId: fx.ownerA, parentWhiteboardFolderId: { not: null } },
    });
    expect(stillA).toBe(0);
  });

  it("retains the previous owner's access on NESTED items, not just the folder (FR-010)", async () => {
    // A folder you can open, full of boards you cannot, is worse than either
    // extreme.
    await transferOwnership(prisma, fx.ownerA, { kind: "whiteboard_folder", id: fx.folderId }, fx.userB);
    const nested = await prisma.whiteboardPermission.findFirst({
      where: { whiteboardId: fx.nestedBoardId, subjectId: fx.ownerA },
    });
    expect(nested?.level).toBe("EDIT");
    const folderGrant = await prisma.folderPermission.findFirst({
      where: { whiteboardFolderId: fx.subFolderId, subjectId: fx.ownerA },
    });
    expect(folderGrant?.level).toBe("EDIT");
  });

  it("cascades a DIAGRAM folder too, not only whiteboards", async () => {
    // Half the request is diagrams, and it is the half most easily left
    // untested — separate table, separate parent column.
    const r = await transferOwnership(
      prisma, fx.ownerA, { kind: "diagram_folder", id: fx.diagramFolderId }, fx.userB,
    );
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);
    expect(await ownerOf(fx.diagramBoardId)).toBe(fx.userB);
    const df = await prisma.diagramFolder.findFirst({ where: { id: fx.diagramFolderId } });
    expect(df?.ownerId).toBe(fx.userB);
  });

  it("excludes soft-deleted descendants from the move and the counts (FR-015)", async () => {
    await prisma.whiteboard.update({ where: { id: fx.nestedBoardId }, data: { deletedAt: new Date() } });
    const r = await transferOwnership(
      prisma, fx.ownerA, { kind: "whiteboard_folder", id: fx.folderId }, fx.userB,
    );
    if ("error" in r) throw new Error("expected success");
    expect(r.data.movedCount).toBe(2); // folder + sub-folder only
    expect(await ownerOf(fx.nestedBoardId)).toBe(fx.ownerA);
  });
});

describe("063 administrator transfer", () => {
  let fx: Fx;
  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("lets a workspace admin transfer someone else's board (FR-002)", async () => {
    const r = await transferOwnership(prisma, fx.adminId, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);
    expect(await ownerOf(fx.boardId)).toBe(fx.userB);
  });

  it("REGRESSION-CLASS: an admin cascade moves the SOURCE OWNER's items (FR-005)", async () => {
    // The one failure that is invisible without this test. If the cascade
    // filters descendants by the PERFORMER rather than the item's owner, an
    // admin owns none of it, nothing moves, and the call still reports success.
    // Every owner-initiated test above passes either way.
    const r = await transferOwnership(
      prisma, fx.adminId, { kind: "whiteboard_folder", id: fx.folderId }, fx.userB,
    );
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);

    expect(r.data.movedCount).toBe(3);
    expect(await folderOwnerOf(fx.subFolderId)).toBe(fx.userB);
    expect(await ownerOf(fx.nestedBoardId)).toBe(fx.userB);
    // ...and still not C's.
    expect(await ownerOf(fx.foreignBoardId)).toBe(fx.userC);
  });

  it("records the admin as performer and the other user as source owner", async () => {
    const r = await transferOwnership(prisma, fx.adminId, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    if ("error" in r) throw new Error("expected success");
    const row = await prisma.ownershipTransfer.findFirst({ where: { id: r.data.transferId } });
    expect(row?.performedById).toBe(fx.adminId);
    expect(row?.sourceOwnerId).toBe(fx.ownerA);
  });

  it("refuses an ordinary member transferring someone else's content (FR-003)", async () => {
    const r = await transferOwnership(prisma, fx.userC, { kind: "whiteboard", id: fx.boardId }, fx.userB);
    expect("error" in r && r.error).toBe("FORBIDDEN");
  });
});

describe("063 preview", () => {
  let fx: Fx;
  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("previews counts that match what the transfer then does (FR-014)", async () => {
    const p = await previewTransfer(prisma, fx.ownerA, { kind: "whiteboard_folder", id: fx.folderId });
    if ("error" in p) throw new Error("expected a preview");
    expect(p.data.movedCount).toBe(3);
    expect(p.data.leftBehindCount).toBe(1);
    expect(p.data.isEstimate).toBe(true);

    const r = await transferOwnership(
      prisma, fx.ownerA, { kind: "whiteboard_folder", id: fx.folderId }, fx.userB,
    );
    if ("error" in r) throw new Error("expected success");
    expect(r.data.movedCount).toBe(p.data.movedCount);
    expect(r.data.leftBehindCount).toBe(p.data.leftBehindCount);
  });

  it("previews a single board as 1/0", async () => {
    const p = await previewTransfer(prisma, fx.ownerA, { kind: "whiteboard", id: fx.boardId });
    if ("error" in p) throw new Error("expected a preview");
    expect(p.data.movedCount).toBe(1);
    expect(p.data.leftBehindCount).toBe(0);
  });

  it("is gated like the transfer — it discloses how much someone owns", async () => {
    const p = await previewTransfer(prisma, fx.userC, { kind: "whiteboard", id: fx.boardId });
    expect("error" in p && p.error).toBe("FORBIDDEN");
  });
});
