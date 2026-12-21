/**
 * Tests for the MCP auto-snapshot wrapper.
 *
 * Strategy: drive `maybeSnapshotAfterMcpTool` directly against real Prisma
 * (matching the entity-snapshot test suite). We bypass the MCP dispatcher
 * entirely — that surface is covered by the catalog tests; here we want to
 * pin five contract guarantees:
 *
 *   1. Unknown tool name → no-op (no row, no error).
 *   2. Known tool with missing entityId arg → no-op (extractor returned undefined).
 *   3. Known PAGE tool with a real entityId → exactly one row with the
 *      expected source/label/authorId/entityType.
 *   4. Known WHITEBOARD tool with a real entityId → row tagged WHITEBOARD.
 *   5. Known tool with a non-existent entityId → no-op (recordSnapshot returns
 *      null because the adapter can't resolve a workspace) and no thrown error.
 *
 * Uses real Prisma against the testcontainer Postgres (see vitest config +
 * global-setup.ts). The global `beforeEach` in setup.ts truncates Workspace
 * which cascades to Page/Whiteboard/EntitySnapshot.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import {
  __resetDebounceForTests,
  setSnapshotEmitter,
} from "../entity-snapshot.service.js";
import {
  maybeSnapshotAfterMcpTool,
  VERSIONED_MCP_TOOLS,
} from "../mcp-versioned-tools.js";

beforeEach(() => {
  __resetDebounceForTests();
  // Defensive: drop any socket emitter spy from a sibling test file. The
  // wrapper invokes recordSnapshot internally which may try to emit.
  setSnapshotEmitter(null);
});

// ─── Test fixtures ─────────────────────────────────────────────────────────

async function seedPage() {
  const suf = Math.random().toString(36).slice(2);
  const user = await prisma.user.create({
    data: {
      clerkId: `clerk_${suf}`,
      email: `u_${suf}@local`,
      name: "Test User",
      updatedAt: new Date(),
    },
  });
  const company1 = await prisma.company.create({
    data: { name: "Test Co", slug: `co-page-${suf}` },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: "Test Workspace",
      slug: `ws-${suf}`,
      companyId: company1.id,
      updatedAt: new Date(),
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  const page = await prisma.page.create({
    data: {
      workspaceId: workspace.id,
      title: "T",
      ownerId: user.id,
    },
  });
  return { user, workspace, page };
}

async function seedWhiteboard() {
  const suf = Math.random().toString(36).slice(2);
  const user = await prisma.user.create({
    data: {
      clerkId: `clerk_${suf}`,
      email: `u_${suf}@local`,
      name: "Test User",
      updatedAt: new Date(),
    },
  });
  const company2 = await prisma.company.create({
    data: { name: "Test Co", slug: `co-wb-${suf}` },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: "Test Workspace",
      slug: `ws-${suf}`,
      companyId: company2.id,
      updatedAt: new Date(),
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  const whiteboard = await prisma.whiteboard.create({
    data: {
      workspaceId: workspace.id,
      kind: "whiteboard",
      title: "My Whiteboard",
      scene: {
        shapes: [],
        connections: [],
        groups: [],
        viewport: { x: 0, y: 0, zoom: 1 },
        schemaVersion: 1,
      } as Prisma.InputJsonValue,
      ownerId: user.id,
    },
  });
  return { user, workspace, whiteboard };
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("VERSIONED_MCP_TOOLS registry", () => {
  it("does not register read-only or unknown tools", () => {
    // Sanity: a representative read tool should not be in the registry.
    expect(VERSIONED_MCP_TOOLS["list_pages"]).toBeUndefined();
    expect(VERSIONED_MCP_TOOLS["get_page"]).toBeUndefined();
    expect(VERSIONED_MCP_TOOLS["whoami"]).toBeUndefined();
  });

  it("registers the core mutating page + whiteboard + drawio tools", () => {
    expect(VERSIONED_MCP_TOOLS["update_page"]?.entityType).toBe("PAGE");
    expect(VERSIONED_MCP_TOOLS["append_blocks"]?.entityType).toBe("PAGE");
    expect(VERSIONED_MCP_TOOLS["add_shape"]?.entityType).toBe("WHITEBOARD");
    expect(VERSIONED_MCP_TOOLS["set_drawio_xml"]?.entityType).toBe("DIAGRAM");
  });
});

describe("maybeSnapshotAfterMcpTool — no-op cases", () => {
  it("is a no-op for an unknown tool name", async () => {
    const { user } = await seedPage();

    await expect(
      maybeSnapshotAfterMcpTool(prisma, "list_tasks", {}, user.id),
    ).resolves.toBeUndefined();

    const count = await prisma.entitySnapshot.count();
    expect(count).toBe(0);
  });

  it("is a no-op for a known tool with no entityId in args", async () => {
    const { user } = await seedPage();

    await expect(
      maybeSnapshotAfterMcpTool(prisma, "update_page", {}, user.id),
    ).resolves.toBeUndefined();

    const count = await prisma.entitySnapshot.count();
    expect(count).toBe(0);
  });

  it("is a no-op for a known tool whose entityId points at a non-existent row", async () => {
    const { user } = await seedPage();

    // recordSnapshot returns null when the adapter can't resolve workspaceId;
    // the wrapper should swallow that silently without throwing.
    await expect(
      maybeSnapshotAfterMcpTool(
        prisma,
        "update_page",
        { pageId: "non-existent-id" },
        user.id,
      ),
    ).resolves.toBeUndefined();

    const count = await prisma.entitySnapshot.count();
    expect(count).toBe(0);
  });
});

describe("maybeSnapshotAfterMcpTool — successful snapshot path", () => {
  it("inserts exactly one EntitySnapshot row for a known PAGE tool with a real pageId", async () => {
    const { user, workspace, page } = await seedPage();

    await maybeSnapshotAfterMcpTool(
      prisma,
      "update_page",
      { pageId: page.id, title: "Renamed" },
      user.id,
    );

    const rows = await prisma.entitySnapshot.findMany({
      where: { entityType: "PAGE", entityId: page.id },
    });
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.workspaceId).toBe(workspace.id);
    expect(row.source).toBe("MCP");
    expect(row.label).toBe("mcp:update_page");
    expect(row.authorId).toBe(user.id);
    expect(row.sequence).toBe(1);
  });

  it("inserts a WHITEBOARD-tagged row for a known whiteboard tool with a real whiteboardId", async () => {
    const { user, whiteboard } = await seedWhiteboard();

    await maybeSnapshotAfterMcpTool(
      prisma,
      "add_shape",
      { whiteboardId: whiteboard.id, shape: { type: "rectangle" } },
      user.id,
    );

    const rows = await prisma.entitySnapshot.findMany({
      where: { entityType: "WHITEBOARD", entityId: whiteboard.id },
    });
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.source).toBe("MCP");
    expect(row.label).toBe("mcp:add_shape");
    expect(row.authorId).toBe(user.id);
  });
});

describe("maybeSnapshotAfterMcpTool — batch dispatch parity", () => {
  // The MCP `batch` tool dispatches each op by calling `tool.handler(...)`
  // directly. Per mcp-server.ts, the batch loop now invokes
  // `maybeSnapshotAfterMcpTool` after each successful op exactly the way the
  // top-level CallTool path does — same prisma, same toolName, same args,
  // same userId. We pin that contract here by simulating the inner loop:
  // calling the wrapper twice with two ops gives two snapshot rows. This
  // avoids standing up an MCP Server + AssistantConnection just to drive a
  // dispatcher loop whose only added behaviour is "call the wrapper per op".
  it("produces one snapshot row per op when called once per batch op", async () => {
    const { user, page } = await seedPage();
    const { whiteboard } = await seedWhiteboard();

    // Simulate the batch loop: two successful ops, each followed by the
    // post-handler wrapper call.
    await maybeSnapshotAfterMcpTool(
      prisma,
      "update_page",
      { pageId: page.id, title: "renamed via batch" },
      user.id,
    );
    await maybeSnapshotAfterMcpTool(
      prisma,
      "add_shape",
      { whiteboardId: whiteboard.id, shape: { type: "ellipse" } },
      user.id,
    );

    const pageRows = await prisma.entitySnapshot.findMany({
      where: { entityType: "PAGE", entityId: page.id },
    });
    expect(pageRows).toHaveLength(1);
    expect(pageRows[0]!.source).toBe("MCP");
    expect(pageRows[0]!.label).toBe("mcp:update_page");

    const wbRows = await prisma.entitySnapshot.findMany({
      where: { entityType: "WHITEBOARD", entityId: whiteboard.id },
    });
    expect(wbRows).toHaveLength(1);
    expect(wbRows[0]!.source).toBe("MCP");
    expect(wbRows[0]!.label).toBe("mcp:add_shape");
  });

  it("a batch containing one mutating op and one read op produces exactly one snapshot", async () => {
    const { user, page } = await seedPage();

    // Op 1: mutating (update_page) — should snapshot.
    await maybeSnapshotAfterMcpTool(
      prisma,
      "update_page",
      { pageId: page.id, title: "renamed" },
      user.id,
    );
    // Op 2: read-only (list_pages) — wrapper is a no-op.
    await maybeSnapshotAfterMcpTool(prisma, "list_pages", {}, user.id);

    const rows = await prisma.entitySnapshot.findMany({
      where: { entityType: "PAGE", entityId: page.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe("mcp:update_page");
  });
});
