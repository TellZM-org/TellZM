import { describe, it, expect, vi, beforeEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";
import { setProjectSpace } from "../../project.service.js";
import { pinEntry, unpinEntry } from "../../space/space-pin.service.js";

/**
 * Security — the Spaces MCP tools must not read or write across workspaces.
 *
 * An MCP connection is bound to ONE workspace, but the generic MCP gate only
 * checks the CALLER. The spaces tools used to hand a caller-supplied id straight
 * to a service that looks the row up by id alone, so a connection in workspace A
 * could read, edit, comment on, react to, pin, or DELETE workspace B's spaces,
 * entries and content types. (The base-record tools next door always checked
 * `table.workspaceId`; these were the outliers.)
 *
 * Each case below connects as a member of A and addresses B's data: the call must
 * come back NOT_FOUND — indistinguishable from a genuinely missing id, so
 * existence never leaks — and B's data must be untouched. The same call against
 * A's own data must still work (the guard must not over-reject).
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
      mcpRateLimitPerMinute: 6000,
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

type Content = Array<{ type: string; text?: string }>;
type ToolRes = { isError?: boolean; content: Content; _meta?: { error?: { code?: string } } };
const errCode = (r: ToolRes): string | undefined => r._meta?.error?.code;
const asText = (r: ToolRes): string => r.content.find((c) => c.type === "text")?.text ?? "";

type Ws = {
  workspaceId: string;
  userId: string;
  spaceId: string;
  tableId: string;
  nameFieldId: string;
  sizeFieldId: string;
  entryId: string;
  /** A second entry in the same space, NOT pinned (the control for pin_space_entry). */
  entry2Id: string;
  contentTypeId: string;
  pinId: string;
  projectId: string;
};

const sfx = () => Math.random().toString(36).slice(2, 9);
const SECRET = "TOP-SECRET-ENTRY-TITLE";

/** A workspace with a member, one space (table + Name field), one entry, one
 *  content type, one pinned entry, and one project. */
async function seedWorkspace(label: string): Promise<Ws> {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `c_${s}`, email: `${label}${s}@local`, name: label, updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: `Co ${label}`, slug: `co-${s}` } });
  const ws = await prisma.workspace.create({
    data: { name: `WS ${label}`, slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER" } });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: `Space ${label}`, createdById: user.id, updatedAt: new Date() },
  });
  const name = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true },
  });
  await prisma.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: name.id } });
  const size = await prisma.baseField.create({
    data: { tableId: table.id, name: "Size", type: "text", config: { type: "text" }, position: 1 },
  });
  const space = await prisma.space.create({
    data: { workspaceId: ws.id, tableId: table.id, name: `Space ${label}`, slug: `sp-${s}`, createdById: user.id },
  });
  const entry = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: user.id, values: { [name.id]: `${label.toUpperCase()}-${SECRET}` } as Prisma.InputJsonValue },
  });
  const entry2 = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: user.id, values: { [name.id]: `${label}-second` } as Prisma.InputJsonValue },
  });
  const contentType = await prisma.spaceContentType.create({ data: { spaceId: space.id, name: `Bug ${label}` } });
  const pin = await prisma.spacePin.create({ data: { spaceId: space.id, entryId: entry.id, pinnedById: user.id, sortOrder: 0 } });
  const project = await prisma.project.create({
    data: { workspaceId: ws.id, name: `Project ${label}`, slug: `pr-${s}`, updatedAt: new Date() },
  });
  return {
    workspaceId: ws.id, userId: user.id, spaceId: space.id, tableId: table.id, nameFieldId: name.id,
    sizeFieldId: size.id, entryId: entry.id, entry2Id: entry2.id, contentTypeId: contentType.id, pinId: pin.id, projectId: project.id,
  };
}

function connectionFor(w: Ws): ResolvedConnection {
  return {
    id: `conn_${w.workspaceId}`, userId: w.userId, workspaceId: w.workspaceId, oauthClientId: "client_1",
    scopes: ["space.read", "space.write", "projects.write"], workspacePolicyMode: null, workspacePolicyIds: [],
    createdAt: new Date(), accessTokenExpiresAt: new Date(Date.now() + 3600_000), revokedAt: null,
    accessTokenHash: "h", refreshTokenHash: "r", refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
    lastUsedAt: null, label: null, resourceFilter: null, revokedTools: [], toolProfile: null,
    oauthClient: { vendor: "anthropic", name: "Claude" },
  };
}

