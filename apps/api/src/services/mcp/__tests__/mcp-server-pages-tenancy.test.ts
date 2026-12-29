import { describe, it, expect, vi, beforeEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";

/**
 * Security — Pages MCP tools must not read or write across workspaces.
 *
 * The MCP connection is authorized for a single workspace
 * (`connection.workspaceId`). The page services fetch by id with NO workspace
 * predicate (`findFirst({ where: { id, deletedAt } })`), so a handler that
 * forwards a caller-supplied id straight through would read/write another
 * workspace's page, blocks, or comments. These tests connect as a member of
 * workspace A and address data that lives in workspace B; every such call must
 * come back NOT_FOUND (indistinguishable from a genuinely missing id, so
 * existence never leaks across tenants). A same-workspace control proves the
 * guard does not over-reject.
 *
 * Harness mirrors mcp-server-multiworkspace.test.ts; its prisma fake is a tiny
 * in-memory store that honours a `workspaceId` / `page.workspaceId` filter ONLY
 * when the query carries one — which is exactly the property under test.
 */

const { hasCapabilityMock, recordInvocationMock } = vi.hoisted(() => ({
  hasCapabilityMock: vi.fn(async (): Promise<boolean> => true),
  recordInvocationMock: vi.fn(async (): Promise<void> => {}),
}));

vi.mock("../../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../edition/entitlements.js")>();
  return {
    ...actual,
    getMcpLimits: vi.fn(async () => ({
      allowMcpConnections: true,
      maxMcpConnections: 5,
      mcpRateLimitPerMinute: 60,
      mcpAllowWriteScopes: true,
    })),
  };
});

vi.mock("../../permission-resolver.service.js", () => ({
  hasCapability: hasCapabilityMock,
}));

// Every page of the own workspace is open here; closed projects are the subject of tools.closed-project.test.ts.
vi.mock("../../page/page-permission.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../page/page-permission.service.js")>();
  return { ...actual, checkPageAccess: vi.fn(async () => true) };
});

vi.mock("../audit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../audit.js")>();
  return { ...actual, recordInvocation: recordInvocationMock };
});

vi.mock("../../entity-snapshot/mcp-versioned-tools.js", () => ({
  maybeSnapshotAfterMcpTool: vi.fn(async () => {}),
}));

// Page/block writes fire a debounced snapshot straight at prisma; no-op it so the
// fake store stays minimal.
vi.mock("../../entity-snapshot/entity-snapshot.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../entity-snapshot/entity-snapshot.service.js")>();
  return { ...actual, recordSnapshot: vi.fn(async () => {}) };
});

function testConnection(overrides: Partial<ResolvedConnection> = {}): ResolvedConnection {
  return {
    id: "conn_1",
    userId: "user_1",
    workspaceId: "ws_a",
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
    ...overrides,
  };
}

type FakePage = {
  id: string;
  workspaceId: string;
  deletedAt: Date | null;
};
type FakeBlock = { id: string; pageId: string };
type FakeComment = { id: string; pageId: string; resolved: boolean };
type FakeTemplate = { id: string; workspaceId: string | null; visibility: string; status: string };

