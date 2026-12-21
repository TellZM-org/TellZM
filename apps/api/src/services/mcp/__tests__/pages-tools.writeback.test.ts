import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Redis } from "ioredis";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { prisma } from "../../../__tests__/setup.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";
import * as snapshots from "../../entity-snapshot/entity-snapshot.service.js";
import { BLOCK_LOAD_ORDER } from "../../page/block-order.js";
import { __resetLiveRegistryForTests, acquireLiveDoc, applyClientUpdate, projectNow, setLiveDeps, type LiveDoc } from "../../page/live/registry.js";
import { ClientDoc, ManualTime, makeDeps, testRedis } from "../../page/live/__tests__/live-test-kit.js";
import * as Y from "yjs";

/**
 * Spec 079, T018 (R-B7, R-B15): the assistant's write-back guard. A block that
 * cannot be written as one `{text}` without losing content (here a paragraph
 * holding a user mention) is read with `contentFormat: "rich"`; writing `{text}`
 * over it is refused with an error that names `replace: true`, and with
 * `replace: true` the block is replaced by the text.
 */

const { hasCapabilityMock } = vi.hoisted(() => ({
  hasCapabilityMock: vi.fn(async (): Promise<boolean> => true),
}));

vi.mock("../../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../edition/entitlements.js")>();
  return {
    ...actual,
    getMcpLimits: vi.fn(async () => ({
      allowMcpConnections: true,
      maxMcpConnections: 5,
      mcpRateLimitPerMinute: 600,
      mcpAllowWriteScopes: true,
    })),
  };
});
vi.mock("../../permission-resolver.service.js", () => ({ hasCapability: hasCapabilityMock }));
vi.mock("../audit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../audit.js")>();
  return { ...actual, recordInvocation: vi.fn(async () => {}) };
});
vi.mock("../../entity-snapshot/mcp-versioned-tools.js", () => ({
  maybeSnapshotAfterMcpTool: vi.fn(async () => {}),
}));
vi.mock("../../entity-snapshot/entity-snapshot.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../entity-snapshot/entity-snapshot.service.js")>();
  return { ...actual, recordSnapshot: vi.fn(async () => {}) };
});

type ToolRes = { isError?: boolean; content: Array<{ type: string; text?: string }>; code?: string };
const textOf = (res: ToolRes): string => res.content.find((c) => c.type === "text")?.text ?? "";

const sfx = () => Math.random().toString(36).slice(2, 9);

/** A paragraph "Ask <mention of a user> today": {text} cannot carry the mention (its id has a dot). */
const MENTION_PARAGRAPH = {
  type: "paragraph",
  content: [
    { type: "text", text: "Ask " },
    { type: "mention", attrs: { kind: "user", id: "user.with.dot", label: "Dana" } },
    { type: "text", text: " today" },
  ],
};

