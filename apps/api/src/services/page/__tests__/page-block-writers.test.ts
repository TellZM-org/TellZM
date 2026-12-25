/**
 * Spec 079, task 7: every writer of `PageBlock` rows that is not the block
 * service itself goes through it. Each case checks what the writer stores
 * (canonical content, plainText), that the page's contentVersion went up by
 * exactly one for one operation, and that what the writer did before (ids,
 * parent links, authors, returned shapes) is unchanged.
 */
import { describe, it, expect } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import { duplicatePage } from "../page.service.js";
import { instantiateTemplate } from "../page-instantiate.service.js";
import { applyUpgrade } from "../page-template-upgrade.service.js";
import { updateBlockRaw } from "../page-block.service.js";
import { executeTemplateActions } from "../page-template-action.service.js";
import { insertSyncRef, updateCanonical } from "../page-sync.service.js";
import { pageAdapter } from "../../entity-snapshot/adapters/page.adapter.js";
import {
  createWhiteboardInPage,
  moveWhiteboardToPage,
  promoteWhiteboardToLibrary,
} from "../../diagram/whiteboard.service.js";
import { createWhiteboardEmbedBlock, deleteWhiteboardEmbedBlock } from "../../diagram/embed.service.js";
import pagesCloner from "../../workspace-duplication/cloners/pages.cloner.js";
import type { DuplicateRequest } from "../../workspace-duplication/types.js";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

async function world() {
  const w = await seedTwoWorkspaces();
  const ctx = { userId: w.a.owner.id, workspaceId: w.a.workspace.id };
  const newPage = (title = "Page") =>
    prisma.page.create({ data: { workspaceId: ctx.workspaceId, title, ownerId: ctx.userId } });
  return { w, ctx, newPage };
}

async function versionOf(pageId: string): Promise<number> {
  return (await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).contentVersion;
}

function ok<T>(r: { error: string; message: string } | { data: T }): T {
  if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);
  return r.data;
}

describe("duplicatePage", () => {
  it("copies canonical content, keeps the parent links on the copies' new ids and bumps the new page once", async () => {
    const { ctx, newPage } = await world();
    const src = await newPage("Source");
    const parent = await prisma.pageBlock.create({
      data: { pageId: src.id, type: "toggle", content: {}, props: {}, position: 1, createdById: ctx.userId },
    });
    await prisma.pageBlock.create({
      data: {
        pageId: src.id, type: "paragraph", content: { text: "child text" }, props: {}, position: 2,
        parentBlockId: parent.id, createdById: ctx.userId,
      },
    });
    const copy = ok(await duplicatePage(prisma, src.id, ctx.userId));

    const rows = await prisma.pageBlock.findMany({ where: { pageId: copy.id }, orderBy: { position: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.id)).not.toContain(parent.id);
    expect(rows[0]!.parentBlockId).toBeNull();
    expect(rows[1]!.parentBlockId).toBe(rows[0]!.id);
    expect(rows[1]!.content).toEqual(para("child text"));
    expect(rows[1]!.plainText).toBe("child text");
    expect(rows.every((r) => r.createdById === ctx.userId)).toBe(true);
    expect(await versionOf(copy.id)).toBe(1);
    expect(await versionOf(src.id)).toBe(0);
  });

  it("copies content the package does not recognise exactly as stored", async () => {
    const { ctx, newPage } = await world();
    const src = await newPage("Source");
    await prisma.pageBlock.create({
      data: { pageId: src.id, type: "paragraph", content: { weird: 1 }, props: { x: 1 }, position: 1, createdById: ctx.userId },
    });
    const copy = ok(await duplicatePage(prisma, src.id, ctx.userId));
    const row = await prisma.pageBlock.findFirstOrThrow({ where: { pageId: copy.id } });
    expect(row.content).toEqual({ weird: 1 });
    expect(row.props).toEqual({ x: 1 });
  });
});

describe("workspace duplication: pages cloner", () => {
  async function runCloner(mode: "with_content" | "structure_only") {
    const { w, ctx, newPage } = await world();
    const src = await newPage("Source");
    const block = await prisma.pageBlock.create({
      data: {
        pageId: src.id, type: "paragraph", content: { text: "Hello clone" }, props: { a: 1 }, position: 3,
        createdById: ctx.userId,
      },
    });
    const target = w.b.workspace.id;
    const registry = new Map<string, string>();
    const req = {
      sourceWorkspaceId: ctx.workspaceId,
      targetCompanyId: w.b.company.id,
      actorId: ctx.userId,
      newName: "Copy",
      entities: { pages: mode },
    } as unknown as DuplicateRequest;
    await prisma.$transaction((tx) =>
      pagesCloner.create(tx, req, registry, target, { skippedMembers: [], droppedLinks: [] }),
    );
    const newPageId = registry.get(src.id)!;
    const rows = await prisma.pageBlock.findMany({ where: { pageId: newPageId } });
    return { rows, registry, block, newPageId };
  }

  it("with content, a paragraph keeps its text, props and position, and the registry maps the block", async () => {
    const { rows, registry, block, newPageId } = await runCloner("with_content");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.content).toEqual(para("Hello clone"));
    expect(rows[0]!.plainText).toBe("Hello clone");
    expect(rows[0]!.props).toEqual({ a: 1 });
    expect(rows[0]!.position).toBe(3);
    expect(registry.get(block.id)).toBe(rows[0]!.id);
    expect(await versionOf(newPageId)).toBe(1);
  });

  it("structure only keeps the block and its props but no text", async () => {
    const { rows } = await runCloner("structure_only");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.plainText).toBe("");
    expect(rows[0]!.props).toEqual({ a: 1 });
  });
});