function templateRowFull(t: FakeTemplate) {
  return {
    id: t.id,
    workspaceId: t.workspaceId,
    sourcePageId: null,
    name: "T",
    description: null,
    icon: null,
    coverImageUrl: null,
    categoryId: null,
    category: null,
    locale: "en",
    visibility: t.visibility,
    status: t.status,
    currentVersion: 1,
    installCount: 0,
    tags: [] as string[],
    authorId: "author_x",
    author: { id: "author_x", name: "Auth" },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function pageRow(p: FakePage, opts: { select?: unknown; include?: unknown }) {
  if (opts.select) return { id: p.id };
  const full = {
    id: p.id,
    workspaceId: p.workspaceId,
    parentPageId: null,
    projectId: null,
    spaceId: null,
    title: "P",
    icon: null,
    coverImageUrl: null,
    ownerId: "owner_x",
    status: "draft",
    properties: {},
    sortOrder: 0,
    assignedToCompanyId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: p.deletedAt,
    deletedById: null,
    owner: { id: "owner_x", name: "Owner", avatarUrl: null },
    _count: { backlinksTo: 0 },
  };
  if (opts.include) return { ...full, blocks: [] };
  return full;
}

function makePrisma(store: { pages: FakePage[]; blocks: FakeBlock[]; comments: FakeComment[]; templates: FakeTemplate[] }) {
  const matchesWorkspace = (pageId: string, wsFilter: unknown): boolean => {
    if (wsFilter === undefined) return true;
    const pg = store.pages.find((p) => p.id === pageId);
    return pg?.workspaceId === wsFilter;
  };

  return {
    user: { findUnique: vi.fn(async () => ({ id: "user_1", email: "a@b.c", name: "A" })) },
    workspace: {
      findUnique: vi.fn(async (args: { where: { id: string } }) => ({
        id: args.where.id,
        name: "W",
        slug: args.where.id,
        mcpEnabled: true,
      })),
    },
    page: {
      findFirst: vi.fn(async (args: { where: { id?: string; workspaceId?: string; deletedAt?: unknown }; select?: unknown; include?: unknown }) => {
        const p = store.pages.find(
          (pg) =>
            (args.where.id === undefined || pg.id === args.where.id) &&
            (args.where.workspaceId === undefined || pg.workspaceId === args.where.workspaceId) &&
            (args.where.deletedAt === undefined || pg.deletedAt === null),
        );
        return p ? pageRow(p, { select: args.select, include: args.include }) : null;
      }),
      update: vi.fn(async (args: { where: { id: string } }) => {
        const p = store.pages.find((pg) => pg.id === args.where.id);
        if (!p) throw new Error("fake: page.update on missing id");
        return pageRow(p, { include: true });
      }),
    },
    pageBlock: {
      findMany: vi.fn(async (args: { where: { pageId?: string } }) =>
        store.blocks.filter((b) => args.where.pageId === undefined || b.pageId === args.where.pageId),
      ),
      findFirst: vi.fn(async (args: { where: { id?: string; page?: { workspaceId?: string } } }) => {
        const b = store.blocks.find(
          (bl) =>
            (args.where.id === undefined || bl.id === args.where.id) &&
            (args.where.page?.workspaceId === undefined || matchesWorkspace(bl.pageId, args.where.page.workspaceId)),
        );
        return b ? { id: b.id, pageId: b.pageId } : null;
      }),
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        const b = store.blocks.find((bl) => bl.id === args.where.id);
        return b ? { id: b.id, pageId: b.pageId } : null;
      }),
      delete: vi.fn(async (args: { where: { id: string } }) => {
        const i = store.blocks.findIndex((bl) => bl.id === args.where.id);
        const [b] = store.blocks.splice(i, 1);
        return b;
      }),
    },
    pageComment: {
      findFirst: vi.fn(async (args: { where: { id?: string; page?: { workspaceId?: string } } }) => {
        const c = store.comments.find(
          (cm) =>
            (args.where.id === undefined || cm.id === args.where.id) &&
            (args.where.page?.workspaceId === undefined || matchesWorkspace(cm.pageId, args.where.page.workspaceId)),
        );
        return c ? { id: c.id, pageId: c.pageId } : null;
      }),
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        const c = store.comments.find((cm) => cm.id === args.where.id);
        return c ? { id: c.id, pageId: c.pageId } : null;
      }),
      update: vi.fn(async (args: { where: { id: string }; data: { resolved?: boolean } }) => {
        const c = store.comments.find((cm) => cm.id === args.where.id);
        if (!c) throw new Error("fake: comment.update on missing id");
        if (args.data.resolved !== undefined) c.resolved = args.data.resolved;
        return c;
      }),
    },
    pageTemplate: {
      findFirst: vi.fn(async (args: {
        where: { id?: string; OR?: Array<{ workspaceId?: string; visibility?: string; status?: string }> };
        select?: unknown;
      }) => {
        const t = store.templates.find((tm) => tm.id === args.where.id);
        if (!t) return null;
        // Guard form: honour whatever visibility OR-clause the caller passed.
        if (args.where.OR) {
          const ok = args.where.OR.some((clause) => {
            if (clause.workspaceId !== undefined) return t.workspaceId === clause.workspaceId;
            if (clause.visibility !== undefined) {
              return t.visibility === clause.visibility && (clause.status === undefined || t.status === clause.status);
            }
            return false;
          });
          return ok ? { id: t.id } : null;
        }
        // getTemplate form (include): unscoped — this is the leak the guard prevents.
        return templateRowFull(t);
      }),
    },
    pageTemplateVersion: {
      findUnique: vi.fn(async () => null),
    },
  } as never;
}

async function connectClient(prisma: unknown, conn: ResolvedConnection): Promise<Client> {
  const server = await buildMcpServer(conn, { prisma: prisma as never });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

type CallResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  _meta?: { error?: { code?: string; message?: string } };
};