async function connect(w: Ws, as: Partial<ResolvedConnection> = {}): Promise<Client> {
  const server = await buildMcpServer({ ...connectionFor(w), ...as }, { prisma });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

const call = async (c: Client, name: string, args: Record<string, unknown>): Promise<ToolRes> =>
  (await c.callTool({ name, arguments: args })) as unknown as ToolRes;

/**
 * One row per unscoped handler: how to aim it at workspace B, how to aim the same
 * call at A's own data, and how to tell whether B was touched.
 */
type Case = {
  tool: string;
  /** Arguments that address B's resources. */
  foreign: (b: Ws) => Record<string, unknown>;
  /** The same call against A's own resources — must succeed. */
  own: (a: Ws) => Record<string, unknown>;
  /** True if B's data was modified/created/deleted by the call. */
  tampered: (b: Ws) => Promise<boolean>;
};

const CASES: Case[] = [
  // ── reads ────────────────────────────────────────────────────────────────
  { tool: "get_space", foreign: (b) => ({ spaceId: b.spaceId }), own: (a) => ({ spaceId: a.spaceId }), tampered: async () => false },
  { tool: "list_space_entries", foreign: (b) => ({ spaceId: b.spaceId }), own: (a) => ({ spaceId: a.spaceId }), tampered: async () => false },
  { tool: "get_space_entry", foreign: (b) => ({ spaceId: b.spaceId, entryId: b.entryId }), own: (a) => ({ spaceId: a.spaceId, entryId: a.entryId }), tampered: async () => false },
  // ── entries ──────────────────────────────────────────────────────────────
  {
    tool: "create_space_entry",
    foreign: (b) => ({ spaceId: b.spaceId, values: { Name: "planted by A" } }),
    own: (a) => ({ spaceId: a.spaceId, values: { Name: "mine" } }),
    tampered: async (b) => (await prisma.baseRecord.count({ where: { tableId: b.tableId } })) !== 2,
  },
  {
    tool: "update_space_entry",
    foreign: (b) => ({ entryId: b.entryId, values: { Name: "defaced by A" } }),
    own: (a) => ({ entryId: a.entryId, values: { Name: "renamed" } }),
    tampered: async (b) => {
      const r = await prisma.baseRecord.findUniqueOrThrow({ where: { id: b.entryId } });
      return !JSON.stringify(r.values).includes(SECRET);
    },
  },
  {
    tool: "add_space_comment",
    foreign: (b) => ({ spaceId: b.spaceId, entryId: b.entryId, content: "hello from A" }),
    own: (a) => ({ spaceId: a.spaceId, entryId: a.entryId, content: "hello" }),
    tampered: async (b) => (await prisma.spaceComment.count({ where: { entryId: b.entryId } })) > 0,
  },
  {
    tool: "delete_space_entry",
    foreign: (b) => ({ spaceId: b.spaceId, entryId: b.entryId }),
    own: (a) => ({ spaceId: a.spaceId, entryId: a.entryId }),
    tampered: async (b) => (await prisma.baseRecord.findUniqueOrThrow({ where: { id: b.entryId } })).deletedAt !== null,
  },
  {
    tool: "react_to_entry",
    foreign: (b) => ({ entryId: b.entryId, reactionType: "heart" }),
    own: (a) => ({ entryId: a.entryId, reactionType: "heart" }),
    tampered: async (b) => (await prisma.spaceReaction.count({ where: { entryId: b.entryId } })) > 0,
  },
  {
    tool: "vote_on_entry",
    foreign: (b) => ({ entryId: b.entryId, direction: "up" }),
    own: (a) => ({ entryId: a.entryId, direction: "up" }),
    tampered: async (b) => (await prisma.spaceVote.count({ where: { entryId: b.entryId } })) > 0,
  },
  // ── pins ─────────────────────────────────────────────────────────────────
  {
    tool: "pin_space_entry",
    foreign: (b) => ({ spaceId: b.spaceId, entryId: b.entryId }),
    own: (a) => ({ spaceId: a.spaceId, entryId: a.entry2Id }),
    // B was seeded with exactly one pin (on its own entry).
    tampered: async (b) => (await prisma.spacePin.count({ where: { spaceId: b.spaceId } })) !== 1,
  },
  {
    tool: "unpin_space_entry",
    foreign: (b) => ({ pinId: b.pinId }),
    own: (a) => ({ pinId: a.pinId }),
    tampered: async (b) => (await prisma.spacePin.count({ where: { id: b.pinId } })) === 0,
  },
  // ── space lifecycle ──────────────────────────────────────────────────────
  {
    tool: "update_space",
    foreign: (b) => ({ spaceId: b.spaceId, name: "renamed by A" }),
    own: (a) => ({ spaceId: a.spaceId, name: "My renamed space" }),
    tampered: async (b) => (await prisma.space.findUniqueOrThrow({ where: { id: b.spaceId } })).name !== "Space b",
  },
  {
    tool: "delete_space",
    foreign: (b) => ({ spaceId: b.spaceId }),
    own: (a) => ({ spaceId: a.spaceId }),
    tampered: async (b) => (await prisma.space.findUniqueOrThrow({ where: { id: b.spaceId } })).deletedAt !== null,
  },
  // ── content types ────────────────────────────────────────────────────────
  {
    tool: "create_space_content_type",
    foreign: (b) => ({ spaceId: b.spaceId, name: "Planted type" }),
    own: (a) => ({ spaceId: a.spaceId, name: "My new type" }),
    tampered: async (b) => (await prisma.spaceContentType.count({ where: { spaceId: b.spaceId } })) !== 1,
  },
  {
    tool: "update_space_content_type",
    foreign: (b) => ({ contentTypeId: b.contentTypeId, name: "Renamed by A" }),
    own: (a) => ({ contentTypeId: a.contentTypeId, name: "Renamed by me" }),
    tampered: async (b) => (await prisma.spaceContentType.findUniqueOrThrow({ where: { id: b.contentTypeId } })).name !== "Bug b",
  },
  {
    tool: "delete_space_content_type",
    foreign: (b) => ({ contentTypeId: b.contentTypeId }),
    own: (a) => ({ contentTypeId: a.contentTypeId }),
    tampered: async (b) => (await prisma.spaceContentType.count({ where: { id: b.contentTypeId } })) === 0,
  },
  // ── project ↔ space link ─────────────────────────────────────────────────
  {
    tool: "link_project_to_space",
    // A's OWN project, B's space: the project side is fine, the space is foreign.
    foreign: (b) => ({ projectId: PROJECT_OF_A, spaceId: b.spaceId }),
    own: (a) => ({ projectId: a.projectId, spaceId: a.spaceId }),
    tampered: async () => (await prisma.project.findUniqueOrThrow({ where: { id: PROJECT_OF_A } })).spaceId !== null,
  },
];

// `foreign` for link_project_to_space needs A's project id, which only exists at runtime.
let PROJECT_OF_A = "";

describe("Spaces MCP tools are workspace-scoped", () => {
  let a: Ws;
  let b: Ws;
  let client: Client;

  beforeEach(async () => {
    a = await seedWorkspace("a");
    b = await seedWorkspace("b");
    PROJECT_OF_A = a.projectId;
    client = await connect(a);
  });

  it.each(CASES)("$tool: another workspace's id is NOT_FOUND, leaks nothing, changes nothing", async (c) => {
    const res = await call(client, c.tool, c.foreign(b));

    expect(res.isError, `${c.tool} should refuse a foreign id`).toBe(true);
    expect(errCode(res)).toBe("NOT_FOUND");
    expect(asText(res)).not.toContain(`B-${SECRET}`); // B's entry title, not A's own
    expect(await c.tampered(b), `${c.tool} modified workspace B's data`).toBe(false);
  });

  it.each(CASES)("$tool: the SAME call on the caller's own data still works (no over-rejection)", async (c) => {
    const res = await call(client, c.tool, c.own(a));
    expect(res.isError, `${c.tool}: ${asText(res)}`).toBeFalsy();
  });

  it.each(CASES)("$tool: a foreign id and a genuinely missing id are indistinguishable (no existence oracle)", async (c) => {
    const foreign = c.foreign(b);
    // Same call with every one of B's ids swapped for a nonexistent one.
    let missingJson = JSON.stringify(foreign);
    for (const id of [b.spaceId, b.entryId, b.contentTypeId, b.pinId]) {
      missingJson = missingJson.split(id).join("cnope000000000000000000");
    }
    const missing = JSON.parse(missingJson) as Record<string, unknown>;

    const rf = await call(client, c.tool, foreign);
    const rm = await call(client, c.tool, missing);

    expect(errCode(rf)).toBe("NOT_FOUND");
    expect(errCode(rm)).toBe("NOT_FOUND");
    expect(asText(rf)).toBe(asText(rm));
  });

  // ── cross-resource combinations a single-id check would miss ─────────────

  it("pin_space_entry: A's space with B's entry is refused — and B's entry never lands in A's pin list", async () => {
    const res = await call(client, "pin_space_entry", { spaceId: a.spaceId, entryId: b.entryId });
    expect(errCode(res)).toBe("NOT_FOUND");
    // The read-leak path: listPins does `include: { entry: true }`, so a pin to a
    // foreign entry would hand its contents to whoever lists A's pins.
    const pins = await prisma.spacePin.findMany({ where: { spaceId: a.spaceId }, include: { entry: true } });
    // B's entry title specifically — A's OWN pinned entry legitimately carries the
    // shared SECRET suffix, so the bare constant would flag A's own data.
    expect(JSON.stringify(pins)).not.toContain(`B-${SECRET}`);
    expect(pins.every((p) => p.entryId !== b.entryId)).toBe(true);
  });

  it("pin_space_entry: B's space with A's entry is refused", async () => {
    const res = await call(client, "pin_space_entry", { spaceId: b.spaceId, entryId: a.entryId });
    expect(errCode(res)).toBe("NOT_FOUND");
    expect(await prisma.spacePin.count({ where: { spaceId: b.spaceId } })).toBe(1);
  });

  it("pin_space_entry: an entry from a DIFFERENT space of the same workspace is refused", async () => {
    const t2 = await prisma.baseTable.create({
      data: { workspaceId: a.workspaceId, name: "Second space", createdById: a.userId, updatedAt: new Date() },
    });
    const sp2 = await prisma.space.create({
      data: { workspaceId: a.workspaceId, tableId: t2.id, name: "Second", slug: `sp-${sfx()}`, createdById: a.userId },
    });
    const other = await prisma.baseRecord.create({ data: { tableId: t2.id, createdById: a.userId, values: {} } });
    const res = await call(client, "pin_space_entry", { spaceId: a.spaceId, entryId: other.id });
    expect(errCode(res)).toBe("NOT_FOUND");
    expect(sp2.id).toBeTruthy();
  });

  it("link_project_to_space: B's PROJECT is refused too (the project side was already guarded)", async () => {
    const res = await call(client, "link_project_to_space", { projectId: b.projectId, spaceId: a.spaceId });
    expect(res.isError).toBe(true);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: b.projectId } })).spaceId).toBeNull();
  });

  it("unlink_project_from_space still works on the caller's own project", async () => {
    await prisma.project.update({ where: { id: a.projectId }, data: { spaceId: a.spaceId } });
    const res = await call(client, "unlink_project_from_space", { projectId: a.projectId });
    expect(res.isError, asText(res)).toBeFalsy();
    expect((await prisma.project.findUniqueOrThrow({ where: { id: a.projectId } })).spaceId).toBeNull();
  });

  it("a SOFT-DELETED space in the caller's own workspace is NOT_FOUND for entry tools", async () => {
    await prisma.space.update({ where: { id: a.spaceId }, data: { deletedAt: new Date() } });
    for (const [tool, args] of [
      ["list_space_entries", { spaceId: a.spaceId }],
      ["create_space_entry", { spaceId: a.spaceId, values: { Name: "x" } }],
      ["get_space_entry", { spaceId: a.spaceId, entryId: a.entryId }],
      ["update_space_entry", { entryId: a.entryId, values: { Name: "x" } }],
    ] as const) {
      expect(errCode(await call(client, tool, { ...args })), tool).toBe("NOT_FOUND");
    }
  });

  it("a record in a same-workspace table that is NOT a space is not reachable through the space tools", async () => {
    const t = await prisma.baseTable.create({
      data: { workspaceId: a.workspaceId, name: "Plain table", createdById: a.userId, updatedAt: new Date() },
    });
    const rec = await prisma.baseRecord.create({ data: { tableId: t.id, createdById: a.userId, values: {} } });
    for (const tool of ["get_space_entry", "update_space_entry", "delete_space_entry", "react_to_entry"]) {
      const args = tool === "update_space_entry"
        ? { entryId: rec.id, values: {} }
        : tool === "react_to_entry" ? { entryId: rec.id, reactionType: "heart" } : { spaceId: a.spaceId, entryId: rec.id };
      expect(errCode(await call(client, tool, args)), tool).toBe("NOT_FOUND");
    }
  });
});