async function seed() {
  const s = sfx();
  const user = await prisma.user.create({ data: { clerkId: `c_${s}`, email: `u${s}@local`, name: "U", updatedAt: new Date() } });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${s}` } });
  const ws = await prisma.workspace.create({ data: { name: "WS", slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER" } });
  const page = await prisma.page.create({ data: { workspaceId: ws.id, title: "P", ownerId: user.id } });
  const rich = await prisma.pageBlock.create({
    data: { pageId: page.id, type: "paragraph", content: MENTION_PARAGRAPH, props: {}, position: 0, direction: "auto", plainText: "Ask @Dana today", createdById: user.id },
  });
  const plain = await prisma.pageBlock.create({
    data: { pageId: page.id, type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "plain" }] }, props: {}, position: 1, direction: "auto", plainText: "plain", createdById: user.id },
  });
  return { user, ws, page, rich, plain };
}

async function connect(userId: string, workspaceId: string): Promise<Client> {
  const conn: ResolvedConnection = {
    id: `conn_${workspaceId}`,
    userId,
    workspaceId,
    oauthClientId: "client_1",
    scopes: ["pages.read", "pages.write"],
    workspacePolicyMode: null,
    workspacePolicyIds: [],
    createdAt: new Date(),
    accessTokenExpiresAt: new Date(Date.now() + 3600_000),
    revokedAt: null,
    accessTokenHash: "h",
    refreshTokenHash: "r",
    refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
    lastUsedAt: null,
    label: null,
    resourceFilter: null,
    revokedTools: [],
    toolProfile: null,
    oauthClient: { vendor: "anthropic", name: "Claude" },
  };
  const server = await buildMcpServer(conn, { prisma });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

const call = async (c: Client, name: string, args: Record<string, unknown>): Promise<ToolRes> => {
  const res = await c.callTool({ name, arguments: args });
  const content = Array.isArray(res["content"]) ? (res["content"] as ToolRes["content"]) : [];
  const meta = res["_meta"] as { error?: { code?: string } } | undefined;
  return { isError: res["isError"] === true, content, code: meta?.error?.code };
};

beforeEach(() => hasCapabilityMock.mockResolvedValue(true));

describe("update_block: the write-back guard", () => {
  it("a block holding a mention {text} cannot carry is read with contentFormat rich", async () => {
    const { user, ws, page, rich } = await seed();
    const client = await connect(user.id, ws.id);
    const res = await call(client, "get_page_blocks", { pageId: page.id });
    expect(res.isError, textOf(res)).toBe(false);
    const blocks = (JSON.parse(textOf(res)) as { blocks: Array<{ id: string; contentFormat?: string }> }).blocks;
    expect(blocks.find((b) => b.id === rich.id)?.contentFormat).toBe("rich");
  });

  it("{text} over that block is refused with an error naming replace: true, and nothing is written", async () => {
    const { user, ws, page, rich } = await seed();
    const client = await connect(user.id, ws.id);
    const before = await prisma.pageBlock.findUniqueOrThrow({ where: { id: rich.id } });
    const version = (await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion;

    const res = await call(client, "update_block", { pageId: page.id, blockId: rich.id, content: { text: "Ask Dana today" } });

    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("replace: true");
    expect(await prisma.pageBlock.findUniqueOrThrow({ where: { id: rich.id } })).toEqual(before);
    expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion).toBe(version);
  });

  it("update_block_by_index refuses the same write the same way", async () => {
    const { user, ws, page, rich } = await seed();
    const client = await connect(user.id, ws.id);
    const before = await prisma.pageBlock.findUniqueOrThrow({ where: { id: rich.id } });
    const res = await call(client, "update_block_by_index", { pageId: page.id, index: 0, content: "Ask Dana today" });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("replace: true");
    expect(await prisma.pageBlock.findUniqueOrThrow({ where: { id: rich.id } })).toEqual(before);
  });

  it("with replace: true the block is replaced by the text", async () => {
    const { user, ws, page, rich } = await seed();
    const client = await connect(user.id, ws.id);
    const res = await call(client, "update_block", { pageId: page.id, blockId: rich.id, content: { text: "Ask Dana today" }, replace: true });
    expect(res.isError, textOf(res)).toBe(false);
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: rich.id } });
    expect(row.plainText).toBe("Ask Dana today");
    expect(JSON.stringify(row.content)).not.toContain("mention");
  });

  it("the rich form is written without replace: true, and {text} over a block that is one text needs no flag", async () => {
    const { user, ws, page, rich, plain } = await seed();
    const client = await connect(user.id, ws.id);
    const richForm = { ...MENTION_PARAGRAPH, content: [...MENTION_PARAGRAPH.content, { type: "text", text: "!" }] };
    const a = await call(client, "update_block", { pageId: page.id, blockId: rich.id, content: richForm });
    expect(a.isError, textOf(a)).toBe(false);
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: rich.id } })).plainText).toBe("Ask @Dana today!");

    const b = await call(client, "update_block", { pageId: page.id, blockId: plain.id, content: { text: "still **plain**" } });
    expect(b.isError, textOf(b)).toBe(false);
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: plain.id } })).plainText).toBe("still plain");
  });
});

describe("fix round 1: the guard covers a type change and the live path; errors keep their code (m5, I1)", () => {
  let redis: Redis | null = null;
  afterEach(async () => {
    vi.restoreAllMocks();
    __resetLiveRegistryForTests();
    if (redis) await redis.quit();
    redis = null;
  });

  /** The page's live document of this process, one socket on it. */
  async function openLive(pageId: string, overrides: Parameters<typeof makeDeps>[2] = {}): Promise<{ live: LiveDoc; deps: ReturnType<typeof makeDeps>["deps"] }> {
    redis = testRedis();
    const kit = makeDeps(redis, new ManualTime(), overrides);
    setLiveDeps(kit.deps);
    const acquired = await acquireLiveDoc(kit.deps, pageId);
    if (!("live" in acquired)) throw new Error("expected to own the page");
    acquired.live.sockets.add("socket-1");
    return { live: acquired.live, deps: kit.deps };
  }

  it("{text} with a new type over that block is refused too, as a validation error", async () => {
    const { user, ws, page, rich } = await seed();
    const client = await connect(user.id, ws.id);
    const before = await prisma.pageBlock.findUniqueOrThrow({ where: { id: rich.id } });
    const res = await call(client, "update_block", { pageId: page.id, blockId: rich.id, type: "heading", content: { text: "Ask Dana today" } });
    expect(res.isError).toBe(true);
    expect(res.code).toBe("VALIDATION");
    expect(textOf(res)).toContain("replace: true");
    expect(await prisma.pageBlock.findUniqueOrThrow({ where: { id: rich.id } })).toEqual(before);
  });

  it("on the live path: {text} is refused (also with a new type, also by index) and the document keeps the mention", async () => {
    const { user, ws, page, rich } = await seed();
    const { live } = await openLive(page.id);
    const client = await connect(user.id, ws.id);
    for (const [tool, args] of [
      ["update_block", { blockId: rich.id, content: { text: "Ask Dana today" } }],
      ["update_block", { blockId: rich.id, type: "heading", content: { text: "Ask Dana today" } }],
      ["update_block_by_index", { index: 0, content: "Ask Dana today" }],
    ] as const) {
      const res = await call(client, tool, { pageId: page.id, ...args });
      expect(res.isError, tool).toBe(true);
      expect(res.code, tool).toBe("VALIDATION");
    }
    expect(JSON.stringify(live.ydoc.getXmlFragment("default").toJSON())).toContain("Dana");
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: rich.id } })).plainText).toBe("Ask @Dana today");
    const ok = await call(client, "update_block", { pageId: page.id, blockId: rich.id, type: "heading", content: { text: "Ask Dana today" }, replace: true });
    expect(ok.isError, textOf(ok)).toBe(false);
  });

  it("the version recorded before an assistant replaces, moves or deletes a block on an open page has source MCP (m4)", async () => {
    const { user, ws, page, rich, plain } = await seed();
    await openLive(page.id);
    const client = await connect(user.id, ws.id);
    const recorded = vi.mocked(snapshots.recordSnapshot);
    for (const [tool, args] of [
      ["update_block", { blockId: plain.id, content: { text: "new" } }],
      ["update_block_by_index", { index: 1, content: "newer" }],
      ["move_block", { fromIndex: 0, toIndex: 1 }],
      ["swap_blocks", { indexA: 0, indexB: 1 }],
      ["reorder_blocks", { blockIds: "reversed" }],
      ["delete_block_by_index", { index: 0 }],
      ["delete_block", { blockId: rich.id }],
    ] as const) {
      recorded.mockClear();
      const current = (await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: BLOCK_LOAD_ORDER, select: { id: true } })).map((r) => r.id);
      const given = "blockIds" in args ? { blockIds: [...current].reverse() } : args;
      const res = await call(client, tool, { pageId: page.id, ...given });
      expect(res.isError, `${tool}: ${textOf(res)}`).toBe(false);
      const forced = recorded.mock.calls.map(([, input]) => input).filter((input) => input.force === true && input.entityId === page.id);
      expect(forced.length, tool).toBeGreaterThan(0);
      expect(forced.map((input) => input.source), tool).toEqual(forced.map(() => "MCP"));
    }
  });

  it("clone_block on an open page copies what people typed, not the older stored row (m6)", async () => {
    const { user, ws, page, plain } = await seed();
    const { live, deps } = await openLive(page.id);
    const client = new ClientDoc(Y.encodeStateAsUpdate(live.ydoc));
    await applyClientUpdate(deps, live, client.type(plain.id, " typed"), user.id);
    const stored = (await prisma.pageBlock.findUniqueOrThrow({ where: { id: plain.id } })).plainText;
    expect(stored).not.toContain("typed");

    const mcp = await connect(user.id, ws.id);
    const res = await call(mcp, "clone_block", { pageId: page.id, blockId: plain.id });
    expect(res.isError, textOf(res)).toBe(false);
    const { clonedBlockId } = JSON.parse(textOf(res)) as { clonedBlockId: string };
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: clonedBlockId } })).plainText).toBe(`${stored} typed`);
  });

  it("a write on the page that cannot be stored yet reaches the assistant as PAGE_WRITE_PENDING, not INTERNAL", async () => {
    const { user, ws, page, plain } = await seed();
    let applied = false;
    const { live, deps } = await openLive(page.id, {
      pendingWriteWaitMs: 300,
      emitToPage: (_pageId, event) => {
        if (event === "page:update") applied = true;
      },
    });
    const client = await connect(user.id, ws.id);
    const transaction = prisma.$transaction.bind(prisma);
    const failing = vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      if (applied) throw new Error("database down");
      return transaction(...args);
    });
    const res = await call(client, "update_block", { pageId: page.id, blockId: plain.id, content: { text: "later" } });
    expect(res.isError).toBe(true);
    expect(res.code).toBe("PAGE_WRITE_PENDING");
    expect(textOf(res)).toContain("do not send it again");
    failing.mockRestore();
    expect((await projectNow(deps, live)).status).toBe("ok");
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: plain.id } })).plainText).toBe("later");
  });
});

describe("one load order for every read (fix round 1, I2)", () => {
  it("tied positions: for each index, the block read by index is the block an index write changes; every read lists the same order", async () => {
    const { user, ws, page, rich, plain } = await seed();
    // A third block at the SAME position as the first, stored after it but older by createdAt (a row copied in
    // with its creation time, or an older row whose stored tuple moved): an order by position alone returns the
    // two in stored order, the load order (position, createdAt, id) the other way round.
    const tied = await prisma.pageBlock.create({
      data: {
        pageId: page.id, type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "tied" }] }, props: {},
        position: 0, direction: "auto", plainText: "tied", createdById: user.id, createdAt: new Date(rich.createdAt.getTime() - 60_000),
      },
    });
    const loadOrder = [tied.id, rich.id, plain.id];
    const positionOnly = await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: { position: "asc" }, select: { id: true } });
    expect(positionOnly.map((r) => r.id), "the fixture must make an order by position alone differ").not.toEqual(loadOrder);
    const client = await connect(user.id, ws.id);

    const listed = JSON.parse(textOf(await call(client, "get_page_blocks", { pageId: page.id }))) as { blocks: Array<{ id: string }> };
    expect(listed.blocks.map((b) => b.id)).toEqual(loadOrder);
    const viaPage = JSON.parse(textOf(await call(client, "get_page", { pageId: page.id }))) as { blocks?: Array<{ id: string }> };
    expect(viaPage.blocks?.map((b) => b.id)).toEqual(loadOrder);

    for (let index = 0; index < loadOrder.length; index++) {
      const read = JSON.parse(textOf(await call(client, "get_block_by_index", { pageId: page.id, index }))) as { id?: string; block?: { id: string } };
      const readId = read.block?.id ?? read.id;
      expect(readId, `index ${index}`).toBe(loadOrder[index]);
      const res = await call(client, "update_block_by_index", { pageId: page.id, index, content: { text: `changed ${index}` }, replace: true });
      expect(res.isError, textOf(res)).toBe(false);
      expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: readId! } })).plainText, `index ${index}`).toBe(`changed ${index}`);
    }
  });
});