function freshStore() {
  return {
    pages: [
      { id: "page_a", workspaceId: "ws_a", deletedAt: null },
      { id: "page_b", workspaceId: "ws_b", deletedAt: null },
    ],
    blocks: [
      { id: "block_a", pageId: "page_a" },
      { id: "block_b", pageId: "page_b" },
    ],
    comments: [
      { id: "comment_a", pageId: "page_a", resolved: false },
      { id: "comment_b", pageId: "page_b", resolved: false },
    ],
    templates: [
      // Another workspace's PRIVATE template (default visibility) — must be hidden.
      { id: "tpl_priv_b", workspaceId: "ws_b", visibility: "workspace", status: "published" },
      // "Public" opens a template to nobody outside its workspace: nobody else could use it either.
      { id: "tpl_pub_b", workspaceId: "ws_b", visibility: "public", status: "published" },
      // A template of the gallery belongs to no workspace.
      { id: "tpl_gallery", workspaceId: null, visibility: "public", status: "published" },
    ],
  };
}

beforeEach(() => {
  recordInvocationMock.mockClear();
  hasCapabilityMock.mockClear();
  hasCapabilityMock.mockResolvedValue(true);
});

describe("Pages MCP tools are workspace-scoped (cross-tenant guard)", () => {
  it("get_page on another workspace's page returns NOT_FOUND", async () => {
    const client = await connectClient(makePrisma(freshStore()), testConnection());
    const res = (await client.callTool({ name: "get_page", arguments: { pageId: "page_b" } })) as CallResult;
    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("NOT_FOUND");
  });

  it("get_page on the caller's OWN workspace page still succeeds (no over-rejection)", async () => {
    const client = await connectClient(makePrisma(freshStore()), testConnection());
    const res = (await client.callTool({ name: "get_page", arguments: { pageId: "page_a" } })) as CallResult;
    expect(res.isError).toBeFalsy();
    const dto = JSON.parse(res.content[0]!.text) as { id: string; workspaceId: string };
    expect(dto.id).toBe("page_a");
    expect(dto.workspaceId).toBe("ws_a");
  });

  it("get_page_blocks on another workspace's page returns NOT_FOUND", async () => {
    const client = await connectClient(makePrisma(freshStore()), testConnection());
    const res = (await client.callTool({ name: "get_page_blocks", arguments: { pageId: "page_b" } })) as CallResult;
    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("NOT_FOUND");
  });

  it("update_page on another workspace's page returns NOT_FOUND (write blocked)", async () => {
    const client = await connectClient(makePrisma(freshStore()), testConnection());
    const res = (await client.callTool({
      name: "update_page",
      arguments: { pageId: "page_b", title: "pwned" },
    })) as CallResult;
    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("NOT_FOUND");
  });

  it("delete_block on another workspace's block returns NOT_FOUND (destructive write blocked)", async () => {
    const store = freshStore();
    const client = await connectClient(makePrisma(store), testConnection());
    const res = (await client.callTool({
      name: "delete_block",
      arguments: { pageId: "page_b", blockId: "block_b" },
    })) as CallResult;
    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("NOT_FOUND");
    // and the foreign block is still present
    expect(store.blocks.some((b) => b.id === "block_b")).toBe(true);
  });

  it("resolve_comment on another workspace's comment returns NOT_FOUND (write blocked)", async () => {
    const store = freshStore();
    const client = await connectClient(makePrisma(store), testConnection());
    const res = (await client.callTool({
      name: "resolve_comment",
      arguments: { pageId: "page_b", commentId: "comment_b" },
    })) as CallResult;
    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("NOT_FOUND");
    expect(store.comments.find((c) => c.id === "comment_b")!.resolved).toBe(false);
  });

  it("get_template_variables on another workspace's PRIVATE template returns NOT_FOUND", async () => {
    const client = await connectClient(makePrisma(freshStore()), testConnection());
    const res = (await client.callTool({
      name: "get_template_variables",
      arguments: { templateId: "tpl_priv_b" },
    })) as CallResult;
    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("NOT_FOUND");
  });

  it("get_template_variables on another workspace's PUBLIC template returns NOT_FOUND; one of the gallery opens", async () => {
    const client = await connectClient(makePrisma(freshStore()), testConnection());
    const read = async (templateId: string) =>
      (await client.callTool({ name: "get_template_variables", arguments: { templateId } })) as CallResult;
    expect((await read("tpl_pub_b"))._meta?.error?.code).toBe("NOT_FOUND");
    const res = await read("tpl_gallery");
    expect(res.isError).toBeFalsy();
    const out = JSON.parse(res.content[0]!.text) as { templateId: string };
    expect(out.templateId).toBe("tpl_gallery");
  });
});
