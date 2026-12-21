import { describe, it, expect, vi, beforeEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { prisma } from "../../../__tests__/setup.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";

/**
 * Spec 079, task 7: the assistant page tools that used to write PageBlock rows
 * themselves (clone_block, create_progress_block, create_guidance_block,
 * create_scorecard_block, create_gate_block, embed_routine) go through the block
 * service: canonical rows, plainText, one contentVersion bump per call, and the
 * result each tool returned before. Tools that take content answer the tool's
 * VALIDATION error for content a block cannot hold.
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

type ToolRes = {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
  _meta?: { error?: { code?: string; message?: string } };
};
const asJson = (res: ToolRes) => JSON.parse(res.content.find((c) => c.type === "text")?.text ?? "{}") as Record<string, unknown>;

const sfx = () => Math.random().toString(36).slice(2, 9);

async function seed() {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `c_${s}`, email: `u${s}@local`, name: "U", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${s}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER" } });
  const page = await prisma.page.create({ data: { workspaceId: ws.id, title: "P", ownerId: user.id } });
  return { user, ws, page };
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

const call = async (c: Client, name: string, args: Record<string, unknown>): Promise<ToolRes> =>
  (await c.callTool({ name, arguments: args })) as unknown as ToolRes;

const versionOf = async (pageId: string) => (await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).contentVersion;

beforeEach(() => hasCapabilityMock.mockResolvedValue(true));

describe("assistant block tools write through the block service", () => {
  it("create_progress_block / guidance / scorecard / gate / embed_routine each store a row, fill plainText and bump once", async () => {
    const { user, ws, page } = await seed();
    const client = await connect(user.id, ws.id);
    const cases: Array<[string, Record<string, unknown>, string, string | null]> = [
      ["create_progress_block", { pageId: page.id, phases: [{ label: "Planning", status: "active" }] }, "progress", "Planning"],
      ["create_guidance_block", { pageId: page.id, recipe: "Boil the water" }, "guidance", "Boil the water"],
      ["create_scorecard_block", { pageId: page.id, title: "Quality", items: [{ label: "Speed", maxScore: 5 }] }, "scorecard", "Speed"],
      ["create_gate_block", { pageId: page.id, title: "Launch", items: [{ label: "Signed off" }] }, "gate", "Signed off"],
      ["embed_routine", { pageId: page.id, routineId: "routine_x" }, "embed", null],
    ];
    let expected = 0;
    for (const [tool, args, type, text] of cases) {
      const res = await call(client, tool, args);
      expect(res.isError, `${tool}: ${JSON.stringify(res)}`).toBeFalsy();
      const { blockId } = asJson(res) as { blockId: string };
      const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: blockId } });
      expect(row.type).toBe(type);
      expect(row.pageId).toBe(page.id);
      expect(row.createdById).toBe(user.id);
      // Appended after the page's last block, read under the page lock (R-D9); it was the constant 9999.
      expect(row.position).toBe(expected + 1);
      if (text) expect(row.plainText).toContain(text);
      expected += 1;
      expect(await versionOf(page.id)).toBe(expected);
    }
  });

  it("create_gate_block keeps its content shape and places the block after afterBlockId", async () => {
    const { user, ws, page } = await seed();
    const anchor = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: {}, props: {}, position: 4, createdById: user.id },
    });
    const client = await connect(user.id, ws.id);
    const res = await call(client, "create_gate_block", {
      pageId: page.id, title: "G", items: [{ label: "a" }, { label: "b", checked: true, mandatory: false }], afterBlockId: anchor.id,
    });
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: (asJson(res) as { blockId: string }).blockId } });
    // Right after the anchor, resolved under the page lock (R-D9): one past it when nothing follows (was anchor + 0.5).
    expect(row.position).toBe(5);
    expect(row.content).toEqual({
      title: "G",
      items: [
        { label: "a", checked: false, mandatory: true },
        { label: "b", checked: true, mandatory: false },
      ],
    });
  });

  it("clone_block copies the block next to the original and returns clonedBlockId, type and position", async () => {
    const { user, ws, page } = await seed();
    const original = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: { text: "Clone me" }, props: {}, position: 2, direction: "ltr", createdById: user.id },
    });
    const odd = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: { weird: 1 }, props: {}, position: 6, createdById: user.id },
    });
    const client = await connect(user.id, ws.id);

    const res = await call(client, "clone_block", { pageId: page.id, blockId: original.id });
    const out = asJson(res) as { clonedBlockId: string; type: string; position: number };
    expect(out.type).toBe("paragraph");
    // Right after the original, resolved under the page lock (R-D9): one past it, the next row being 4 further on (was + 0.5).
    expect(out.position).toBe(3);
    const clone = await prisma.pageBlock.findUniqueOrThrow({ where: { id: out.clonedBlockId } });
    expect(clone.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "Clone me" }] });
    expect(clone.plainText).toBe("Clone me");
    expect(clone.direction).toBe("ltr");
    expect(await versionOf(page.id)).toBe(1);

    // A copy of a stored row is never refused for content the package does not recognise.
    const res2 = await call(client, "clone_block", { pageId: page.id, blockId: odd.id });
    expect(res2.isError).toBeFalsy();
    const clone2 = await prisma.pageBlock.findUniqueOrThrow({ where: { id: (asJson(res2) as { clonedBlockId: string }).clonedBlockId } });
    expect(clone2.content).toEqual({ weird: 1 });
  });

  it("append_blocks with string content stores canonical rows; content a block cannot hold is a VALIDATION error", async () => {
    const { user, ws, page } = await seed();
    const client = await connect(user.id, ws.id);

    const good = await call(client, "append_blocks", { pageId: page.id, blocks: [{ type: "paragraph", content: "Hello" }] });
    expect(good.isError).toBeFalsy();
    const row = await prisma.pageBlock.findFirstOrThrow({ where: { pageId: page.id } });
    expect(row.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "Hello" }] });
    expect(row.plainText).toBe("Hello");

    const before = await versionOf(page.id);
    const bad = await call(client, "append_blocks", { pageId: page.id, blocks: [{ type: "paragraph", content: { weird: 1 } }] });
    expect(bad.isError).toBe(true);
    expect(bad._meta?.error?.code).toBe("VALIDATION");
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(1);
    expect(await versionOf(page.id)).toBe(before);
  });

  it("T076 C1: append_blocks and update_block refuse text or rows over 256 KB at once, unread, and write nothing", async () => {
    const { user, ws, page } = await seed();
    const client = await connect(user.id, ws.id);
    const good = await call(client, "append_blocks", { pageId: page.id, blocks: [{ type: "paragraph", content: "Hello" }] });
    const blockId = ((asJson(good) as { blocks: Array<{ id: string }> }).blocks[0]!).id;
    const before = await versionOf(page.id);

    const text = "*a* _b_ **c** `d` [x](http://e.f) ".repeat(20000);
    const rows = Array.from({ length: 4000 }, (_, r) => Array.from({ length: 10 }, (_, c) => `c${r}_${c}`));
    const cases: Array<[string, Record<string, unknown>]> = [
      ["append_blocks", { pageId: page.id, blocks: [{ type: "paragraph", content: text }] }],
      ["append_blocks", { pageId: page.id, blocks: [{ type: "table", content: { rows } }] }],
      ["update_block", { pageId: page.id, blockId, content: { text } }],
    ];
    for (const [tool, args] of cases) {
      const start = performance.now();
      const res = await call(client, tool, args);
      expect(performance.now() - start, tool).toBeLessThan(3000);
      expect(res.isError, `${tool}: ${JSON.stringify(res).slice(0, 300)}`).toBe(true);
      expect(res._meta?.error?.code, `${tool}: ${JSON.stringify(res).slice(0, 400)}`).toBe("VALIDATION");
      expect(res._meta?.error?.message).toMatch(/too large/);
    }
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(1);
    expect(await versionOf(page.id)).toBe(before);
  });
});

describe("assistant tools that write several blocks write all of them or none", () => {
  const bad = { type: "paragraph", content: { weird: 1 } };

  it("create_page: valid blocks are all created in one write; an invalid block creates neither the page nor any block", async () => {
    const { user, ws } = await seed();
    const client = await connect(user.id, ws.id);
    const pagesBefore = await prisma.page.count({ where: { workspaceId: ws.id } });

    const good = await call(client, "create_page", {
      title: "Good", blocks: [{ type: "paragraph", content: "one" }, { type: "heading", content: "two", props: { level: 2 } }],
    });
    expect(good.isError, JSON.stringify(good)).toBeFalsy();
    const created = asJson(good) as { id: string };
    const rows = await prisma.pageBlock.findMany({ where: { pageId: created.id }, orderBy: { position: "asc" } });
    expect(rows.map((r) => [r.position, r.plainText])).toEqual([[0, "one"], [1, "two"]]);
    expect(await versionOf(created.id)).toBe(1);

    const pagesMid = await prisma.page.count({ where: { workspaceId: ws.id } });
    expect(pagesMid).toBe(pagesBefore + 1);
    const res = await call(client, "create_page", {
      title: "Bad", blocks: [{ type: "paragraph", content: "fine" }, bad, { type: "paragraph", content: "fine too" }],
    });
    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("VALIDATION");
    expect(res._meta?.error?.message).toContain("index 1");
    expect(await prisma.page.count({ where: { workspaceId: ws.id } })).toBe(pagesMid);
  });

  it("append_blocks: an invalid third block of three writes nothing and names the index", async () => {
    const { user, ws, page } = await seed();
    const client = await connect(user.id, ws.id);
    const res = await call(client, "append_blocks", {
      pageId: page.id, blocks: [{ type: "paragraph", content: "a" }, { type: "paragraph", content: "b" }, bad],
    });
    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("VALIDATION");
    expect(res._meta?.error?.message).toContain("index 2");
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(0);
    expect(await versionOf(page.id)).toBe(0);

    const ok = await call(client, "append_blocks", {
      pageId: page.id, blocks: [{ type: "paragraph", content: "a" }, { type: "paragraph", content: "b" }],
    });
    expect(ok.isError).toBeFalsy();
    expect((asJson(ok) as { blocks: unknown[] }).blocks).toHaveLength(2);
    const rows = await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: { position: "asc" } });
    expect(rows.map((r) => r.plainText)).toEqual(["a", "b"]);
    expect(rows[1]!.position).toBe(rows[0]!.position + 1);
    expect(await versionOf(page.id)).toBe(1);
  });

  it("insert_blocks: an invalid block writes nothing; valid blocks land after the anchor in one write", async () => {
    const { user, ws, page } = await seed();
    const anchor = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: {}, props: {}, position: 4, createdById: user.id },
    });
    const client = await connect(user.id, ws.id);
    const res = await call(client, "insert_blocks", {
      pageId: page.id, afterBlockId: anchor.id, blocks: [{ type: "paragraph", content: "a" }, bad],
    });
    expect(res.isError).toBe(true);
    expect(res._meta?.error?.message).toContain("index 1");
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(1);
    expect(await versionOf(page.id)).toBe(0);

    const ok = await call(client, "insert_blocks", {
      pageId: page.id, afterBlockId: anchor.id, blocks: [{ type: "paragraph", content: "a" }, { type: "paragraph", content: "b" }],
    });
    expect(ok.isError).toBeFalsy();
    const rows = await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: { position: "asc" } });
    expect(rows.map((r) => [r.position, r.plainText])).toEqual([[4, ""], [5, "a"], [6, "b"]]);
    expect(await versionOf(page.id)).toBe(1);
  });

  it.each(["auto", "ltr", "rtl"])("clone_block keeps the stored direction %s; the five block tools store 'auto'", async (dir) => {
    const { user, ws, page } = await seed();
    const original = await prisma.pageBlock.create({
      data: {
        pageId: page.id, type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "مرحبا" }] },
        props: {}, position: 2, direction: dir, createdById: user.id,
      },
    });
    const client = await connect(user.id, ws.id);
    const res = await call(client, "clone_block", { pageId: page.id, blockId: original.id });
    const clone = await prisma.pageBlock.findUniqueOrThrow({ where: { id: (asJson(res) as { clonedBlockId: string }).clonedBlockId } });
    expect(clone.direction).toBe(dir);

    const g = await call(client, "create_guidance_block", { pageId: page.id, recipe: "مرحبا" });
    const guidance = await prisma.pageBlock.findUniqueOrThrow({ where: { id: (asJson(g) as { blockId: string }).blockId } });
    expect(guidance.direction).toBe("auto");
  });
});