// ── the shared services the tools (and the REST routes) sit on ───────────────

/**
 * The role in the space counts for the assistant as it does in the browser
 * (routes/__tests__/spaces.role-enforcement.route.test.ts): through the space
 * tools, and through the table tools that reach the same rows.
 */
describe("Spaces MCP tools follow the role in the space", () => {
  type Write = { tool: string; needs: "contributor" | "manager"; args: (w: Ws) => Record<string, unknown> };
  const value = (w: Ws) => ({ [w.nameFieldId]: "changed" });
  const WRITES: Write[] = [
    { tool: "create_space_entry", needs: "contributor", args: (w) => ({ spaceId: w.spaceId, values: value(w) }) },
    { tool: "add_space_comment", needs: "contributor", args: (w) => ({ spaceId: w.spaceId, entryId: w.entryId, content: "hi" }) },
    { tool: "create_base_record", needs: "contributor", args: (w) => ({ tableId: w.tableId, values: value(w) }) },
    { tool: "upsert_base_record", needs: "contributor", args: (w) => ({ tableId: w.tableId, match: { [w.nameFieldId]: "new" }, values: {} }) },
    { tool: "update_space_entry", needs: "manager", args: (w) => ({ entryId: w.entryId, values: value(w) }) },
    { tool: "delete_space_entry", needs: "manager", args: (w) => ({ spaceId: w.spaceId, entryId: w.entryId }) },
    { tool: "pin_space_entry", needs: "manager", args: (w) => ({ spaceId: w.spaceId, entryId: w.entry2Id }) },
    { tool: "unpin_space_entry", needs: "manager", args: (w) => ({ pinId: w.pinId }) },
    { tool: "update_space", needs: "manager", args: (w) => ({ spaceId: w.spaceId, name: "Renamed" }) },
    { tool: "delete_space", needs: "manager", args: (w) => ({ spaceId: w.spaceId }) },
    { tool: "create_space_content_type", needs: "manager", args: (w) => ({ spaceId: w.spaceId, name: "New" }) },
    { tool: "update_space_content_type", needs: "manager", args: (w) => ({ contentTypeId: w.contentTypeId, name: "New" }) },
    { tool: "delete_space_content_type", needs: "manager", args: (w) => ({ contentTypeId: w.contentTypeId }) },
    { tool: "link_project_to_space", needs: "manager", args: (w) => ({ projectId: w.projectId, spaceId: w.spaceId }) },
    { tool: "update_base_record", needs: "manager", args: (w) => ({ recordId: w.entryId, values: value(w) }) },
    { tool: "delete_base_record", needs: "manager", args: (w) => ({ recordId: w.entryId }) },
    { tool: "bulk_records", needs: "manager", args: (w) => ({ tableId: w.tableId, operations: [{ op: "update", id: w.entryId, values: value(w) }] }) },
    { tool: "upsert_base_record", needs: "manager", args: (w) => ({ tableId: w.tableId, match: { [w.nameFieldId]: "a-second" }, values: value(w) }) },
    { tool: "create_base_field", needs: "manager", args: (w) => ({ tableId: w.tableId, name: "Width", type: "text", config: { type: "text" } }) },
    { tool: "update_base_field", needs: "manager", args: (w) => ({ fieldId: w.nameFieldId, name: "Title" }) },
    { tool: "delete_base_field", needs: "manager", args: (w) => ({ fieldId: w.sizeFieldId }) },
    { tool: "update_base_table", needs: "manager", args: (w) => ({ tableId: w.tableId, name: "Renamed" }) },
  ];

  async function contents(w: Ws): Promise<string> {
    const { spaceId, tableId } = w;
    return JSON.stringify(
      await Promise.all([
        prisma.space.findUnique({ where: { id: spaceId } }),
        prisma.baseTable.findUnique({ where: { id: tableId } }),
        prisma.baseField.findMany({ where: { tableId }, orderBy: { id: "asc" } }),
        prisma.baseRecord.findMany({ where: { tableId }, orderBy: { id: "asc" } }),
        prisma.spaceComment.count({ where: { entry: { tableId } } }),
        prisma.spacePin.findMany({ where: { spaceId } }),
        prisma.spaceContentType.findMany({ where: { spaceId } }),
        prisma.project.findUnique({ where: { id: w.projectId } }),
      ]),
    );
  }

  it.each(WRITES)("$tool needs $needs", async ({ tool, needs, args }) => {
    const w = await seedWorkspace("a");
    const s = sfx();
    const person = await prisma.user.create({ data: { clerkId: `p_${s}`, email: `p${s}@local`, name: "Person" } });
    await prisma.workspaceMember.create({ data: { workspaceId: w.workspaceId, userId: person.id, role: "MEMBER" } });
    const client = await connect(w, {
      userId: person.id,
      scopes: ["space.read", "space.write", "projects.write", "base.read", "base.write"],
    });
    const before = await contents(w);

    const roles = ["none", "viewer", "contributor", "manager"] as const;
    for (const role of roles.slice(0, roles.indexOf(needs) + 1)) {
      if (role !== "none") {
        const subject = { spaceId: w.spaceId, subjectType: "user", subjectId: person.id };
        await prisma.spaceRole.upsert({
          where: { spaceId_subjectType_subjectId: subject },
          create: { ...subject, role },
          update: { role },
        });
      }
      const res = await call(client, tool, args(w));
      if (role === needs) {
        expect(res.isError, `${role}: ${asText(res)}`).toBeFalsy();
        expect(await contents(w)).not.toBe(before);
      } else {
        expect(res.isError, `${role} was let through`).toBe(true);
        expect(asText(res)).toMatch(/role in this space|only (change|delete) entries|manager of this space/);
        expect(await contents(w), `${role} changed something`).toBe(before);
      }
    }
  });
});

