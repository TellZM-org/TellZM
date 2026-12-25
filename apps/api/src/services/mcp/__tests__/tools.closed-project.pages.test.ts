/** Pages, wikis, boards and versions through the assistant's tools (spec 086): a page of a closed project is not there. */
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
beforeEach(async () => {
  w = await closedProjectWorld();
});

/** The tool's answer, or the text of its refusal. */
async function call(person: { id: string }, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const tool = tools.find((one) => one.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  const stub = stubToolContext();
  const purpose = tool.requiredScope?.endsWith(".write") ? "change" : "read";
  const ctx = { ...stub, prisma, purpose, connection: { ...stub.connection, userId: person.id, workspaceId: w.workspaceId } } as const;
  return tool.handler(args, ctx).catch((err: Error) => err.message);
}

const takes = (tool: ToolDefinition, argument: string): boolean => Object.keys(tool.inputSchema.properties ?? {}).includes(argument);
const words = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] };
const blocks = [{ type: "paragraph", content: "Hi" }];
/** What a tool needs besides the ids of the page and of what is on it, so that only those decide. */
const REST: Record<string, Record<string, unknown>> = {
  append_blocks: { blocks },
  insert_blocks: { blocks, afterBlockId: "invented" },
  add_comment: { content: words },
  create_button_block: { label: "Go", actions: [] },
};

describe("a closed page", () => {
  it("is not found by any tool that takes a page, like an invented id", async () => {
    // The two stubs answer every id alike, without asking for it.
    const byPage = tools.filter((tool) => takes(tool, "pageId") && !["publish_page", "export_page"].includes(tool.name));
    expect(byPage.length).toBeGreaterThan(20);
    const { id: whiteboardId } = await prisma.whiteboard.create({ data: { workspaceId: w.workspaceId, title: "Shelf", ownerId: w.lena.id } });
    const answers: Record<string, unknown> = {};
    for (const { name } of byPage) {
      const ask = (pageId: string, blockId: string, commentId: string) =>
        call(w.lena, name, {
          pageId, blockId, commentId, blockIds: [blockId], wikiId: w.wikiId, projectId: w.a.projectId, tableId: w.tableId, spaceId: w.spaceId,
          reportId: w.reportId, whiteboardId, title: "New", content: "Hi", index: 0, fromIndex: 0, toIndex: 0, indexA: 0, indexB: 0, ...REST[name],
        });
      answers[name] = await ask("invented", "invented", "invented");
      expect(await ask(w.b.pageId, w.b.blockId, w.b.pageCommentId), name).toEqual(answers[name]);
    }
    // Every one got as far as the page.
    expect(Object.entries(answers).filter(([, answer]) => !/not found/i.test(String(answer)))).toEqual([]);
    expect(await prisma.pageBlock.count({ where: { pageId: w.b.pageId } })).toBe(1);
    expect(await call(w.lena, "get_page", { pageId: w.a.pageId })).toMatchObject({ title: "ZZOPEN page" });
    expect(await call(w.tarek, "get_page", { pageId: w.b.pageId })).toMatchObject({ title: "ZZCLOSED page" });
  });

  it("is in no list, and a page is put only into an open place", async () => {
    const lists: [string, object][] = [["list_pages", {}], ["search_pages", { query: "page" }], ["get_wiki", { wikiId: w.wikiId }]];
    for (const [name, args] of lists) {
      const answer = JSON.stringify(await call(w.lena, name, { ...args }));
      expect([answer.includes("ZZOPEN"), answer.includes("ZZCLOSED")], name).toEqual([true, false]);
      expect(w.closedIds.filter((id) => answer.includes(id)), name).toEqual([]);
    }
    const made = (place: object) => call(w.lena, "create_page", { title: "New", ...place });
    for (const [key, closed] of [["projectId", w.b.projectId], ["parentPageId", w.b.pageId]] as const) {
      const invented = await made({ [key]: "invented" });
      expect(invented, key).toMatch(/not found/i);
      expect(await made({ [key]: closed }), key).toBe(invented);
    }
    await prisma.pagePermission.create({ data: { pageId: w.a.pageId, subjectType: "user", subjectId: w.lena.id, level: "edit", grantedById: w.olaf.id } });
    expect(await call(w.lena, "embed_project_tasks", { pageId: w.a.pageId, projectId: w.b.projectId })).toBe("Project not found");
    expect(await call(w.lena, "add_wiki_page", { wikiId: w.wikiId, pageId: w.b.pageId })).toMatch(/not found/i);
    expect(await prisma.page.count({ where: { title: "New" } })).toBe(0);
  });
});

it("a board on a closed page, and the versions of both, are not found", async () => {
  const { id } = await prisma.whiteboard.create({ data: { workspaceId: w.workspaceId, title: "ZZCLOSED board", ownerId: w.lena.id, homePageId: w.b.pageId } });
  const byBoard = tools.filter((tool) => takes(tool, "whiteboardId") && !takes(tool, "pageId"));
  expect(byBoard.length).toBeGreaterThan(20);
  for (const { name } of byBoard) {
    const invented = await call(w.lena, name, { whiteboardId: "invented" });
    expect(invented, name).toMatch(/not found|required|must/i);
    expect(await call(w.lena, name, { whiteboardId: id }), name).toBe(invented);
  }
  expect(await call(w.lena, "get_whiteboard", { whiteboardId: id })).toBe("Whiteboard not found");
  expect(JSON.stringify(await call(w.lena, "list_whiteboards"))).not.toContain("ZZCLOSED");
  expect(JSON.stringify(await call(w.tarek, "list_whiteboards"))).toContain("ZZCLOSED board");

  for (const [entityType, entityId] of [["PAGE", w.b.pageId], ["WHITEBOARD", id]]) {
    expect(await call(w.lena, "list_entity_versions", { entityType, entityId })).toBe("not found");
    expect(await call(w.olaf, "list_entity_versions", { entityType, entityId })).toBeTypeOf("object");
  }
});

describe("update_page and the space of a page", () => {
  const place = (id: string) => prisma.page.findUniqueOrThrow({ where: { id }, select: { spaceId: true, parentPageId: true, title: true } });

  it("puts the page there for a contributor, and keeps the page above it", async () => {
    expect(await call(w.olaf, "update_page", { pageId: w.a.subPageId, spaceId: w.spaceId, title: "Renamed" })).toMatchObject({ title: "Renamed", spaceId: w.spaceId });
    expect(await place(w.a.subPageId)).toEqual({ spaceId: w.spaceId, parentPageId: w.a.pageId, title: "Renamed" });
    await call(w.olaf, "update_page", { pageId: w.a.subPageId, spaceId: null });
    expect((await place(w.a.subPageId)).spaceId).toBeNull();
  });

  it("changes nothing when the person may not", async () => {
    const mine = await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Mine", ownerId: w.lena.id } });
    expect(await call(w.lena, "update_page", { pageId: mine.id, spaceId: w.spaceId, title: "New" })).toMatch(/contributor/);
    expect(await place(mine.id)).toEqual({ spaceId: null, parentPageId: null, title: "Mine" });
  });
});
