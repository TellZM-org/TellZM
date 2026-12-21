// Version-guard: optimistic concurrency on whole-scene writes.
//
// The scene is persisted whole (last-write-wins). Without a guard, an open
// browser tab that missed an out-of-band (MCP/peer) write would clobber the
// newer content with its stale full-scene export. `ifRevision` makes a browser
// bulk write conditional on the revision it loaded: it applies only if the
// whiteboard is still at that revision, else STALE_SCENE. Writes that omit
// ifRevision stay unconditional (authoritative — the MCP path), and every
// successful write bumps sceneRevision so the next stale export is rejected.
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";

import { prisma, resetDb } from "../../../__tests__/setup.js";
import { withImageNote } from "../scene-images.js";
import { replaceWhiteboardScene, updateShape } from "../scene.service.js";
import { readThumbnail, writeThumbnail } from "../thumbnail-storage.service.js";

const rnd = () => Math.random().toString(36).slice(2, 10);

const emptyScene = {
  shapes: [],
  connections: [],
  groups: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  schemaVersion: 1,
};

async function seed() {
  const user = await prisma.user.create({
    data: { clerkId: `c_${rnd()}`, email: `u${rnd()}@local`, name: "U", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: ws.id, userId: user.id, role: "ADMIN" },
  });
  const board = await prisma.whiteboard.create({
    data: {
      workspaceId: ws.id, title: "Board", kind: "diagram", ownerId: user.id,
      scene: emptyScene as unknown as Prisma.InputJsonValue, updatedAt: new Date(),
    },
  });
  return { userId: user.id, boardId: board.id };
}

async function revisionOf(id: string): Promise<number> {
  const row = await prisma.whiteboard.findUniqueOrThrow({ where: { id }, select: { sceneRevision: true } });
  return row.sceneRevision;
}

describe("scene version-guard (optimistic concurrency)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("a save of a draw.io diagram leaves the picture its editor sent", async () => {
    const { userId, boardId } = await seed();
    await writeThumbnail(boardId, "<svg>from draw.io</svg>");
    await replaceWhiteboardScene(prisma, { userId }, boardId, { ...emptyScene, drawioXml: "<mxfile/>" });
    await new Promise((resolve) => setTimeout(resolve, 200)); // the picture is written without waiting for it
    expect(await readThumbnail(boardId)).toBe("<svg>from draw.io</svg>");
  });

  it("a conditional write on the current revision succeeds and increments it", async () => {
    const { userId, boardId } = await seed();
    expect(await revisionOf(boardId)).toBe(0);

    const res = await replaceWhiteboardScene(
      prisma, { userId }, boardId,
      { ...emptyScene, drawioXml: "<mxfile>v1</mxfile>" },
      0,
    );

    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.revision).toBe(1);
    expect(await revisionOf(boardId)).toBe(1);
  });

  it("a conditional write on a STALE revision is rejected and does not overwrite", async () => {
    const { userId, boardId } = await seed();

    // Someone else advances the scene (bumps to revision 1).
    const first = await replaceWhiteboardScene(
      prisma, { userId }, boardId, { ...emptyScene, drawioXml: "<mxfile>NEW</mxfile>" }, 0,
    );
    expect(first.ok).toBe(true);

    // A stale tab (still on revision 0) tries to save its old export.
    const stale = await replaceWhiteboardScene(
      prisma, { userId }, boardId, { ...emptyScene, drawioXml: "<mxfile>OLD</mxfile>" }, 0,
    );

    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("STALE_SCENE");

    // The newer content survived; the stale write did NOT clobber it.
    const row = await prisma.whiteboard.findUniqueOrThrow({ where: { id: boardId }, select: { scene: true } });
    expect((row.scene as { drawioXml?: string }).drawioXml).toBe("<mxfile>NEW</mxfile>");
    expect(await revisionOf(boardId)).toBe(1);
  });

  it("an unconditional write (no ifRevision) is authoritative and still bumps the revision", async () => {
    const { userId, boardId } = await seed();
    // Advance to revision 1 first.
    await replaceWhiteboardScene(prisma, { userId }, boardId, { ...emptyScene, drawioXml: "<mxfile>a</mxfile>" }, 0);

    // The MCP path omits ifRevision — it always wins.
    const res = await replaceWhiteboardScene(
      prisma, { userId }, boardId, { ...emptyScene, drawioXml: "<mxfile>mcp</mxfile>" },
    );

    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.revision).toBe(2);
    const row = await prisma.whiteboard.findUniqueOrThrow({ where: { id: boardId }, select: { scene: true } });
    expect((row.scene as { drawioXml?: string }).drawioXml).toBe("<mxfile>mcp</mxfile>");
    expect(await revisionOf(boardId)).toBe(2);
  });
});

