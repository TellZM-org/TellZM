/** An assistant may do with a page what the person who connected it may do in the app, and nothing more. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { stubToolContext } from "../tool-registry.js";
import { getDiagramsTools } from "../tools/diagrams.tools.js";
import { getPageTools } from "../tools/pages.tools.js";
import type { ToolDefinition } from "../tools/types.js";
import { getVersionsTools } from "../tools/versions.tools.js";
import { getWikiTools } from "../tools/wiki.tools.js";

const tools = [...getPageTools(), ...getWikiTools(), ...getDiagramsTools(), ...getVersionsTools(stubToolContext())];
let w: ClosedProjectWorld;
/** Of Olaf, outside projects: Lena and Gina may read it. */
let pageId: string;
let blockId: string;
let commentId: string;

beforeEach(async () => {
  w = await closedProjectWorld();
  const page = await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Rules", ownerId: w.olaf.id } });
  pageId = page.id;
  const text = { text: "Be kind" };
  blockId = (await prisma.pageBlock.create({ data: { pageId, type: "paragraph", content: text, position: 0, createdById: w.olaf.id, updatedById: w.olaf.id } })).id;
  await prisma.pageBlock.create({ data: { pageId, type: "paragraph", content: text, position: 1, createdById: w.olaf.id, updatedById: w.olaf.id } });
  commentId = (await prisma.pageComment.create({ data: { pageId, authorId: w.olaf.id, content: text } })).id;
});

async function call(person: { id: string }, name: string, args: Record<string, unknown>, workspaceId = w.workspaceId): Promise<unknown> {
  const tool = tools.find((one) => one.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  const stub = stubToolContext();
  const purpose = tool.requiredScope?.endsWith(".write") ? "change" : "read";
  const ctx = { ...stub, prisma, purpose, connection: { ...stub.connection, userId: person.id, workspaceId } } as const;
  return tool.handler(args, ctx).catch((err: Error) => `refused: ${err.message}`);
}
const share = (person: { id: string }, level: string) =>
  prisma.pagePermission.create({ data: { pageId, subjectType: "user", subjectId: person.id, level, grantedById: w.olaf.id } });
const state = async () => ({
  page: await prisma.page.findUnique({ where: { id: pageId } }),
  blocks: await prisma.pageBlock.findMany({ where: { pageId }, orderBy: { id: "asc" } }),
  comments: await prisma.pageComment.findMany({ where: { pageId } }),
  wiki: await prisma.wikiPage.count(),
  boards: await prisma.whiteboard.findMany({ orderBy: { id: "asc" }, select: { id: true, homePageId: true } }),
});
const args = async () => {
  const board = await prisma.whiteboard.create({ data: { workspaceId: w.workspaceId, title: "Shelf", ownerId: w.lena.id } });
  const blocks = [{ type: "paragraph", content: "Hi" }];
  return {
    pageId, blockId, commentId, blocks, blockIds: [blockId], afterBlockId: blockId, projectId: w.a.projectId, tableId: w.tableId, spaceId: w.spaceId, reportId: w.reportId,
    whiteboardId: board.id, title: "Mine now", content: "Hi", index: 0, fromIndex: 0, toIndex: 1, indexA: 0, indexB: 1, label: "Go", actions: [],
  };
};
const takes = (tool: ToolDefinition, argument: string) => Object.keys(tool.inputSchema.properties ?? {}).includes(argument);

/** Need less than the right to edit, as in the app. The two last ones do nothing yet. */
const LESS = ["duplicate_page", "add_comment", "resolve_comment", "publish_page", "export_page"];
/** They ask who made the wiki, see below. */
const WIKI = ["add_wiki_page", "remove_wiki_page"];

describe("somebody who can only read a page", () => {
  it("changes nothing of it with any tool", async () => {
    const writers = tools.filter((tool) => tool.requiredScope?.endsWith(".write") && takes(tool, "pageId") && ![...LESS, ...WIKI].includes(tool.name));
    expect(writers.length).toBeGreaterThan(24);
    const given = await args();
    const before = await state();
    for (const person of [w.lena, w.gina]) {
      for (const { name } of writers) expect(await call(person, name, given), name).toBe("refused: You can read this page but not change it");
    }
    expect(await state()).toEqual(before);
  });

  it("comments only with the right to comment", async () => {
    const refused = "refused: You can read this page but not comment on it";
    expect(await call(w.lena, "add_comment", { pageId, content: "Hi" })).toBe(refused);
    expect(await call(w.lena, "resolve_comment", { pageId, commentId })).toBe(refused);
    await share(w.lena, "comment");
    await call(w.lena, "add_comment", { pageId, content: "Hi" });
    await call(w.lena, "resolve_comment", { pageId, commentId });
    expect(await prisma.pageComment.count({ where: { pageId } })).toBe(2);
    expect((await prisma.pageComment.findUniqueOrThrow({ where: { id: commentId } })).resolved).toBe(true);
    expect(await call(w.lena, "update_page", { pageId, title: "Mine" })).toBe("refused: You can read this page but not change it");
  });

  it("still reads and copies it, and makes a template of it only with the right to edit", async () => {
    expect(await call(w.lena, "get_page", { pageId })).toMatchObject({ title: "Rules" });
    expect(await call(w.lena, "duplicate_page", { pageId })).toMatchObject({ title: "Rules (copy)", ownerId: w.lena.id });
    const template = () => call(w.lena, "create_template", { sourcePageId: pageId, name: "Rules" });
    expect(await template()).toBe("refused: You can read this page but not change it");
    await share(w.lena, "edit");
    expect(await template()).toMatchObject({ name: "Rules" });
  });
});

it("an editor changes, archives and restores the page", async () => {
  await share(w.lena, "edit");
  expect(await call(w.lena, "update_page", { pageId, title: "Better rules" })).toMatchObject({ title: "Better rules" });
  await call(w.lena, "append_blocks", { pageId, blocks: [{ type: "paragraph", content: "Hi" }] });
  await call(w.lena, "update_block", { pageId, blockId, content: { text: "Be very kind" } });
  expect(await prisma.pageBlock.count({ where: { pageId } })).toBe(3);
  await call(w.lena, "archive_page", { pageId });
  expect((await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).deletedAt).not.toBeNull();
  await call(w.lena, "restore_page", { pageId });
  expect((await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).deletedAt).toBeNull();
});

it("a guest changes no wiki and makes no template", async () => {
  const { id: wikiPageId } = await prisma.wikiPage.create({ data: { wikiId: w.wikiId, pageId } });
  const given = { wikiId: w.wikiId, wikiPageId, pageId, name: "Mine", sourcePageId: pageId, homePageId: pageId };
  const writers = getWikiTools().filter((tool) => tool.requiredScope === "pages.write").map((tool) => tool.name);
  expect(writers).toHaveLength(7);
  for (const name of [...writers, "create_template"]) expect(await call(w.gina, name, given), name).toBe("refused: Guests cannot do this");
  expect(await prisma.wiki.count()).toBe(1);
});

it("a wiki is changed by its maker and by owners; the expert of a page verifies it", async () => {
  const { id: wikiPageId } = await prisma.wikiPage.create({ data: { wikiId: w.wikiId, pageId } });
  await prisma.wiki.update({ where: { id: w.wikiId }, data: { createdById: w.olaf.id } });
  const more = await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "More", ownerId: w.olaf.id } });
  const calls = [
    ["update_wiki", { wikiId: w.wikiId, name: "Mine" }],
    ["add_wiki_page", { wikiId: w.wikiId, pageId: more.id }],
    ["verify_wiki_page", { wikiPageId }],
    ["unverify_wiki_page", { wikiPageId }],
    ["remove_wiki_page", { wikiId: w.wikiId, pageId }],
    ["delete_wiki", { wikiId: w.wikiId }],
  ] as const;
  const refused = "refused: Only the person who made this wiki, an owner or an admin can change it.";
  for (const [name, given] of calls) expect(await call(w.lena, name, given), name).toBe(refused);
  expect([await prisma.wiki.count(), await prisma.wikiPage.count({ where: { pageId: more.id } })]).toEqual([1, 0]);

  await prisma.wikiPage.update({ where: { id: wikiPageId }, data: { expertOwnerId: w.lena.id } });
  for (const name of ["verify_wiki_page", "unverify_wiki_page"]) expect(String(await call(w.lena, name, { wikiPageId })), name).not.toContain("refused");
  expect(await call(w.lena, "remove_wiki_page", { wikiId: w.wikiId, pageId })).toBe(refused);

  await prisma.wiki.update({ where: { id: w.wikiId }, data: { createdById: w.lena.id } });
  for (const [name, given] of calls) expect(String(await call(w.lena, name, given)), name).not.toContain("refused");
  expect(await prisma.wiki.count()).toBe(0);
});

