/**
 * Spec 079, T064 (US4): the assistant page tools keep their contracts.
 *
 * A page is built through the tools the way an agent builds one, then
 * converted by the conversion script (`convertPage`). The assistant must read
 * the same page after the conversion (same blocks, same ids, same order, `{text}`
 * for every text block, islands unchanged), and every index-addressed tool must
 * address the same block it addressed before. The index calls are then repeated
 * with a person's editor joined to the page through the real page room, holding
 * text the rows do not have yet: each call addresses the block the person sees,
 * keeps what they typed, and reaches their editor.
 *
 * Every tool is called through the MCP server the assistant endpoint builds
 * (`buildMcpServer`, in-memory transport), so argument validation and the
 * response shape are part of what is tested.
 *
 * Time: the live documents' timers never fire here (the projection the writes
 * wait for is run by the writes themselves), so the person's typing stays out of
 * the rows until a tool call stores it. Nothing waits on a wall clock: "the
 * editor received it" is checked after a `page:status` answer on the same
 * connection, which the server sends after the updates it emitted before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { Redis } from "ioredis";
import * as Y from "yjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { blockPlainText, docToBlocks, yDocToDoc } from "@axon/page-doc";
import { prisma } from "../../../__tests__/setup.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";
import socketPlugin from "../../../plugins/socket.plugin.js";
import { convertPage } from "../../../scripts/convert-page-blocks.js";
import { DROP_AFTER_MS, __resetLiveRegistryForTests } from "../../page/live/registry.js";
import { ClientDoc, browserId } from "../../page/live/__tests__/live-test-kit.js";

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


process.env["CLERK_SECRET_KEY"] ??= "sk_test_pages_tools_contract";

// ─── Seeds ───────────────────────────────────────────────────────────────────

const sfx = (): string => Math.random().toString(36).slice(2, 9);

async function seedWorkspace(label: string) {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${label}_${s}`, email: `${label}_${s}@local`, name: `Person ${label}`, updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: `Co ${label}`, slug: `co-${label}-${s}` } });
  const workspace = await prisma.workspace.create({
    data: { name: `WS ${label}`, slug: `ws-${label}-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" } });
  return { user, workspace };
}

// ─── The assistant ───────────────────────────────────────────────────────────

async function assistant(userId: string, workspaceId: string): Promise<Client> {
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
  const client = new Client({ name: "contract-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

type ToolRes = { isError: boolean; text: string; code?: string };

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<ToolRes> {
  const res = await c.callTool({ name, arguments: args });
  const content = Array.isArray(res["content"]) ? (res["content"] as Array<{ type: string; text?: string }>) : [];
  const meta = res["_meta"] as { error?: { code?: string } } | undefined;
  return { isError: res["isError"] === true, text: content.find((p) => p.type === "text")?.text ?? "", code: meta?.error?.code };
}

/** A successful tool call's JSON result. */
async function ok<T>(c: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const res = await call(c, name, args);
  expect(res.isError, `${name}: ${res.text}`).toBe(false);
  return JSON.parse(res.text) as T;
}

type ReadBlock = {
  id: string;
  type: string;
  content: unknown;
  props: Record<string, unknown>;
  contentFormat?: string;
  position: number;
};

const readBlocks = async (c: Client, pageId: string): Promise<ReadBlock[]> => {
  const read = await ok<{ blocks: ReadBlock[]; total: number }>(c, "get_page_blocks", { pageId });
  expect(read.total).toBe(read.blocks.length);
  return read.blocks;
};

const textOf = (block: ReadBlock | undefined): string | undefined => {
  const content = block?.content;
  if (content === null || typeof content !== "object" || !("text" in content)) return undefined;
  const text = (content as { text: unknown }).text;
  return typeof text === "string" ? text : undefined;
};

const TEXT_TYPES = new Set(["paragraph", "heading", "checkListItem"]);
const ISLAND_TYPES = new Set(["progress", "embed", "button"]);

/**
 * Builds a page as an agent does: create_page with `{text}` blocks, then
 * append_blocks, insert_blocks, create_progress_block, embed_table_view and
 * create_button_block. Every text block is one paragraph. Returns the page id.
 *
 * Load order once built: Alpha, Epsilon, Beta (heading), embed, Gamma, button,
 * Delta (check-list row), progress, Zeta.
 */
