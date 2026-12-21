/**
 * Tests for the entity-version-history MCP tools.
 *
 * Coverage focus: the HIGH-severity authorization fix added in T15-amend.
 * Each handler must enforce both (a) workspace tenancy and (b) per-entity
 * edit ACL via canEditEntity. We seed two workspaces and verify that a
 * connection bound to workspace W cannot list, read, checkpoint, or restore
 * an entity that lives in workspace W2.
 *
 * We construct a minimal ResolvedConnection ourselves rather than going
 * through the OAuth path — the handlers only read `connection.userId` +
 * `connection.workspaceId`. Everything else on the connection is irrelevant
 * to the authorization model under test.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import type { ResolvedConnection } from "../../../oauth.service.js";
import { getVersionsTools } from "../versions.tools.js";
import {
  __resetDebounceForTests,
  recordSnapshot,
} from "../../../entity-snapshot/entity-snapshot.service.js";

beforeEach(() => {
  __resetDebounceForTests();
});

afterEach(() => {
  __resetDebounceForTests();
});

// ─── Fixtures ──────────────────────────────────────────────────────────────

async function seedWorkspaceWithPage(slugSuffix: string) {
  const user = await prisma.user.create({
    data: {
      clerkId: `clerk_${slugSuffix}`,
      email: `u_${slugSuffix}@local`,
      name: "Test User",
      updatedAt: new Date(),
    },
  });
  const co = await prisma.company.create({
    data: { name: "Test Co", slug: `co-${slugSuffix}` },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${slugSuffix}`, companyId: co.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  const page = await prisma.page.create({
    data: { workspaceId: workspace.id, title: "T", ownerId: user.id },
  });
  return { user, workspace, page };
}

/**
 * Build a stub ResolvedConnection — the handlers only read userId +
 * workspaceId, so we keep the other fields minimal but type-correct.
 */
function makeConnection(userId: string, workspaceId: string): ResolvedConnection {
  return {
    id: "stub-conn-id",
    userId,
    workspaceId,
    oauthClientId: "stub-client-id",
    scopes: ["pages.read", "pages.write"],
    accessTokenHash: "stub-access",
    refreshTokenHash: "stub-refresh",
    accessTokenExpiresAt: new Date(Date.now() + 3600_000),
    refreshTokenExpiresAt: null,
    label: null,
    lastUsedAt: null,
    createdAt: new Date(),
    revokedAt: null,
    revokedTools: [],
    resourceFilter: null,
    workspacePolicyMode: null,
    workspacePolicyIds: [],
    toolProfile: null,
    oauthClient: { vendor: "test", name: "Test" },
  };
}

function toolByName(name: string) {
  // getVersionsTools doesn't actually use its ctx arg (handlers receive ctx
  // per-invocation). Pass a throwaway.
  const stubCtx = {
    prisma,
    connection: makeConnection("stub-user", "stub-ws"),
  };
  const t = getVersionsTools(stubCtx).find((x) => x.name === name);
  if (!t) throw new Error(`Tool ${name} not registered`);
  return t;
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("versions MCP tools — happy path", () => {
  it("list_entity_versions returns the snapshots for a page the caller can edit", async () => {
    const { user, workspace, page } = await seedWorkspaceWithPage("hp1");
    // Seed 2 snapshots via force=true so we have something to list.
    await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      label: "labeled-snap",
      force: true,
    });

    const tool = toolByName("list_entity_versions");
    const result = (await tool.handler(
      { entityType: "PAGE", entityId: page.id },
      { prisma, connection: makeConnection(user.id, workspace.id) },
    )) as { items: { id: string }[]; nextCursor: string | null };

    expect(result.items.length).toBe(2);
    expect(result.nextCursor).toBeNull();
  });

  it("create_entity_checkpoint writes a row with source=MCP and the given label", async () => {
    const { user, workspace, page } = await seedWorkspaceWithPage("hp2");
    const tool = toolByName("create_entity_checkpoint");
    const created = (await tool.handler(
      { entityType: "PAGE", entityId: page.id, label: "release-v1" },
      { prisma, connection: makeConnection(user.id, workspace.id) },
    )) as { id: string } | null;

    expect(created).not.toBeNull();
    const row = await prisma.entitySnapshot.findUnique({ where: { id: created!.id } });
    expect(row).not.toBeNull();
    expect(row!.source).toBe("MCP");
    expect(row!.label).toBe("release-v1");
    expect(row!.isPinned).toBe(false);
  });

  it("create_entity_checkpoint with pinned=true marks the snapshot pinned", async () => {
    const { user, workspace, page } = await seedWorkspaceWithPage("hp3");
    const tool = toolByName("create_entity_checkpoint");
    const created = (await tool.handler(
      { entityType: "PAGE", entityId: page.id, pinned: true },
      { prisma, connection: makeConnection(user.id, workspace.id) },
    )) as { id: string };

    const row = await prisma.entitySnapshot.findUnique({ where: { id: created.id } });
    expect(row!.isPinned).toBe(true);
    expect(row!.label).toBe("Checkpoint"); // default label
  });

  it("get_entity_version returns the snapshot DTO with payload", async () => {
    const { user, workspace, page } = await seedWorkspaceWithPage("hp4");
    const seed = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    const tool = toolByName("get_entity_version");
    const result = (await tool.handler(
      { snapshotId: seed!.id },
      { prisma, connection: makeConnection(user.id, workspace.id) },
    )) as { id: string; payload: unknown } | null;

    expect(result).not.toBeNull();
    expect(result!.id).toBe(seed!.id);
    expect(result!.payload).toBeDefined();
  });
});