describe("setProjectSpace validates the SPACE against the workspace", () => {
  let a: Ws;
  let b: Ws;
  beforeEach(async () => {
    a = await seedWorkspace("a");
    b = await seedWorkspace("b");
  });

  it("refuses a space from another workspace and leaves the project unlinked", async () => {
    const r = await setProjectSpace(prisma, a.projectId, a.workspaceId, b.spaceId, a.userId);
    expect(r).toMatchObject({ error: "NOT_FOUND" });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: a.projectId } })).spaceId).toBeNull();
  });

  it("refuses a soft-deleted space", async () => {
    await prisma.space.update({ where: { id: a.spaceId }, data: { deletedAt: new Date() } });
    expect(await setProjectSpace(prisma, a.projectId, a.workspaceId, a.spaceId, a.userId)).toMatchObject({ error: "NOT_FOUND" });
  });

  it("links the workspace's own space, and null still unlinks", async () => {
    expect(await setProjectSpace(prisma, a.projectId, a.workspaceId, a.spaceId, a.userId)).toHaveProperty("data");
    expect((await prisma.project.findUniqueOrThrow({ where: { id: a.projectId } })).spaceId).toBe(a.spaceId);
    expect(await setProjectSpace(prisma, a.projectId, a.workspaceId, null, a.userId)).toHaveProperty("data");
    expect((await prisma.project.findUniqueOrThrow({ where: { id: a.projectId } })).spaceId).toBeNull();
  });
});