describe("snapshot restore (pageAdapter.apply)", () => {
  it("keeps ids, parent links, authors and creation times, fills plainText and bumps once", async () => {
    const { ctx, newPage } = await world();
    const page = await newPage();
    const createdAt = new Date("2026-01-02T03:04:05.000Z");
    await prisma.pageBlock.create({
      data: {
        id: "restore_parent", pageId: page.id, type: "toggle", content: {}, props: {}, position: 1,
        createdById: ctx.userId, createdAt,
      },
    });
    await prisma.pageBlock.create({
      data: {
        id: "restore_child", pageId: page.id, parentBlockId: "restore_parent", type: "paragraph",
        content: { text: "kept" }, props: {}, position: 2, createdById: ctx.userId, updatedById: ctx.userId, createdAt,
      },
    });
    const original = await pageAdapter.serialize(prisma, page.id);
    // The saved order puts the child first: creation order inside the writer must not matter.
    original!.blocks.reverse();
    await prisma.pageBlock.deleteMany({ where: { pageId: page.id } });
    const before = await versionOf(page.id);

    await prisma.$transaction((tx) => pageAdapter.apply(tx, page.id, original!));

    const rows = await prisma.pageBlock.findMany({ where: { pageId: page.id } });
    const child = rows.find((r) => r.id === "restore_child")!;
    expect(rows.map((r) => r.id).sort()).toEqual(["restore_child", "restore_parent"]);
    expect(child.parentBlockId).toBe("restore_parent");
    expect(child.createdById).toBe(ctx.userId);
    expect(child.updatedById).toBe(ctx.userId);
    expect(child.createdAt.toISOString()).toBe(createdAt.toISOString());
    expect(child.plainText).toBe("kept");
    expect(await versionOf(page.id)).toBe(before + 1);
  });

  it("restores content the package does not recognise as it was saved", async () => {
    const { ctx, newPage } = await world();
    const page = await newPage();
    await prisma.pageBlock.create({
      data: { id: "odd_block", pageId: page.id, type: "paragraph", content: { weird: 1 }, props: {}, position: 1, createdById: ctx.userId },
    });
    const original = await pageAdapter.serialize(prisma, page.id);
    await prisma.$transaction((tx) => pageAdapter.apply(tx, page.id, original!));
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: "odd_block" } });
    expect(row.content).toEqual({ weird: 1 });
  });
});