describe("versions MCP tools — workspace tenancy", () => {
  it("list_entity_versions rejects cross-workspace entityId with 'not found'", async () => {
    const w1 = await seedWorkspaceWithPage("xt1a");
    const w2 = await seedWorkspaceWithPage("xt1b");
    // Caller belongs to w1, targets a page in w2.
    const tool = toolByName("list_entity_versions");
    await expect(
      tool.handler(
        { entityType: "PAGE", entityId: w2.page.id },
        { prisma, connection: makeConnection(w1.user.id, w1.workspace.id) },
      ),
    ).rejects.toThrow(/not found/i);
  });

  it("get_entity_version rejects snapshotId from another workspace with 'not found'", async () => {
    const w1 = await seedWorkspaceWithPage("xt2a");
    const w2 = await seedWorkspaceWithPage("xt2b");
    const otherSnap = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: w2.page.id,
      source: "USER",
      authorId: w2.user.id,
      force: true,
    });

    const tool = toolByName("get_entity_version");
    await expect(
      tool.handler(
        { snapshotId: otherSnap!.id },
        { prisma, connection: makeConnection(w1.user.id, w1.workspace.id) },
      ),
    ).rejects.toThrow(/not found/i);
  });

  it("create_entity_checkpoint rejects cross-workspace entityId with 'not found'", async () => {
    const w1 = await seedWorkspaceWithPage("xt3a");
    const w2 = await seedWorkspaceWithPage("xt3b");
    const tool = toolByName("create_entity_checkpoint");
    await expect(
      tool.handler(
        { entityType: "PAGE", entityId: w2.page.id, label: "evil" },
        { prisma, connection: makeConnection(w1.user.id, w1.workspace.id) },
      ),
    ).rejects.toThrow(/not found/i);

    // Confirm no snapshot was written for w2.page.
    const rows = await prisma.entitySnapshot.findMany({
      where: { entityId: w2.page.id, label: "evil" },
    });
    expect(rows.length).toBe(0);
  });

  it("restore_entity_version rejects snapshotId from another workspace with 'not found'", async () => {
    const w1 = await seedWorkspaceWithPage("xt4a");
    const w2 = await seedWorkspaceWithPage("xt4b");
    const otherSnap = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: w2.page.id,
      source: "USER",
      authorId: w2.user.id,
      force: true,
    });

    const tool = toolByName("restore_entity_version");
    await expect(
      tool.handler(
        { snapshotId: otherSnap!.id },
        { prisma, connection: makeConnection(w1.user.id, w1.workspace.id) },
      ),
    ).rejects.toThrow(/not found/i);
  });
});

describe("versions MCP tools — per-entity ACL", () => {
  it("list_entity_versions rejects a workspace member without edit access on a private page with 'forbidden'", async () => {
    // Seed: workspace W with owner U1 and a page that defaults to view-for-members.
    // Add U2 as a workspace MEMBER (not OWNER/ADMIN), then mark the page
    // private so members lose default access. canEditEntity → false → forbidden.
    const owner = await seedWorkspaceWithPage("acl1");
    // Add a second user as a workspace MEMBER (loses ADMIN bypass).
    const member = await prisma.user.create({
      data: {
        clerkId: `clerk_acl1_m`,
        email: `m_acl1@local`,
        name: "Member",
        updatedAt: new Date(),
      },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: owner.workspace.id, userId: member.id, role: "MEMBER" },
    });
    // member is a workspace MEMBER (not OWNER/ADMIN), not the page owner, and
    // has no explicit grant. checkPageAccess returns true only for view at
    // that point; edit returns false → canEditEntity → false → forbidden.

    const tool = toolByName("list_entity_versions");
    await expect(
      tool.handler(
        { entityType: "PAGE", entityId: owner.page.id },
        { prisma, connection: makeConnection(member.id, owner.workspace.id) },
      ),
    ).rejects.toThrow(/forbidden/i);
  });

  it("create_entity_checkpoint rejects a member lacking edit access with 'forbidden'", async () => {
    const owner = await seedWorkspaceWithPage("acl2");
    const member = await prisma.user.create({
      data: {
        clerkId: `clerk_acl2_m`,
        email: `m_acl2@local`,
        name: "Member",
        updatedAt: new Date(),
      },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: owner.workspace.id, userId: member.id, role: "MEMBER" },
    });

    const tool = toolByName("create_entity_checkpoint");
    await expect(
      tool.handler(
        { entityType: "PAGE", entityId: owner.page.id, label: "sneaky" },
        { prisma, connection: makeConnection(member.id, owner.workspace.id) },
      ),
    ).rejects.toThrow(/forbidden/i);

    const rows = await prisma.entitySnapshot.findMany({
      where: { entityId: owner.page.id, label: "sneaky" },
    });
    expect(rows.length).toBe(0);
  });
});