describe("pinEntry only pins an entry that belongs to THAT space", () => {
  let a: Ws;
  let b: Ws;
  beforeEach(async () => {
    a = await seedWorkspace("a");
    b = await seedWorkspace("b");
    await prisma.spacePin.deleteMany({}); // start from a clean pin table
  });

  it("refuses another workspace's entry, so it cannot be read back through listPins", async () => {
    const r = await pinEntry(prisma, a.spaceId, b.entryId, a.userId);
    expect(r).toMatchObject({ error: "NOT_FOUND" });
    expect(await prisma.spacePin.count()).toBe(0);
  });

  it("refuses a soft-deleted entry", async () => {
    await prisma.baseRecord.update({ where: { id: a.entryId }, data: { deletedAt: new Date() } });
    expect(await pinEntry(prisma, a.spaceId, a.entryId, a.userId)).toMatchObject({ error: "NOT_FOUND" });
  });

  it("pins the space's own entry (and still enforces the existing 5-pin / already-pinned rules)", async () => {
    const first = await pinEntry(prisma, a.spaceId, a.entryId, a.userId);
    expect(first).toHaveProperty("data");
    expect(await pinEntry(prisma, a.spaceId, a.entryId, a.userId)).toMatchObject({ error: "ALREADY_PINNED" });
  });

  it("unpinEntry with a pin id that does not exist is NOT_FOUND (unchanged behaviour)", async () => {
    expect(await unpinEntry(prisma, "cnope000000000000000000")).toMatchObject({ error: "NOT_FOUND" });
  });
});
