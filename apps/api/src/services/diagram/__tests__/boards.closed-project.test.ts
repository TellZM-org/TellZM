/** Spec 086, R15: a board on a page is open to the people who can read the page, also for its owner and for admins. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { getWhiteboardAccess } from "../../../lib/whiteboard-permissions.js";
import { checkEntityEditAccess } from "../../entity-snapshot/permissions.js";
import type { SocketService } from "../../../lib/socket-service.js";
import { emitAboutBoard, placeOfBoard } from "../board-live.js";
import { createWhiteboardEmbedBlock } from "../embed.service.js";
import { previewTransfer, transferOwnership } from "../ownership-transfer.service.js";
import {
  createWhiteboardInPage,
  listEmbedsForWhiteboard,
  listLibraryWhiteboards,
  moveWhiteboardToPage,
  promoteWhiteboardToLibrary,
  restoreWhiteboard,
  softDeleteWhiteboard,
} from "../whiteboard.service.js";

/** Answers instead of the page's own check when a test says so. */
const refuseBlocks = vi.hoisted(() => vi.fn<() => Promise<{ error: string; message: string } | undefined>>(async () => undefined));
vi.mock("../../page/page-block.service.js", async (original) => {
  const real = await original<typeof import("../../page/page-block.service.js")>();
  return { ...real, insertBlock: async (...args: Parameters<typeof real.insertBlock>) => (await refuseBlocks()) ?? real.insertBlock(...args) };
});

let w: ClosedProjectWorld;
/** Boards of Lena: one on the open page of A, one on the closed page of B, one in the library. */
let onOpen: string;
let onClosed: string;
let inLibrary: string;
beforeEach(async () => {
  w = await closedProjectWorld();
  const board = async (title: string, homePageId: string | null) =>
    (await prisma.whiteboard.create({ data: { workspaceId: w.workspaceId, title, ownerId: w.lena.id, homePageId } })).id;
  [onOpen, onClosed, inLibrary] = [await board("Open board", w.a.pageId), await board("Closed board", w.b.pageId), await board("Shelf", null)];
});

const as = (person: { id: string }) => ({ userId: person.id, workspaceId: w.workspaceId });
type Result = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };
const said = (result: Result): string => (result.ok ? "ok" : `${result.error.code}: ${result.error.message}`);
const titles = async (person: { id: string }, limit?: number) => {
  const result = await listLibraryWhiteboards(prisma, as(person), { location: "any", sort: "title_asc", limit });
  if (!result.ok) throw new Error(result.error.message);
  return result.data.items.map((item) => item.title);
};

it("a live event about a board goes to the people of its project, and to everybody for one in the library", async () => {
  const sent: unknown[][] = [];
  const socket = {
    emitToWorkspace: (...args: unknown[]) => sent.push(["workspace", ...args]),
    emitToProject: (...args: unknown[]) => sent.push(["project", ...args]),
  } as Partial<SocketService> as SocketService;
  for (const id of [onClosed, inLibrary, "missing"]) {
    emitAboutBoard(socket, "whiteboard:updated", await placeOfBoard(prisma, socket, id), { whiteboardId: id });
  }
  expect(sent).toEqual([
    ["project", w.workspaceId, { projectId: w.b.projectId }, "whiteboard:updated", { whiteboardId: onClosed }],
    ["workspace", w.workspaceId, "whiteboard:updated", { whiteboardId: inLibrary }],
  ]);
});