async function buildAgentPage(c: Client): Promise<string> {
  const page = await ok<{ id: string }>(c, "create_page", {
    title: "Built by the assistant",
    blocks: [
      { type: "paragraph", content: { text: "Alpha opens the page" } },
      { type: "heading", content: { text: "Beta heading" }, props: { level: 2 } },
    ],
  });
  const pageId = page.id;
  await ok(c, "append_blocks", {
    pageId,
    blocks: [
      { type: "paragraph", content: { text: "Gamma has **bold** words" } },
      { type: "checkListItem", content: { text: "Delta to do" } },
    ],
  });
  const [alpha, beta, gamma] = await readBlocks(c, pageId);
  await ok(c, "insert_blocks", { pageId, afterBlockId: alpha!.id, blocks: [{ type: "paragraph", content: { text: "Epsilon slipped in" } }] });
  await ok(c, "create_progress_block", {
    pageId,
    phases: [
      { label: "Plan", status: "completed" },
      { label: "Build", status: "active", description: "the middle" },
    ],
  });
  await ok(c, "embed_table_view", { pageId, tableId: "table_of_the_agent", layout: "grid", filters: [{ field: "Status", value: "Open" }], afterBlockId: beta!.id });
  await ok(c, "create_button_block", {
    pageId,
    label: "Run it",
    actions: [{ type: "navigate", config: { url: "/somewhere" } }],
    afterBlockId: gamma!.id,
  });
  await ok(c, "append_blocks", { pageId, blocks: [{ type: "paragraph", content: { text: "Zeta closes the page" } }] });

  const built = await readBlocks(c, pageId);
  expect(built.map((b) => (TEXT_TYPES.has(b.type) ? textOf(b) : b.type))).toEqual([
    "Alpha opens the page",
    "Epsilon slipped in",
    "Beta heading",
    "embed",
    "Gamma has **bold** words",
    "button",
    "Delta to do",
    "progress",
    "Zeta closes the page",
  ]);
  return pageId;
}

/**
 * The same page as the tools stored it before this release: a text block's
 * content was what the agent sent, `{text}` with the agent's inline Markdown,
 * no search text, the direction detected from the text; a progress block went
 * to position 9999 and what was appended after it one past that. Islands were
 * stored as today. The load order is unchanged.
 */
async function asStoredBeforeThisRelease(c: Client, pageId: string): Promise<void> {
  const blocks = await readBlocks(c, pageId);
  let afterProgress = false;
  for (const [i, block] of blocks.entries()) {
    const position = block.type === "progress" ? 9999 : afterProgress ? 10000 + i : block.position;
    if (block.type === "progress") afterProgress = true;
    if (TEXT_TYPES.has(block.type)) {
      const text = textOf(block);
      if (text === undefined) throw new Error(`block ${i} was not read as {text}`);
      await prisma.pageBlock.update({ where: { id: block.id }, data: { content: { text }, plainText: "", direction: "ltr", position } });
    } else {
      await prisma.pageBlock.update({ where: { id: block.id }, data: { plainText: "", position } });
    }
  }
}

type Build = "built by the tools" | "as the tools stored it before this release";
const BUILDS: Build[] = ["built by the tools", "as the tools stored it before this release"];

async function buildFor(c: Client, build: Build): Promise<string> {
  const pageId = await buildAgentPage(c);
  if (build === "as the tools stored it before this release") await asStoredBeforeThisRelease(c, pageId);
  return pageId;
}

/** Converts the page, as the conversion script does it. */
async function convert(pageId: string, build: Build = "built by the tools"): Promise<void> {
  const result = await convertPage(prisma, pageId, "apply");
  expect(result.failures, JSON.stringify(result.failures)).toEqual([]);
  expect(result.split).toBe(0);
  // A page the tools wrote today is canonical already; the older one is rewritten (its text rows, its positions).
  if (build === "built by the tools") expect(result.status, JSON.stringify(result)).toBe("unchanged");
  else expect([result.status, result.converted], JSON.stringify(result)).toEqual(["converted", 6]);
}

