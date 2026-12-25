/** The project and the space of a page: who may set them, and the lists of a project's and a space's pages. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { createPage, duplicatePage, listPages, movePage } from "../page.service.js";

let w: ClosedProjectWorld;
let spaceId: string;
const said = (result: object): string => ("error" in result && "message" in result ? `${result.error}: ${result.message}` : "ok");
const placeOf = (pageId: string) =>
  prisma.page.findUniqueOrThrow({ where: { id: pageId }, select: { projectId: true, spaceId: true, parentPageId: true, sortOrder: true } });
const page = (title: string, over: { projectId?: string; parentPageId?: string; spaceId?: string; sortOrder?: number } = {}) =>
  prisma.page.create({ data: { workspaceId: w.workspaceId, title, ownerId: w.lena.id, ...over } });
const space = async (workspaceId: string, name: string, deletedAt: Date | null = null) => {
  const table = await prisma.baseTable.create({ data: { workspaceId, name, createdById: w.olaf.id } });
  return (await prisma.space.create({ data: { workspaceId, tableId: table.id, name, slug: `${name.toLowerCase()}-${table.id}`, createdById: w.olaf.id, deletedAt } })).id;
};
const giveRole = (role: string) => prisma.spaceRole.create({ data: { spaceId, subjectType: "user", subjectId: w.lena.id, role } });
const titles = async (userId: string, place: { projectId?: string; spaceId?: string }) => {
  const result = await listPages(prisma, w.workspaceId, userId, place);
  return "data" in result ? result.data.items.map((item) => item.title).sort() : said(result);
};

beforeEach(async () => {
  w = await closedProjectWorld();
  spaceId = await space(w.workspaceId, "Handbook");
});

describe("a page in a space", () => {
  it("is added only by a contributor, when it is made and later", async () => {
    const lena = w.lena.id;
    const mine = await page("Mine");
    const make = () => createPage(prisma, { workspaceId: w.workspaceId, title: "New", ownerId: lena, spaceId });
    expect(said(await make())).toMatch(/^FORBIDDEN: .*contributor/);
    expect(said(await movePage(prisma, mine.id, { spaceId }, lena))).toMatch(/^FORBIDDEN: .*contributor/);
    expect((await placeOf(mine.id)).spaceId).toBeNull();
    await giveRole("contributor");
    expect(said(await make())).toBe("ok");
    expect(said(await movePage(prisma, mine.id, { spaceId }, lena))).toBe("ok");
    expect(await titles(w.tarek.id, { spaceId })).toEqual(["Mine", "New"]);
  });

  it("needs a live space of the same workspace; another, a deleted and an invented one are the same answer", async () => {
    const other = await prisma.workspace.create({ data: { name: "Other", slug: `other-${spaceId}`, companyId: (await prisma.workspace.findUniqueOrThrow({ where: { id: w.workspaceId } })).companyId } });
    const mine = await page("Mine");
    for (const id of [await space(other.id, "Foreign"), await space(w.workspaceId, "Gone", new Date()), "x"]) {
      expect(said(await movePage(prisma, mine.id, { spaceId: id }, w.olaf.id))).toBe("NOT_FOUND: Space not found");
      expect(said(await createPage(prisma, { workspaceId: w.workspaceId, ownerId: w.olaf.id, spaceId: id }))).toBe("NOT_FOUND: Space not found");
    }
  });

  it("can be taken out without a role, and nothing else about it changes", async () => {
    const top = await page("Top", { projectId: w.a.projectId });
    const child = await page("Child", { projectId: w.a.projectId, parentPageId: top.id, spaceId, sortOrder: 7 });
    expect(said(await movePage(prisma, child.id, { spaceId: null }, w.lena.id))).toBe("ok");
    expect(await placeOf(child.id)).toEqual({ projectId: w.a.projectId, spaceId: null, parentPageId: top.id, sortOrder: 7 });
  });

  it("is copied out of the space by somebody who may not add pages there", async () => {
    const original = await page("Mine", { spaceId });
    const copy = await duplicatePage(prisma, original.id, w.lena.id);
    expect("data" in copy && copy.data.spaceId).toBeNull();
    await giveRole("contributor");
    const second = await duplicatePage(prisma, original.id, w.lena.id);
    expect("data" in second && second.data.spaceId).toBe(spaceId);
  });

  it("does not open a page of a closed project to the readers of the space", async () => {
    await page("Secret", { projectId: w.b.projectId, spaceId });
    await page("Open", { spaceId });
    expect(await titles(w.lena.id, { spaceId })).toEqual(["Open"]);
    expect(await titles(w.tarek.id, { spaceId })).toEqual(["Open", "Secret"]);
  });
});

describe("the project of a page", () => {
  it("is changed with its sub-pages, and the page keeps its position", async () => {
    const top = await page("Top", { sortOrder: 5 });
    const child = await page("Child", { parentPageId: top.id });
    expect(said(await movePage(prisma, top.id, { projectId: w.a.projectId }, w.lena.id))).toBe("ok");
    expect(await placeOf(top.id)).toEqual({ projectId: w.a.projectId, spaceId: null, parentPageId: null, sortOrder: 5 });
    expect((await placeOf(child.id)).projectId).toBe(w.a.projectId);
    expect(said(await movePage(prisma, top.id, { projectId: null }, w.lena.id))).toBe("ok");
    expect((await placeOf(child.id)).projectId).toBeNull();
  });

  it("is not changed on a sub-page alone, and closed is like invented", async () => {
    const top = await page("Top");
    const child = await page("Child", { parentPageId: top.id });
    expect(said(await movePage(prisma, child.id, { projectId: w.a.projectId }, w.lena.id))).toMatch(/^VALIDATION/);
    expect(await placeOf(child.id)).toMatchObject({ projectId: null, parentPageId: top.id });
    expect(said(await movePage(prisma, top.id, { projectId: w.b.projectId }, w.lena.id))).toBe(said(await movePage(prisma, top.id, { projectId: "x" }, w.lena.id)));
  });

  it("does not show a page above it that is closed, and a change of the space does not move the page away from it", async () => {
    const shared = await page("Shared", { projectId: w.b.projectId, parentPageId: w.b.pageId });
    await giveRole("contributor");
    expect(said(await movePage(prisma, shared.id, { spaceId }, w.lena.id))).toBe("ok");
    expect(await placeOf(shared.id)).toMatchObject({ parentPageId: w.b.pageId, projectId: w.b.projectId, spaceId });
  });
});

describe("a long list", () => {
  type Part = { titles: string[]; next: string | undefined };
  const part = async (cursor?: string, person = w.olaf.id): Promise<Part> => {
    const result = await listPages(prisma, w.workspaceId, person, { spaceId, limit: 2, cursor });
    if (!("data" in result)) throw new Error(said(result));
    return { titles: result.data.items.map((item) => item.title), next: result.data.nextCursor ?? undefined };
  };
  const rest = async (cursor: string | undefined, person?: string): Promise<string[]> => {
    const seen: string[] = [];
    for (let next = cursor; next !== undefined; ) {
      const found = await part(next, person);
      seen.push(...found.titles);
      next = found.next;
    }
    return seen;
  };

  it("is read part by part without a gap, whatever the order of the ids", async () => {
    // Three of them share a place, so that the time and the id decide.
    for (let i = 0; i < 7; i++) await page(`P${i}`, { spaceId, sortOrder: i % 2 === 0 ? 10 - i : 3 });
    const first = await part();
    const seen = [...first.titles, ...(await rest(first.next))];
    expect([...seen].sort()).toEqual(["P0", "P1", "P2", "P3", "P4", "P5", "P6"]);
  });

  it.each([
    ["archived", () => ({ status: "archived" })],
    ["put at the end", () => ({ sortOrder: 99, spaceId: null })],
    ["closed to the person", () => ({ projectId: w.b.projectId })],
  ])("goes on at the same place when its last page is %s meanwhile", async (_what, change) => {
    for (let i = 0; i < 5; i++) await page(`P${i}`, { spaceId, sortOrder: i });
    const first = await part(undefined, w.lena.id);
    expect(first.titles).toEqual(["P0", "P1"]);
    await prisma.page.updateMany({ where: { title: "P1", workspaceId: w.workspaceId }, data: change() });
    expect(await rest(first.next, w.lena.id)).toEqual(["P2", "P3", "P4"]);
  });

  it("answers the id of a closed page like an invented cursor", async () => {
    const answers = await Promise.all([w.b.pageId, "x", "bnVsbA"].map((cursor) => listPages(prisma, w.workspaceId, w.lena.id, { cursor })));
    expect(answers.map(said)).toEqual(Array(3).fill("VALIDATION: This cursor is not valid. Start again without one."));
  });
});
