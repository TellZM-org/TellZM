/**
 * Tests for the Page snapshot adapter.
 *
 * The page adapter is the first of three implementations of the
 * SnapshotAdapter interface (page, whiteboard, workflow). These tests
 * verify the round-trip property the snapshot service relies on:
 *
 *   serialize(state) → apply(state') = state
 *
 * — plus the soft-delete and missing-row null handling that callers
 * use to decide whether a snapshot is even possible.
 *
 * Uses real Prisma against the testcontainer Postgres (see vitest
 * config + global-setup.ts). Each test seeds its own Workspace + User
 * + Page; the global `beforeEach` truncates Workspace which cascades
 * to Page → PageBlock.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { pageAdapter } from "../adapters/page.adapter.js";

// ─── Test fixture: minimal workspace + user + page graph ────────────────────

async function seedPage(opts: { soft?: boolean } = {}) {
  const user = await prisma.user.create({
    data: {
      clerkId: `clerk_${Math.random().toString(36).slice(2)}`,
      email: `u_${Math.random().toString(36).slice(2)}@local`,
      name: "Test User",
      updatedAt: new Date(),
    },
  });
  const co = await prisma.company.create({
    data: { name: "Test Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: "Test Workspace",
      slug: `ws-${Math.random().toString(36).slice(2)}`,
      companyId: co.id,
      updatedAt: new Date(),
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  const page = await prisma.page.create({
    data: {
      workspaceId: workspace.id,
      title: "My Page",
      ownerId: user.id,
      deletedAt: opts.soft ? new Date() : null,
      deletedById: opts.soft ? user.id : null,
    },
  });
  return { user, workspace, page };
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("pageAdapter.serialize", () => {
  it("returns entityType, title, and blocks ordered by position", async () => {
    const { user, page } = await seedPage();

    // Insert blocks out of order to verify orderBy works.
    await prisma.pageBlock.createMany({
      data: [
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "third" },
          props: {},
          position: 3,
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "heading",
          content: { text: "first" },
          props: { level: 1 },
          position: 1,
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "second" },
          props: {},
          position: 2,
          createdById: user.id,
        },
      ],
    });

    const snap = await pageAdapter.serialize(prisma, page.id);

    expect(snap).not.toBeNull();
    expect(snap?.entityType).toBe("PAGE");
    expect(snap?.title).toBe("My Page");
    expect(snap?.blocks).toHaveLength(3);
    expect(snap?.blocks.map((b) => b.position)).toEqual([1, 2, 3]);
    expect(snap?.blocks.map((b) => (b.content as { text: string }).text)).toEqual([
      "first",
      "second",
      "third",
    ]);
    // pageId is preserved on every block.
    for (const b of snap?.blocks ?? []) {
      expect(b.pageId).toBe(page.id);
    }
  });

  it("returns null when the page does not exist", async () => {
    const snap = await pageAdapter.serialize(prisma, "does-not-exist");
    expect(snap).toBeNull();
  });

  it("returns null when the page is soft-deleted", async () => {
    const { page } = await seedPage({ soft: true });
    const snap = await pageAdapter.serialize(prisma, page.id);
    expect(snap).toBeNull();
  });
});

describe("pageAdapter.apply", () => {
  it("round-trips: serialize → wipe → apply → re-serialize matches original", async () => {
    const { user, page } = await seedPage();

    await prisma.pageBlock.createMany({
      data: [
        {
          pageId: page.id,
          type: "heading",
          content: { text: "Title" },
          props: { level: 1 },
          position: 1,
          direction: "ltr",
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "Body" },
          props: {},
          position: 2,
          direction: "auto",
          createdById: user.id,
        },
      ],
    });

    const original = await pageAdapter.serialize(prisma, page.id);
    expect(original).not.toBeNull();

    // Mutate live state: rename + wipe blocks.
    await prisma.page.update({ where: { id: page.id }, data: { title: "Garbled" } });
    await prisma.pageBlock.deleteMany({ where: { pageId: page.id } });

    // Apply the original snapshot through a transaction (mirrors how the
    // snapshot service will call this).
    await prisma.$transaction(async (tx) => {
      await pageAdapter.apply(tx, page.id, original!, prisma);
    });

    const canonicalContent = [
      { type: "heading", content: [{ type: "text", text: "Title" }] },
      { type: "paragraph", content: [{ type: "text", text: "Body" }] },
    ];
    const restored = await pageAdapter.serialize(prisma, page.id);
    expect(restored).not.toBeNull();
    expect(restored?.title).toBe(original!.title);
    expect(restored?.blocks).toHaveLength(original!.blocks.length);
    for (let i = 0; i < original!.blocks.length; i++) {
      const a = original!.blocks[i]!;
      const b = restored!.blocks[i]!;
      expect(b.type).toBe(a.type);
      // Restored rows are stored in the canonical document form (spec 079): the
      // legacy `{text}` content of the seed becomes a node. The direction is
      // restored as saved ("auto" stays "auto").
      expect(b.content).toEqual(canonicalContent[i]);
      expect(b.props).toEqual(a.props);
      expect(b.position).toBe(i + 1); // position is reset to array index + 1 by apply
      expect(b.direction).toBe(a.direction);
      expect(b.createdById).toBe(a.createdById);
    }
  });
});

describe("pageAdapter.resolveWorkspaceId", () => {
  it("returns the Page's workspaceId", async () => {
    const { workspace, page } = await seedPage();
    const wsId = await pageAdapter.resolveWorkspaceId(prisma, page.id);
    expect(wsId).toBe(workspace.id);
  });

  it("returns null for a missing pageId", async () => {
    const wsId = await pageAdapter.resolveWorkspaceId(prisma, "does-not-exist");
    expect(wsId).toBeNull();
  });

  it("returns null for a soft-deleted page (parity with serialize)", async () => {
    const { page } = await seedPage({ soft: true });
    const wsId = await pageAdapter.resolveWorkspaceId(prisma, page.id);
    expect(wsId).toBeNull();
  });
});