describe("a save by a web version that does not see the words in shapes", () => {
  const style = { fill: "#fff", stroke: "#000", strokeWidth: 1, strokeStyle: "solid", opacity: 1 };
  const box = (id: string, content: string) => ({ id, groupIds: [], x: 0, y: 0, width: 9, height: 9, rotation: 0, zIndex: 0, locked: false, type: "rectangle", content, style });
  const joined = (label?: string) => ({ id: "c", fromShapeId: "a", toShapeId: "b", arrowType: "simple", style: { stroke: "#000", strokeWidth: 1, strokeStyle: "solid" }, ...(label ? { label } : {}) });
  const save = (userId: string, boardId: string, scene: object, knowsWords: boolean) =>
    replaceWhiteboardScene(prisma, { userId }, boardId, { ...emptyScene, ...scene }, undefined, { knowsWords });

  it("keeps the stored words; this version can remove them", async () => {
    await resetDb();
    const { userId, boardId } = await seed();
    await save(userId, boardId, { shapes: [box("a", "Plan"), box("b", "Ship"), box("gone", "x")], connections: [joined("then")] }, true);

    const old = await save(userId, boardId, { shapes: [{ ...box("a", ""), x: 50 }, box("b", ""), box("new", "")], connections: [joined()] }, false);
    const kept = { shapes: [{ id: "a", x: 50, content: "Plan" }, { id: "b", content: "Ship" }, { id: "new", content: "" }], connections: [{ label: "then" }] };
    expect(old).toMatchObject({ ok: true, data: { delta: { scene: kept } } });
    expect((await prisma.whiteboard.findUniqueOrThrow({ where: { id: boardId } })).scene).toMatchObject(kept);

    const current = await save(userId, boardId, { shapes: [box("a", ""), box("b", "")], connections: [joined()] }, true);
    expect(current).toMatchObject({ ok: true, data: { delta: { scene: { shapes: [{ content: "" }, { content: "" }] } } } });
  });

  it("keeps the crop and mirroring of an image, and round corners", async () => {
    await resetDb();
    const { userId, boardId } = await seed();
    const crop = { x: 1, y: 1, width: 5, height: 5, naturalWidth: 9, naturalHeight: 9 };
    const image = { ...box("i", ""), type: "image", imageData: "data:image/png;base64,AA==", content: undefined };
    const rounded = { ...style, rounded: true };
    await save(userId, boardId, { shapes: [{ ...image, crop, flip: [-1, 1] }, { ...box("a", "Plan"), style: rounded }] }, true);
    const old = await save(userId, boardId, { shapes: [{ ...image, x: 50 }, box("a", "")] }, false);
    expect(old).toMatchObject({ ok: true, data: { delta: { scene: { shapes: [{ x: 50, crop, flip: [-1, 1] }, { content: "Plan", style: rounded }] } } } });
  });
});

describe("an image an assistant has read", () => {
  it("is a short note to it, and a note it sends back keeps the stored image", async () => {
    await resetDb();
    const { userId, boardId } = await seed();
    await prisma.whiteboard.update({ where: { id: boardId }, data: { kind: "whiteboard" } }); // shapes are for whiteboards
    const imageData = `data:image/webp;base64,${"A".repeat(4096)}`;
    const image = { id: "i", groupIds: [], x: 0, y: 0, width: 9, height: 9, rotation: 0, zIndex: 0, locked: false, type: "image" as const, imageData, style: { fill: "#fff", stroke: "#000", strokeWidth: 1, strokeStyle: "solid" as const, opacity: 1 } };
    await replaceWhiteboardScene(prisma, { userId }, boardId, { ...emptyScene, shapes: [image] });
    const read = withImageNote(image);
    expect(read).toEqual({ ...image, imageData: "[image/webp, 3 KB]" });

    await replaceWhiteboardScene(prisma, { userId }, boardId, { ...emptyScene, shapes: [{ ...read, x: 20 }] });
    expect((await updateShape(prisma, { userId }, boardId, "i", { y: 30, imageData: (read as typeof image).imageData })).ok).toBe(true);
    expect((await prisma.whiteboard.findUniqueOrThrow({ where: { id: boardId } })).scene).toMatchObject({ shapes: [{ x: 20, y: 30, imageData }] });
  });
});