it("a block is changed only on its own page, and nothing on an archived one", async () => {
  const mine = await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Mine", ownerId: w.lena.id } });
  const own = await prisma.pageBlock.create({ data: { pageId: mine.id, type: "paragraph", content: { text: "Hi" }, position: 0, createdById: w.lena.id, updatedById: w.lena.id } });
  const comment = await prisma.pageComment.create({ data: { pageId: mine.id, authorId: w.lena.id, content: {} } });
  const change = (page: string) => call(w.lena, "update_block", { pageId: page, blockId: own.id, content: { text: "Ho" } });
  const remove = (page: string) => call(w.lena, "delete_block", { pageId: page, blockId: own.id });
  // Under the id of a page that is not hers: a version of that page would be saved
  expect([await change(pageId), await remove(pageId)]).toEqual(Array(2).fill("refused: Block not found"));
  await prisma.page.update({ where: { id: mine.id }, data: { deletedAt: new Date() } });
  expect([await change(mine.id), await remove(mine.id)]).toEqual(Array(2).fill("refused: Block not found"));
  expect(await call(w.lena, "resolve_comment", { pageId: mine.id, commentId: comment.id })).toBe("refused: Comment not found");
  await prisma.page.update({ where: { id: mine.id }, data: { deletedAt: null } });
  expect(await change(mine.id)).toMatchObject({ id: own.id });
});

it("a page from a template of the gallery comes into the workspace of the connection", async () => {
  const { companyId } = await prisma.workspace.findUniqueOrThrow({ where: { id: w.workspaceId }, select: { companyId: true } });
  const other = await prisma.workspace.create({ data: { name: "First", slug: "first-of-lena", companyId } });
  await prisma.workspaceMember.create({ data: { workspaceId: other.id, userId: w.lena.id, role: "OWNER" } });
  const made = await prisma.pageTemplate.create({
    data: { name: "Notes", authorId: w.olaf.id, visibility: "public", status: "published", versions: { create: { version: 1, blocks: [], variables: [], actions: [], conditions: [] } } },
  });
  // Without the workspace the database's first membership was taken, so both are tried
  for (const workspaceId of [w.workspaceId, other.id]) {
    await call(w.lena, "instantiate_template", { templateId: made.id, variableValues: {} }, workspaceId);
    expect(await prisma.page.count({ where: { title: "Notes", workspaceId } })).toBe(1);
  }
});