// ─── The person's editor: the real page room ─────────────────────────────────

let app: FastifyInstance | null = null;
let redis: Redis | null = null;
let port = 0;
const sockets: ClientSocket[] = [];

/** Live timers never fire, but the drop after the last leave, which runs at once. */
const liveSchedule = (run: () => void, afterMs: number): (() => void) => {
  if (afterMs !== DROP_AFTER_MS) return () => undefined;
  const timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
};

async function startRooms(): Promise<void> {
  const frozenAt = Date.now();
  const url = process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL must come from the API test global-setup");
  redis = new Redis(url);
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(socketPlugin, {
    pageRoom: {
      now: () => Date.now(),
      schedule: () => () => undefined,
      scheduleEvery: () => () => undefined,
      liveSchedule,
      // The fence renewal never fires here, so the documents' clock stands still: a lease taken at the
      // join stays valid however long the test runs on a loaded machine.
      liveNow: () => frozenAt,
    },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind test server");
  port = address.port;
}

function connectEditor(user: { clerkId: string }, workspaceId: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: user.clerkId },
      query: { workspaceId },
      reconnection: false,
      transports: ["websocket"],
    });
    sockets.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (err) => reject(err));
  });
}

type Ack = Record<string, unknown>;

function request(socket: ClientSocket, event: string, payload: unknown): Promise<Ack> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} was not answered`)), 10_000);
    socket.emit(event, payload, (ack: Ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

/** A joined editor: its copy of the document follows every `page:update` the room sends it. */
type Editor = { socket: ClientSocket; doc: ClientDoc; epoch: string; pageId: string; received: number; resets: unknown[] };

async function joinEditor(socket: ClientSocket, pageId: string): Promise<Editor> {
  const ack = await request(socket, "page:join", { pageId });
  expect(ack["ok"], `join refused: ${JSON.stringify(ack)}`).toBe(true);
  expect(ack["canEdit"]).toBe(true);
  const state = ack["state"];
  if (!(state instanceof Uint8Array)) throw new Error("join answered without a state");
  const editor: Editor = { socket, doc: new ClientDoc(new Uint8Array(state)), epoch: String(ack["epoch"]), pageId, received: 0, resets: [] };
  socket.on("page:update", (payload: { pageId: string; update: Uint8Array }) => {
    if (payload.pageId !== pageId) return;
    Y.applyUpdate(editor.doc.doc, new Uint8Array(payload.update), "room");
    editor.received += 1;
  });
  // A write that fell back to the rows would reset the document under the person: none may.
  socket.on("page:reset", (payload: unknown) => {
    editor.resets.push(payload);
  });
  return editor;
}

async function send(editor: Editor, update: Uint8Array): Promise<void> {
  const ack = await request(editor.socket, "page:update", { pageId: editor.pageId, epoch: editor.epoch, update });
  expect(ack["ok"], `update refused: ${JSON.stringify(ack)}`).toBe(true);
}

/** Every `page:update` the server emitted before this answer has reached the editor. */
async function settled(editor: Editor): Promise<void> {
  const ack = await request(editor.socket, "page:status", { pageId: editor.pageId });
  expect(ack["ok"], JSON.stringify(ack)).toBe(true);
}

/** The editor's top-level blocks: id and text, in the order the person sees them. */
function editorView(editor: Editor): Array<{ id: string; type: string; text: string }> {
  return docToBlocks(yDocToDoc(editor.doc.doc)).map((b) => ({ id: b.id, type: b.type, text: blockPlainText(b) }));
}

/** The stored rows, through the assistant: id and text, in load order. */
async function storedView(c: Client, pageId: string): Promise<Array<{ id: string; text: string }>> {
  const rows = await prisma.pageBlock.findMany({ where: { pageId }, select: { id: true, plainText: true } });
  const textById = new Map(rows.map((r) => [r.id, r.plainText]));
  return (await readBlocks(c, pageId)).map((b) => ({ id: b.id, text: textById.get(b.id) ?? "" }));
}

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  hasCapabilityMock.mockResolvedValue(true);
    });

afterEach(async () => {
  for (const s of sockets.splice(0)) s.disconnect();
  if (app) await app.close();
  app = null;
  if (redis) await redis.quit();
  redis = null;
  __resetLiveRegistryForTests();
});

// ─── The model the index calls are checked against ──────────────────────────

/** move_block: the block at `from` ends at `to`. */
function moved(ids: string[], from: number, to: number): string[] {
  const next = [...ids];
  const [target] = next.splice(from, 1);
  next.splice(to, 0, target!);
  return next;
}

function swapped(ids: string[], a: number, b: number): string[] {
  const next = [...ids];
  [next[a], next[b]] = [next[b]!, next[a]!];
  return next;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("the assistant reads a converted page as it read it before", () => {
  it.each(BUILDS)("%s: same blocks, same ids in the same order, {text} with the same words, islands identical", async (build) => {
    const { user, workspace } = await seedWorkspace("reader");
    const c = await assistant(user.id, workspace.id);
    const pageId = await buildFor(c, build);
    const before = await readBlocks(c, pageId);

    await convert(pageId, build);
    const after = await readBlocks(c, pageId);

    expect(after).toHaveLength(before.length);
    expect(after.map((b) => b.id)).toEqual(before.map((b) => b.id));
    for (const [i, was] of before.entries()) {
      const now = after[i]!;
      expect(now.type, `block ${i}`).toBe(was.type);
      if (TEXT_TYPES.has(was.type)) {
        // `{text}` (with `checked` for a check-list row), never the rich form.
        expect(was.contentFormat, `block ${i}`).toBeUndefined();
        expect(now.contentFormat, `block ${i}`).toBeUndefined();
        expect(textOf(now), `block ${i}`).toBeDefined();
        expect(textOf(now)!.split(/\s+/), `block ${i}`).toEqual(textOf(was)!.split(/\s+/));
        expect(now.content, `block ${i}`).toEqual(was.content);
        expect(now.props, `block ${i}`).toEqual(was.props);
      } else {
        expect(ISLAND_TYPES.has(was.type), `block ${i} is ${was.type}`).toBe(true);
        expect(now.content, `block ${i}`).toEqual(was.content);
        expect(now.props, `block ${i}`).toEqual(was.props);
      }
    }
    // What each tool wrote is what is read, before and after.
    expect(after.find((b) => b.type === "embed")?.props).toEqual({
      sourceType: "base_table", sourceId: "table_of_the_agent", layout: "grid", filters: [{ field: "Status", value: "Open" }],
    });
    expect(after.find((b) => b.type === "button")?.props).toEqual({ label: "Run it", actions: [{ type: "navigate", config: { url: "/somewhere" } }] });
    expect(after.find((b) => b.type === "checkListItem")?.content).toEqual({ text: "Delta to do", checked: false });
  });
});

describe("index calls address the same block after the conversion as before it", () => {
  it.each(BUILDS)("%s: update_block_by_index, move_block, swap_blocks, delete_block_by_index and clone_block", async (build) => {
    const { user, workspace } = await seedWorkspace("indexer");
    const c = await assistant(user.id, workspace.id);
    const pageId = await buildFor(c, build);
    // What the assistant read before the conversion is what it addresses after it.
    const before = await readBlocks(c, pageId);
    await convert(pageId, build);

    let model = before.map((b) => b.id);
    const ids = async () => (await readBlocks(c, pageId)).map((b) => b.id);

    const updated = await ok<{ id: string }>(c, "update_block_by_index", { pageId, index: 2, content: { text: "x" } });
    expect(updated.id).toBe(before[2]!.id);
    const afterUpdate = await readBlocks(c, pageId);
    expect(afterUpdate.map((b) => b.id)).toEqual(model);
    expect(afterUpdate[2]).toMatchObject({ id: before[2]!.id, type: "heading", content: { text: "x" } });

    await ok(c, "move_block", { pageId, fromIndex: 0, toIndex: 3 });
    model = moved(model, 0, 3);
    expect(await ids()).toEqual(model);

    await ok(c, "swap_blocks", { pageId, indexA: 1, indexB: 4 });
    model = swapped(model, 1, 4);
    expect(await ids()).toEqual(model);

    const doomed = model[5]!;
    expect(await ok(c, "delete_block_by_index", { pageId, index: 5 })).toEqual({ deleted: true });
    model = model.filter((id) => id !== doomed);
    expect(await ids()).toEqual(model);
    expect(await prisma.pageBlock.count({ where: { id: doomed } })).toBe(0);

    const original = model[1]!;
    const clone = await ok<{ clonedBlockId: string; type: string; position: number }>(c, "clone_block", { pageId, blockId: original });
    model = [...model.slice(0, 2), clone.clonedBlockId, ...model.slice(2)];
    const final = await readBlocks(c, pageId);
    expect(final.map((b) => b.id)).toEqual(model);
    const source = before.find((b) => b.id === original)!;
    expect(clone.type).toBe(source.type);
    expect(final[2]).toMatchObject({ type: source.type, content: source.content, props: source.props });
  });
});

describe("index calls with a person's editor joined to the page", () => {
  it("each call addresses the block the person sees, keeps what they typed, and reaches their editor", async () => {
    const { user, workspace } = await seedWorkspace("live");
    await startRooms();
    const c = await assistant(user.id, workspace.id);
    // The page the conversion really rewrites.
    const build = BUILDS[1]!;
    const pageId = await buildFor(c, build);
    await convert(pageId, build);
    const rows = (await readBlocks(c, pageId)).map((b) => b.id);
    const alphaId = rows[0]!;

    const editor = await joinEditor(await connectEditor(user, workspace.id), pageId);
    expect(editorView(editor).map((b) => b.id)).toEqual(rows);

    /** Blocks the person added at the top, with their text; the rows hold none of them until a call stores them. */
    const added = new Map<string, string>();
    const addAtTop = async (text: string): Promise<void> => {
      const id = browserId();
      await send(editor, editor.doc.insertParagraph(0, id, text));
      added.set(id, text);
    };
    let typed = "Alpha opens the page";
    const typeInAlpha = async (more: string) => {
      await send(editor, editor.doc.type(alphaId, more));
      typed += more;
    };
    const storedIds = async () => (await readBlocks(c, pageId)).map((b) => b.id);

    /**
     * Before a call: the person adds a block at the top and types into Alpha, neither stored, so the
     * person's order differs from the rows' at every index the call names. Returns the person's order.
     */
    const personMovesFirst = async (what: string, indexes: number[]): Promise<string[]> => {
      await addAtTop(`Added before ${what}`);
      await typeInAlpha(` before ${what}`);
      const seen = editorView(editor).map((b) => b.id);
      const stored = await storedIds();
      for (const i of indexes) expect(stored[i], `${what}: the rows and the person disagree at ${i}`).not.toBe(seen[i]);
      const alphaRow = await prisma.pageBlock.findUniqueOrThrow({ where: { id: alphaId } });
      expect(alphaRow.plainText, `${what}: the typing is not stored yet`).not.toBe(typed);
      return seen;
    };

    let model: string[] = [];

    /** After a call: the person's editor received it, the rows hold the page the person sees, typing included. */
    const check = async (what: string, receivedBefore: number) => {
      await settled(editor);
      expect(editor.resets, `${what}: no reset`).toEqual([]);
      expect(editor.received, `${what}: the editor received the change`).toBeGreaterThan(receivedBefore);
      const seen = editorView(editor);
      expect(seen.map((b) => b.id), `${what}: the editor`).toEqual(model);
      const stored = await storedView(c, pageId);
      expect(stored.map((r) => r.id), `${what}: the rows`).toEqual(model);
      expect(seen.find((b) => b.id === alphaId)?.text, `${what}: typing in the editor`).toBe(typed);
      expect(stored.find((r) => r.id === alphaId)?.text, `${what}: typing in the rows`).toBe(typed);
      for (const [id, text] of added) expect(stored.find((r) => r.id === id)?.text, `${what}: the person's block`).toBe(text);
    };

    // update_block_by_index(2): the block at 2 for the person, not the row at 2.
    model = await personMovesFirst("update_block_by_index", [2]);
    let received = editor.received;
    const target = model[2]!;
    expect(target).toBe(rows[1]);
    const updated = await ok<{ id: string; content: unknown }>(c, "update_block_by_index", { pageId, index: 2, content: { text: "x" } });
    expect(updated.id).toBe(target);
    await check("update_block_by_index", received);
    expect(editorView(editor)[2]).toMatchObject({ id: target, text: "x" });
    expect((await readBlocks(c, pageId))[2]).toMatchObject({ id: target, content: { text: "x" } });

    model = await personMovesFirst("move_block", [0, 3]);
    received = editor.received;
    await ok(c, "move_block", { pageId, fromIndex: 0, toIndex: 3 });
    model = moved(model, 0, 3);
    await check("move_block", received);

    model = await personMovesFirst("swap_blocks", [1, 4]);
    received = editor.received;
    await ok(c, "swap_blocks", { pageId, indexA: 1, indexB: 4 });
    model = swapped(model, 1, 4);
    await check("swap_blocks", received);

    // Index 6 (not 5 as before the conversion): with the blocks the person added, 5 is one of theirs, which
    // the test keeps watching; 6 is the Beta heading for the person and the embed in the rows.
    model = await personMovesFirst("delete_block_by_index", [6]);
    received = editor.received;
    const doomed = model[6]!;
    expect(doomed === alphaId || added.has(doomed), "the deleted block is one the test keeps watching").toBe(false);
    expect(await ok(c, "delete_block_by_index", { pageId, index: 6 })).toEqual({ deleted: true });
    model = model.filter((id) => id !== doomed);
    await check("delete_block_by_index", received);
    expect(await prisma.pageBlock.count({ where: { id: doomed } })).toBe(0);

    // clone_block of the block the person is typing in: the copy holds what they typed.
    await typeInAlpha(" last");
    received = editor.received;
    const clone = await ok<{ clonedBlockId: string; type: string }>(c, "clone_block", { pageId, blockId: alphaId });
    const at = model.indexOf(alphaId);
    model = [...model.slice(0, at + 1), clone.clonedBlockId, ...model.slice(at + 1)];
    await check("clone_block", received);
    expect(clone.type).toBe("paragraph");
    expect(editorView(editor).find((b) => b.id === clone.clonedBlockId)?.text).toBe(typed);
    expect((await storedView(c, pageId)).find((r) => r.id === clone.clonedBlockId)?.text).toBe(typed);
  });
});