describe("a board on a page", () => {
  it("goes to the library only with the right to change the project (spec 088)", async () => {
    const page = (homePageId: string, title: string) =>
      createWhiteboardInPage(prisma, as(w.olaf), { pageId: homePageId, title } as never);
    const made = await page(w.a.pageId, "Taken out");
    if (!made.ok) throw new Error(made.error.message);
    const { id } = made.data.whiteboard;
    await prisma.pagePermission.create({
      data: { pageId: w.a.pageId, subjectType: "user", subjectId: w.lena.id, level: "edit", grantedById: w.olaf.id },
    });
    expect(await getWhiteboardAccess(prisma, w.lena.id, id)).toBe("EDIT");
    // "own" for a project counts for those who own it; Lena is only in it.
    const { capabilities } = await prisma.workspaceRole.findUniqueOrThrow({ where: { id: w.lena.roleId } });
    const role = (edit_projects: string) =>
      prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities: { ...(capabilities as object), edit_projects } } });
    await role("own");
    expect(said(await promoteWhiteboardToLibrary(prisma, as(w.lena), id))).toMatch(/^FORBIDDEN/);
    expect((await prisma.whiteboard.findUniqueOrThrow({ where: { id } })).homePageId).toBe(w.a.pageId);
    await role("workspace");
    expect(said(await promoteWhiteboardToLibrary(prisma, as(w.lena), id))).toBe("ok");
  });

  it("follows the page; its owner is no exception, and a library board stays as it is", async () => {
    const level = (id: string, person: { id: string }) => getWhiteboardAccess(prisma, person.id, id);
    expect([await level(onOpen, w.lena), await level(onClosed, w.lena), await level(inLibrary, w.lena)]).toEqual(["EDIT", "NONE", "EDIT"]);
    expect([await level(onClosed, w.olaf), await level(onClosed, w.tarek)]).toEqual(["EDIT", "VIEW"]);
    await prisma.pagePermission.create({
      data: { pageId: w.b.pageId, subjectType: "user", subjectId: w.lena.id, level: "view", grantedById: w.olaf.id },
    });
    expect(await level(onClosed, w.lena)).toBe("EDIT");
  });

  it("is in the list only with its page, and does not use up a place of the list", async () => {
    expect(await titles(w.lena)).toEqual(["Open board", "Shelf"]);
    expect(await titles(w.lena, 1)).toEqual(["Open board"]);
    expect(await titles(w.olaf)).toContain("Closed board");
  });

  it("is missing for everything that is done with it", async () => {
    const lena = as(w.lena);
    const deeds: Record<string, (id: string) => Promise<Result>> = {
      delete: (id) => softDeleteWhiteboard(prisma, lena, id),
      restore: (id) => restoreWhiteboard(prisma, lena, id),
      "move to a page": (id) => moveWhiteboardToPage(prisma, lena, id, { pageId: w.a.pageId }),
      "pages that show it": (id) => listEmbedsForWhiteboard(prisma, lena, id),
    };
    for (const [name, deed] of Object.entries(deeds)) {
      const invented = said(await deed("x"));
      expect(invented, name).toMatch(/^NOT_FOUND/);
      expect(said(await deed(onClosed)), name).toBe(invented);
    }
    const target = (id: string) => ({ kind: "whiteboard", id }) as const;
    const transfer = (id: string) => transferOwnership(prisma, w.lena.id, target(id), w.tarek.id);
    const preview = (id: string) => previewTransfer(prisma, w.lena.id, target(id));
    expect(await transfer("x")).toMatchObject({ error: "NOT_FOUND" });
    expect(await transfer(onClosed)).toEqual(await transfer("x"));
    expect(await preview(onClosed)).toEqual(await preview("x"));
    expect(await preview(onOpen)).toHaveProperty("data");
    expect((await prisma.whiteboard.findUniqueOrThrow({ where: { id: onClosed } })).ownerId).toBe(w.lena.id);
  });
});

describe("boards and pages", () => {
  it("a board is made, moved and shown only on open pages", async () => {
    const lena = as(w.lena);
    await prisma.pagePermission.create({
      data: { pageId: w.a.pageId, subjectType: "user", subjectId: w.lena.id, level: "edit", grantedById: w.olaf.id },
    });
    const deeds: Record<string, (pageId: string) => Promise<Result>> = {
      make: (pageId) => createWhiteboardInPage(prisma, lena, { pageId, title: "New" }),
      show: (pageId) => createWhiteboardEmbedBlock(prisma, lena, pageId, inLibrary),
      move: (pageId) => moveWhiteboardToPage(prisma, lena, inLibrary, { pageId }),
    };
    for (const [name, deed] of Object.entries(deeds)) {
      const invented = said(await deed("x"));
      expect(invented, name).toMatch(/^NOT_FOUND/);
      expect(said(await deed(w.b.pageId)), name).toBe(invented);
      expect(said(await deed(w.a.pageId)), name).toBe("ok");
    }
    const show = (id: string) => createWhiteboardEmbedBlock(prisma, lena, w.a.pageId, id);
    expect(said(await show(onClosed))).toBe(said(await show("x")));
  });

  it("'pages that show this board' names and counts readable pages only", async () => {
    for (const pageId of [w.a.pageId, w.b.pageId]) {
      await prisma.pageBlock.create({
        data: { pageId, type: "whiteboard_embed", content: {}, props: { whiteboardId: inLibrary }, position: 9, createdById: w.olaf.id },
      });
    }
    await prisma.whiteboardPermission.create({ data: { whiteboardId: inLibrary, subjectType: "WORKSPACE", subjectId: w.workspaceId, level: "VIEW", grantedById: w.lena.id } });
    const shown = async (person: { id: string }) => {
      const result = await listEmbedsForWhiteboard(prisma, as(person), inLibrary);
      return result.ok ? result.data.map((embed) => embed.pageTitle).sort() : said(result);
    };
    expect([await shown(w.lena), await shown(w.tarek)]).toEqual([["ZZOPEN page"], ["ZZCLOSED page", "ZZOPEN page"]]);
    expect(await softDeleteWhiteboard(prisma, as(w.lena), inLibrary)).toMatchObject({ ok: true, data: { affectedEmbeds: 1 } });
  });
});