describe("templates", () => {
  async function template(blocks: unknown[], workspaceId: string, authorId: string) {
    const t = await prisma.pageTemplate.create({
      data: { workspaceId, name: "T", authorId, status: "published", currentVersion: 1, tags: [] },
    });
    const v = await prisma.pageTemplateVersion.create({
      data: {
        templateId: t.id, version: 1, blocks: blocks as Prisma.InputJsonValue,
        variables: [] as Prisma.InputJsonValue, actions: [] as Prisma.InputJsonValue, conditions: [] as Prisma.InputJsonValue,
      },
    });
    return { t, v };
  }

  it("instantiate stores canonical rows, plainText, and bumps the new page once", async () => {
    const { w, ctx } = await world();
    const { t } = await template(
      [
        { type: "paragraph", content: { text: "Hello" } },
        { type: "paragraph", content: { weird: 1 } },
      ],
      ctx.workspaceId,
      ctx.userId,
    );
    const out = ok(await instantiateTemplate(prisma, t.id, w.a.owner.id, { variableValues: {}, workspaceId: ctx.workspaceId }));
    const rows = await prisma.pageBlock.findMany({ where: { pageId: out.page.id }, orderBy: { position: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.content).toEqual(para("Hello"));
    expect(rows[0]!.plainText).toBe("Hello");
    // A template block the package does not recognise is copied as stored, not refused.
    expect(rows[1]!.content).toEqual({ weird: 1 });
    expect(await versionOf(out.page.id)).toBe(1);
  });

  it("applyUpgrade appends the new template blocks at the end and bumps once", async () => {
    const { w, ctx } = await world();
    const { t } = await template([{ type: "paragraph", content: { text: "one" } }], ctx.workspaceId, ctx.userId);
    const out = ok(await instantiateTemplate(prisma, t.id, w.a.owner.id, { variableValues: {}, workspaceId: ctx.workspaceId }));
    await prisma.pageTemplateVersion.create({
      data: {
        templateId: t.id, version: 2,
        blocks: [
          { type: "paragraph", content: { text: "one" } },
          { type: "paragraph", content: { text: "two" } },
        ] as Prisma.InputJsonValue,
        variables: [] as Prisma.InputJsonValue, actions: [] as Prisma.InputJsonValue, conditions: [] as Prisma.InputJsonValue,
      },
    });
    await prisma.templateInstance.update({ where: { pageId: out.page.id }, data: { upgradeStatus: "upgrade_available" } });
    const before = await versionOf(out.page.id);

    const res = ok(await applyUpgrade(prisma, out.page.id, ctx.userId));
    expect(res.added).toBe(1);
    const rows = await prisma.pageBlock.findMany({ where: { pageId: out.page.id }, orderBy: { position: "asc" } });
    expect(rows.map((r) => r.plainText)).toEqual(["one", "two"]);
    expect(rows[1]!.position).toBe(rows[0]!.position + 1);
    expect(await versionOf(out.page.id)).toBe(before + 1);
  });

  it("the bind_embeds action changes the props of the embed and bumps the page once", async () => {
    const { ctx, newPage } = await world();
    const page = await newPage();
    const embed = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "embed", content: {}, props: { sourceType: "base_table", keep: "me" }, position: 1, createdById: ctx.userId },
    });
    const before = await versionOf(page.id);
    await prisma.$transaction((tx) =>
      executeTemplateActions(
        tx,
        [
          { type: "create_routine", config: { name: "R", frequency: "daily", tasks: [] }, order: 1, outputKey: "r1" },
          { type: "bind_embeds", config: { bindings: [{ blockPosition: 1, sourceKey: "r1", sourceType: "routine" }] }, order: 2 },
        ],
        {},
        ctx.userId,
        ctx.workspaceId,
        page.id,
      ),
    );
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: embed.id } });
    const props = row.props as Record<string, unknown>;
    expect(props["sourceType"]).toBe("routine");
    expect(props["keep"]).toBe("me");
    expect(typeof props["sourceId"]).toBe("string");
    expect(await versionOf(page.id)).toBe(before + 1);
  });
});