describe("list_page_backlinks", () => {
  it("does not return a stored row whose source page is in another workspace", async () => {
    const mine = await seedWorkspace("target");
    const other = await seedWorkspace("stranger");
    const c = await assistant(mine.user.id, mine.workspace.id);
    const target = await prisma.page.create({ data: { workspaceId: mine.workspace.id, title: "Target", ownerId: mine.user.id } });

    async function sourceIn(ws: { user: { id: string }; workspace: { id: string } }, title: string) {
      const page = await prisma.page.create({ data: { workspaceId: ws.workspace.id, title, ownerId: ws.user.id } });
      const block = await prisma.pageBlock.create({
        data: {
          pageId: page.id, type: "paragraph", props: {}, position: 0, direction: "auto", plainText: "see", createdById: ws.user.id,
          content: { type: "paragraph", content: [{ type: "pageMention", attrs: { id: target.id, label: "Target" } }] },
        },
      });
      // Stored as older code stored it: no workspace check.
      return prisma.pageBacklink.create({ data: { sourcePageId: page.id, targetPageId: target.id, sourceBlockId: block.id } });
    }
    const local = await sourceIn(mine, "Same workspace source");
    const foreign = await sourceIn(other, "Other workspace source");

    const listed = await ok<{ backlinks: Array<{ id: string; sourcePageId: string; sourcePage: { title: string } }>; total: number }>(
      c, "list_page_backlinks", { pageId: target.id },
    );
    expect(listed.backlinks.map((b) => b.id)).toEqual([local.id]);
    expect(listed.total).toBe(1);
    expect(JSON.stringify(listed)).not.toContain(foreign.sourcePageId);
    expect(JSON.stringify(listed)).not.toContain("Other workspace source");
  });
});