describe("a folder of the library", () => {
  const folder = () => prisma.whiteboardFolder.create({ data: { workspaceId: w.workspaceId, name: "Shelf", ownerId: w.lena.id } });
  const folderOf = async (id: string) => (await prisma.whiteboard.findUniqueOrThrow({ where: { id } })).parentWhiteboardFolderId;

  it("goes to somebody else without the boards that stand on a page", async () => {
    const { id } = await folder();
    // Boards that were put on a page before 086 still name their old folder.
    await prisma.whiteboard.updateMany({ where: { id: { in: [onOpen, onClosed, inLibrary] } }, data: { parentWhiteboardFolderId: id } });
    const target = { kind: "whiteboard_folder" as const, id };
    expect(await previewTransfer(prisma, w.lena.id, target)).toMatchObject({ data: { movedCount: 2, leftBehindCount: 0 } });
    expect(await transferOwnership(prisma, w.lena.id, target, w.nils.id)).toMatchObject({ data: { movedCount: 2, leftBehindCount: 0 } });
    const owners = await prisma.whiteboard.findMany({ where: { id: { in: [onOpen, onClosed, inLibrary] } }, select: { id: true, ownerId: true } });
    expect(Object.fromEntries(owners.map((board) => [board.id, board.ownerId]))).toEqual({
      [onOpen]: w.lena.id, [onClosed]: w.lena.id, [inLibrary]: w.nils.id,
    });
  });

  it("holds a board no longer once it stands on a page, and keeps it when the page refuses it", async () => {
    const { id } = await folder();
    await prisma.whiteboard.update({ where: { id: inLibrary }, data: { parentWhiteboardFolderId: id } });
    const move = () => moveWhiteboardToPage(prisma, as(w.olaf), inLibrary, { pageId: w.a.pageId });
    await prisma.whiteboardPermission.create({ data: { whiteboardId: inLibrary, subjectType: "USER", subjectId: w.olaf.id, level: "EDIT", grantedById: w.lena.id } });

    refuseBlocks.mockResolvedValueOnce({ error: "VALIDATION", message: "Refused" });
    expect(said(await move())).toBe("VALIDATION: Refused");
    expect(await prisma.whiteboard.findUnique({ where: { id: inLibrary } })).toMatchObject({ homePageId: null, parentWhiteboardFolderId: id });
    expect(said(await move())).toBe("ok");
    expect(await folderOf(inLibrary)).toBeNull();
  });
});

it("the versions of a closed page or board are missing, those of an open page without the right to edit are refused", async () => {
  const ask = (person: { id: string }, type: "PAGE" | "WHITEBOARD", id: string) => checkEntityEditAccess(prisma, person.id, type, id);
  expect([await ask(w.lena, "PAGE", w.b.pageId), await ask(w.lena, "WHITEBOARD", onClosed), await ask(w.lena, "PAGE", "x")]).toEqual(
    ["NOT_FOUND", "NOT_FOUND", "NOT_FOUND"],
  );
  expect([await ask(w.lena, "PAGE", w.a.pageId), await ask(w.tarek, "WHITEBOARD", onClosed)]).toEqual(["FORBIDDEN", "FORBIDDEN"]);
  expect([await ask(w.olaf, "PAGE", w.b.pageId), await ask(w.lena, "WHITEBOARD", onOpen)]).toEqual(["ALLOWED", "ALLOWED"]);
});