describe("bind_embeds takes the page lock before it reads the embed's props", () => {
  it("keeps a props change committed by a writer that held the lock (3 rounds, two real transactions)", async () => {
    for (let round = 0; round < 3; round++) {
      const { ctx, newPage } = await world();
      const page = await newPage();
      const embed = await prisma.pageBlock.create({
        data: { pageId: page.id, type: "embed", content: {}, props: { sourceType: "base_table", keep: "old" }, position: 1, createdById: ctx.userId },
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let held!: () => void;
      const heldP = new Promise<void>((resolve) => (held = resolve));
      const writer = prisma.$transaction(async (tx) => {
        await updateBlockRaw(tx, embed.id, { props: { sourceType: "base_table", keep: "new" } });
        held();
        await gate;
      });
      await heldP;
      const binding = prisma.$transaction((tx) =>
        executeTemplateActions(
          tx,
          [
            { type: "create_routine", config: { name: "R", frequency: "daily", tasks: [] }, order: 1, outputKey: "r1" },
            { type: "bind_embeds", config: { bindings: [{ blockPosition: 1, sourceKey: "r1", sourceType: "routine" }] }, order: 2 },
          ],
          {},
          ctx.userId,
          ctx.workspaceId,
          page.id,
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 600));
      release();
      await Promise.all([writer, binding]);
      const props = (await prisma.pageBlock.findUniqueOrThrow({ where: { id: embed.id } })).props as Record<string, unknown>;
      expect(props["keep"]).toBe("new");
      expect(props["sourceType"]).toBe("routine");
      expect(typeof props["sourceId"]).toBe("string");
    }
  });
});

describe("page sync", () => {
  it("insertSyncRef copies the canonical block to the host page and bumps the host once", async () => {
    const { ctx, newPage } = await world();
    const canonicalPage = await newPage("Canonical");
    const hostPage = await newPage("Host");
    const canonical = await prisma.pageBlock.create({
      data: { pageId: canonicalPage.id, type: "paragraph", content: { text: "synced text" }, props: {}, position: 1, createdById: ctx.userId },
    });
    const res = ok(await insertSyncRef(prisma, { hostPageId: hostPage.id, canonicalBlockId: canonical.id, userId: ctx.userId }));
    const host = await prisma.pageBlock.findUniqueOrThrow({ where: { id: res.hostBlockId } });
    expect(host.pageId).toBe(hostPage.id);
    expect(host.content).toEqual(para("synced text"));
    expect(host.plainText).toBe("synced text");
    expect(host.props).toEqual({ _syncedFrom: canonical.id });
    expect(host.createdById).toBe(ctx.userId);
    expect(await versionOf(hostPage.id)).toBe(1);
    expect(await versionOf(canonicalPage.id)).toBe(0);
  });

  it("updateCanonical updates the canonical block and every host, each page bumped once", async () => {
    const { ctx, newPage } = await world();
    const canonicalPage = await newPage("Canonical");
    const hostA = await newPage("Host A");
    const hostB = await newPage("Host B");
    const canonical = await prisma.pageBlock.create({
      data: { pageId: canonicalPage.id, type: "paragraph", content: { text: "v1" }, props: {}, position: 1, createdById: ctx.userId },
    });
    const a = ok(await insertSyncRef(prisma, { hostPageId: hostA.id, canonicalBlockId: canonical.id, userId: ctx.userId }));
    const b = ok(await insertSyncRef(prisma, { hostPageId: hostB.id, canonicalBlockId: canonical.id, userId: ctx.userId }));
    const before = {
      canonical: await versionOf(canonicalPage.id),
      a: await versionOf(hostA.id),
      b: await versionOf(hostB.id),
    };

    const res = ok(await updateCanonical(prisma, canonical.id, { text: "v2" }, { tone: "calm" }, ctx.userId));
    expect(res.hostPageIds.sort()).toEqual([hostA.id, hostB.id].sort());

    for (const id of [canonical.id, a.hostBlockId, b.hostBlockId]) {
      const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id } });
      expect(row.content).toEqual(para("v2"));
      expect(row.plainText).toBe("v2");
    }
    const host = await prisma.pageBlock.findUniqueOrThrow({ where: { id: a.hostBlockId } });
    expect(host.props).toEqual({ tone: "calm", _syncedFrom: canonical.id });
    expect(await versionOf(canonicalPage.id)).toBe(before.canonical + 1);
    expect(await versionOf(hostA.id)).toBe(before.a + 1);
    expect(await versionOf(hostB.id)).toBe(before.b + 1);
  });
});

