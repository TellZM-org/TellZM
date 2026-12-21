// 064 — folder targeting: atomic create-in-folder, SQL folder filtering, and
// the two refusals that must NOT look alike.
//
// The pair worth reading together are "names the mismatch" and "does not name a
// folder from another workspace". They are both refusals of a folder id, and
// they are deliberately different: naming a KIND mismatch helps a caller who
// already has that folder, while naming a VISIBILITY failure would turn the
// tool into a way to probe which ids are real.
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";

import { prisma, resetDb } from "../../../__tests__/setup.js";
import {
  createWhiteboardInLibrary,
  listLibraryWhiteboards,
  moveWhiteboardToFolder,
} from "../whiteboard.service.js";

const rnd = () => Math.random().toString(36).slice(2, 10);

type Fx = {
  userId: string;
  workspaceId: string;
  otherWorkspaceId: string;
  wbFolderId: string;
  wbSubFolderId: string;
  diagFolderId: string;
  foreignFolderId: string;
};

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: { clerkId: `c_${rnd()}`, email: `u${rnd()}@local`, name: "U", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  const other = await prisma.workspace.create({
    data: { name: "Other", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  for (const w of [ws, other]) {
    await prisma.workspaceMember.create({
      data: { workspaceId: w.id, userId: user.id, role: "ADMIN" },
    });
  }

  const wbFolder = await prisma.whiteboardFolder.create({
    data: { workspaceId: ws.id, name: "Architecture", ownerId: user.id, updatedAt: new Date() },
  });
  const wbSub = await prisma.whiteboardFolder.create({
    data: { workspaceId: ws.id, name: "Sub", ownerId: user.id, parentId: wbFolder.id, updatedAt: new Date() },
  });
  const diagFolder = await prisma.diagramFolder.create({
    data: { workspaceId: ws.id, name: "Flows", ownerId: user.id, updatedAt: new Date() },
  });
  const foreign = await prisma.whiteboardFolder.create({
    data: { workspaceId: other.id, name: "Elsewhere", ownerId: user.id, updatedAt: new Date() },
  });

  return {
    userId: user.id,
    workspaceId: ws.id,
    otherWorkspaceId: other.id,
    wbFolderId: wbFolder.id,
    wbSubFolderId: wbSub.id,
    diagFolderId: diagFolder.id,
    foreignFolderId: foreign.id,
  };
}

const ctxOf = (fx: Fx) => ({ userId: fx.userId, workspaceId: fx.workspaceId });

describe("064 create straight into a folder", () => {
  let fx: Fx;
  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("files the board in one write, not create-then-move (FR-004, FR-009)", async () => {
    const r = await createWhiteboardInLibrary(prisma, ctxOf(fx), "Q3 plan", "whiteboard", fx.wbFolderId);
    if (!r.ok) throw new Error(`expected success, got ${r.error.code}: ${r.error.message}`);

    const row = await prisma.whiteboard.findFirst({ where: { id: r.data.whiteboard.id } });
    expect(row?.parentWhiteboardFolderId).toBe(fx.wbFolderId);
    // The other hierarchy's column must stay null — a row with both set is
    // reachable from neither library.
    expect(row?.parentDiagramFolderId).toBeNull();
  });

  it("files a diagram into a diagram folder", async () => {
    const r = await createWhiteboardInLibrary(prisma, ctxOf(fx), "Flow", "diagram", fx.diagFolderId);
    if (!r.ok) throw new Error(`expected success, got ${r.error.code}`);
    const row = await prisma.whiteboard.findFirst({ where: { id: r.data.whiteboard.id } });
    expect(row?.parentDiagramFolderId).toBe(fx.diagFolderId);
    expect(row?.parentWhiteboardFolderId).toBeNull();
  });

  it("creates at the root when no folder is given — existing behaviour unchanged", async () => {
    const r = await createWhiteboardInLibrary(prisma, ctxOf(fx), "Loose", "whiteboard");
    if (!r.ok) throw new Error("expected success");
    const row = await prisma.whiteboard.findFirst({ where: { id: r.data.whiteboard.id } });
    expect(row?.parentWhiteboardFolderId).toBeNull();
    expect(row?.parentDiagramFolderId).toBeNull();
  });

  it("creates NOTHING when the folder is rejected (FR-009)", async () => {
    // The point of the atomic write: a rejected folder must not leave a board
    // stranded at the root. With create-then-move it could.
    const before = await prisma.whiteboard.count({ where: { workspaceId: fx.workspaceId } });
    const r = await createWhiteboardInLibrary(prisma, ctxOf(fx), "Nope", "whiteboard", fx.diagFolderId);
    expect(r.ok).toBe(false);
    const after = await prisma.whiteboard.count({ where: { workspaceId: fx.workspaceId } });
    expect(after).toBe(before);
  });
});

describe("064 the two refusals that must not look alike", () => {
  let fx: Fx;
  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("NAMES a wrong-hierarchy folder (FR-006, SC-006)", async () => {
    const r = await createWhiteboardInLibrary(prisma, ctxOf(fx), "x", "whiteboard", fx.diagFolderId);
    if (r.ok) throw new Error("expected a refusal");
    expect(r.error.code).toBe("VALIDATION_ERROR");
    // Not "Folder not found" — the id exists and the caller can see it. An agent
    // told "not found" retries or invents another id instead of switching tree.
    expect(r.error.message).toMatch(/diagram library/i);
  });

  it("does NOT name a folder in another workspace (FR-007, SC-004)", async () => {
    const r = await createWhiteboardInLibrary(prisma, ctxOf(fx), "x", "whiteboard", fx.foreignFolderId);
    if (r.ok) throw new Error("expected a refusal");
    expect(r.error.code).toBe("NOT_FOUND");
    expect(r.error.message).toBe("Folder not found");
  });

  it("treats a nonexistent id exactly like a foreign one — no id oracle", async () => {
    const foreign = await createWhiteboardInLibrary(prisma, ctxOf(fx), "a", "whiteboard", fx.foreignFolderId);
    const bogus = await createWhiteboardInLibrary(prisma, ctxOf(fx), "b", "whiteboard", "cm_does_not_exist");
    if (foreign.ok || bogus.ok) throw new Error("expected both to be refused");
    expect(bogus.error.code).toBe(foreign.error.code);
    expect(bogus.error.message).toBe(foreign.error.message);
  });

  it("refuses a soft-deleted folder", async () => {
    await prisma.whiteboardFolder.update({
      where: { id: fx.wbFolderId },
      data: { deletedAt: new Date() },
    });
    const r = await createWhiteboardInLibrary(prisma, ctxOf(fx), "x", "whiteboard", fx.wbFolderId);
    expect(r.ok).toBe(false);
  });
});

describe("064 filtering a listing by folder", () => {
  let fx: Fx;
  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    await createWhiteboardInLibrary(prisma, ctxOf(fx), "in-folder-1", "whiteboard", fx.wbFolderId);
    await createWhiteboardInLibrary(prisma, ctxOf(fx), "in-folder-2", "whiteboard", fx.wbFolderId);
    await createWhiteboardInLibrary(prisma, ctxOf(fx), "in-sub", "whiteboard", fx.wbSubFolderId);
    await createWhiteboardInLibrary(prisma, ctxOf(fx), "at-root-1", "whiteboard");
    await createWhiteboardInLibrary(prisma, ctxOf(fx), "at-root-2", "whiteboard");
  });

  it("returns only that folder's own boards — not its descendants' (FR-008, SC-003)", async () => {
    const r = await listLibraryWhiteboards(prisma, ctxOf(fx), {
      location: "library",
      folderId: fx.wbFolderId,
    });
    if (!r.ok) throw new Error("expected success");
    const titles = r.data.items.map((w) => w.title).sort();
    expect(titles).toEqual(["in-folder-1", "in-folder-2"]);
  });

  it("folderId: null returns root boards, not the whole library", async () => {
    const r = await listLibraryWhiteboards(prisma, ctxOf(fx), { location: "library", folderId: null });
    if (!r.ok) throw new Error("expected success");
    const titles = r.data.items.map((w) => w.title).sort();
    expect(titles).toEqual(["at-root-1", "at-root-2"]);
  });

  it("REGRESSION: omitting folderId returns everything, exactly as before", async () => {
    // undefined and null must stay distinct. Conflating them would silently
    // change every existing caller of this service — the web included.
    const r = await listLibraryWhiteboards(prisma, ctxOf(fx), { location: "library" });
    if (!r.ok) throw new Error("expected success");
    expect(r.data.items).toHaveLength(5);
  });
});

describe("064 moving into a folder", () => {
  let fx: Fx;
  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("moves in and back out to the root (FR-005)", async () => {
    const created = await createWhiteboardInLibrary(prisma, ctxOf(fx), "Mover", "whiteboard");
    if (!created.ok) throw new Error("expected create to succeed");
    const id = created.data.whiteboard.id;

    const into = await moveWhiteboardToFolder(prisma, ctxOf(fx), id, fx.wbFolderId);
    expect(into.ok).toBe(true);
    expect((await prisma.whiteboard.findFirst({ where: { id } }))?.parentWhiteboardFolderId).toBe(fx.wbFolderId);

    const out = await moveWhiteboardToFolder(prisma, ctxOf(fx), id, null);
    expect(out.ok).toBe(true);
    expect((await prisma.whiteboard.findFirst({ where: { id } }))?.parentWhiteboardFolderId).toBeNull();
  });

  it("names the mismatch on move too — one definition, shared with create (FR-006)", async () => {
    const created = await createWhiteboardInLibrary(prisma, ctxOf(fx), "Mover", "whiteboard");
    if (!created.ok) throw new Error("expected create to succeed");
    const r = await moveWhiteboardToFolder(prisma, ctxOf(fx), created.data.whiteboard.id, fx.diagFolderId);
    if (r.ok) throw new Error("expected a refusal");
    expect(r.error.code).toBe("VALIDATION_ERROR");
    expect(r.error.message).toMatch(/diagram library/i);
  });
});