describe("whiteboards and diagram embeds", () => {
  it("creating a whiteboard in a page makes the home block with the final props and bumps once", async () => {
    const { ctx, newPage } = await world();
    const page = await newPage();
    const res = await createWhiteboardInPage(prisma, ctx, { pageId: page.id, title: "Board" });
    if (!res.ok) throw new Error(res.error.message);
    const { block, whiteboard } = res.data;
    expect(block.props).toEqual({ whiteboardId: whiteboard.id });
    expect(block.type).toBe("whiteboard");
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: block.id } });
    expect(row.createdById).toBe(ctx.userId);
    // Made by the block service like any new block (C2 of phase 7): no editor yet, live or not.
    expect(row.updatedById).toBeNull();
    expect(row.props).toEqual({ whiteboardId: whiteboard.id });
    expect(await versionOf(page.id)).toBe(1);
  });

  it("promoting to the library deletes the home block, moving it back creates one, each bumping once", async () => {
    const { ctx, newPage } = await world();
    const page = await newPage();
    const created = await createWhiteboardInPage(prisma, ctx, { pageId: page.id, title: "Board" });
    if (!created.ok) throw new Error(created.error.message);
    const wbId = created.data.whiteboard.id;
    expect(await versionOf(page.id)).toBe(1);

    const promoted = await promoteWhiteboardToLibrary(prisma, ctx, wbId);
    if (!promoted.ok) throw new Error(promoted.error.message);
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(0);
    expect(await versionOf(page.id)).toBe(2);

    const moved = await moveWhiteboardToPage(prisma, ctx, wbId, { pageId: page.id });
    if (!moved.ok) throw new Error(moved.error.message);
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: moved.data.block.id } });
    expect(row.props).toEqual({ whiteboardId: wbId });
    expect(await versionOf(page.id)).toBe(3);
  });

  it("an embed block is created and deleted through the service, each bumping once", async () => {
    const { ctx, newPage } = await world();
    const page = await newPage();
    const source = await newPage();
    const board = await createWhiteboardInPage(prisma, ctx, { pageId: source.id, title: "Board" });
    if (!board.ok) throw new Error(board.error.message);
    const promoted = await promoteWhiteboardToLibrary(prisma, ctx, board.data.whiteboard.id);
    if (!promoted.ok) throw new Error(promoted.error.message);

    const created = await createWhiteboardEmbedBlock(prisma, ctx, page.id, board.data.whiteboard.id);
    if (!created.ok) throw new Error(created.error.message);
    expect(created.data.block.type).toBe("whiteboard_embed");
    expect(created.data.block.props).toEqual({ whiteboardId: board.data.whiteboard.id });
    expect(await versionOf(page.id)).toBe(1);

    const deleted = await deleteWhiteboardEmbedBlock(prisma, ctx, page.id, created.data.block.id);
    if (!deleted.ok) throw new Error(deleted.error.message);
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(0);
    expect(await versionOf(page.id)).toBe(2);
  });
});

describe("copy paths keep the stored direction (auto, ltr and rtl)", () => {
  const DIRS = ["auto", "ltr", "rtl"] as const;

  async function sourcePage(ctx: { userId: string; workspaceId: string }) {
    const page = await prisma.page.create({ data: { workspaceId: ctx.workspaceId, title: "Src", ownerId: ctx.userId } });
    for (const [i, dir] of DIRS.entries()) {
      await prisma.pageBlock.create({
        data: {
          pageId: page.id, type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "مرحبا" }] },
          props: {}, position: i + 1, direction: dir, createdById: ctx.userId,
        },
      });
    }
    return page;
  }
  const directions = async (pageId: string) =>
    (await prisma.pageBlock.findMany({ where: { pageId }, orderBy: { position: "asc" } })).map((r) => r.direction);

  it("duplicatePage", async () => {
    const { ctx } = await world();
    const src = await sourcePage(ctx);
    const copy = ok(await duplicatePage(prisma, src.id, ctx.userId));
    expect(await directions(copy.id)).toEqual([...DIRS]);
  });

  it("snapshot restore", async () => {
    const { ctx } = await world();
    const src = await sourcePage(ctx);
    const saved = await pageAdapter.serialize(prisma, src.id);
    await prisma.$transaction((tx) => pageAdapter.apply(tx, src.id, saved!));
    expect(await directions(src.id)).toEqual([...DIRS]);
  });

  it("workspace cloner, with content", async () => {
    const { w, ctx } = await world();
    const src = await sourcePage(ctx);
    const registry = new Map<string, string>();
    const req = {
      sourceWorkspaceId: ctx.workspaceId, targetCompanyId: w.b.company.id, actorId: ctx.userId, newName: "Copy",
      entities: { pages: "with_content" },
    } as unknown as DuplicateRequest;
    await prisma.$transaction((tx) =>
      pagesCloner.create(tx, req, registry, w.b.workspace.id, { skippedMembers: [], droppedLinks: [] }),
    );
    expect(await directions(registry.get(src.id)!)).toEqual([...DIRS]);
  });

  it("template instantiate and upgrade store 'auto', as before, whatever the text and the template's own direction", async () => {
    const { w, ctx } = await world();
    const blocks = [
      { type: "paragraph", content: { text: "مرحبا" } },
      { type: "paragraph", content: { text: "مرحبا" }, direction: "auto" },
      { type: "paragraph", content: { text: "Hello" }, direction: "rtl" },
      { type: "paragraph", content: { text: "مرحبا" }, direction: "ltr" },
    ];
    const t = await prisma.pageTemplate.create({
      data: { workspaceId: ctx.workspaceId, name: "T", authorId: ctx.userId, status: "published", currentVersion: 1, tags: [] },
    });
    const mk = (version: number, list: unknown[]) =>
      prisma.pageTemplateVersion.create({
        data: {
          templateId: t.id, version, blocks: list as Prisma.InputJsonValue,
          variables: [] as Prisma.InputJsonValue, actions: [] as Prisma.InputJsonValue, conditions: [] as Prisma.InputJsonValue,
        },
      });
    await mk(1, blocks.slice(0, 2));
    const out = ok(await instantiateTemplate(prisma, t.id, w.a.owner.id, { variableValues: {}, workspaceId: ctx.workspaceId }));
    expect(await directions(out.page.id)).toEqual(["auto", "auto"]);

    await mk(2, blocks);
    await prisma.templateInstance.update({ where: { pageId: out.page.id }, data: { upgradeStatus: "upgrade_available" } });
    ok(await applyUpgrade(prisma, out.page.id, ctx.userId));
    expect(await directions(out.page.id)).toEqual(["auto", "auto", "auto", "auto"]);
  });
});
