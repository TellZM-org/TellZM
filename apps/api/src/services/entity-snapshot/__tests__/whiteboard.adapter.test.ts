/**
 * Tests for the Whiteboard snapshot adapter.
 *
 * The Whiteboard table backs two EntityKind values: WHITEBOARD (Excalidraw
 * canvas) and DIAGRAM (drawio). A single Prisma row distinguishes them via
 * `Whiteboard.kind`, so we export two adapter instances that share their
 * helpers and differ only in the `entityType` literal.
 *
 * Tests cover both adapters and pin the cross-kind invariant: the payload's
 * `entityType` is derived from the row's runtime `kind`, not from the
 * calling adapter. This guarantees a serialize result can be applied via
 * either adapter without losing fidelity.
 *
 * Uses real Prisma against the testcontainer Postgres (see vitest config +
 * global-setup.ts). Each test seeds its own Workspace + User + Whiteboard;
 * the global `beforeEach` truncates Workspace which cascades to Whiteboard.
 */
import { describe, it, expect, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { Scene } from "@axon/shared-types";
// THUMBNAIL_DIR is redirected to a writable temp dir in setup.ts (the default
// <api-cwd>/data/thumbnails is root-owned here); otherwise writeThumbnail EACCES.
import { prisma } from "../../../__tests__/setup.js";
import { whiteboardAdapter, diagramAdapter } from "../adapters/whiteboard.adapter.js";
import { writeThumbnail, deleteThumbnail } from "../../diagram/thumbnail-storage.service.js";
import { replaceWhiteboardScene } from "../../diagram/scene.service.js";
import { __resetDebounceForTests, recordSnapshot, restoreSnapshot, setSnapshotEmitter } from "../entity-snapshot.service.js";

// ─── Test fixture ──────────────────────────────────────────────────────────

function makeScene(overrides: Partial<Scene> = {}): Scene {
  return {
    shapes: [],
    connections: [],
    groups: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    schemaVersion: 1,
    ...overrides,
  };
}

async function seedWhiteboard(opts: {
  kind?: "whiteboard" | "diagram";
  soft?: boolean;
  title?: string;
  scene?: Scene;
  thumbnailSvg?: string | null;
} = {}) {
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
  const whiteboard = await prisma.whiteboard.create({
    data: {
      workspaceId: workspace.id,
      kind: opts.kind ?? "whiteboard",
      title: opts.title ?? "My Whiteboard",
      scene: (opts.scene ?? makeScene()) as Prisma.InputJsonValue,
      ownerId: user.id,
      deletedAt: opts.soft ? new Date() : null,
    },
  });
  // Thumbnails are file-based now (see thumbnail-storage.service). Provide
  // a way for tests to stage one without touching the DB. `null` means
  // "no thumbnail" — explicitly clear any pre-existing file with the same
  // id so each test starts from a clean state on disk.
  if (typeof opts.thumbnailSvg === "string") {
    await writeThumbnail(whiteboard.id, opts.thumbnailSvg);
  } else {
    await deleteThumbnail(whiteboard.id);
  }
  return { user, workspace, whiteboard };
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("whiteboardAdapter.serialize", () => {
  it("returns entityType WHITEBOARD for a kind=whiteboard row, with title/scene/thumbnail", async () => {
    const scene = makeScene({
      viewport: { x: 10, y: 20, zoom: 1.5 },
    });
    const { whiteboard } = await seedWhiteboard({
      kind: "whiteboard",
      title: "Canvas A",
      scene,
      thumbnailSvg: "<svg>thumb</svg>",
    });

    const snap = await whiteboardAdapter.serialize(prisma, whiteboard.id);

    expect(snap).not.toBeNull();
    expect(snap?.entityType).toBe("WHITEBOARD");
    expect(snap?.title).toBe("Canvas A");
    expect(snap?.thumbnailSvg).toBe("<svg>thumb</svg>");
    expect(snap?.scene).toEqual(scene);
  });

  it("returns null when the whiteboard does not exist", async () => {
    const snap = await whiteboardAdapter.serialize(prisma, "does-not-exist");
    expect(snap).toBeNull();
  });

  it("returns null when the whiteboard is soft-deleted", async () => {
    const { whiteboard } = await seedWhiteboard({ soft: true });
    const snap = await whiteboardAdapter.serialize(prisma, whiteboard.id);
    expect(snap).toBeNull();
  });
});

describe("diagramAdapter.serialize", () => {
  it("returns entityType DIAGRAM for a kind=diagram row, with title/scene/thumbnail", async () => {
    const scene = makeScene({ drawioXml: "<mxGraphModel/>" });
    const { whiteboard } = await seedWhiteboard({
      kind: "diagram",
      title: "Flow B",
      scene,
      thumbnailSvg: "<svg>flow</svg>",
    });

    const snap = await diagramAdapter.serialize(prisma, whiteboard.id);

    expect(snap).not.toBeNull();
    expect(snap?.entityType).toBe("DIAGRAM");
    expect(snap?.title).toBe("Flow B");
    expect(snap?.thumbnailSvg).toBe("<svg>flow</svg>");
    expect(snap?.scene).toEqual(scene);
  });
});

describe("cross-kind invariant", () => {
  it("payload entityType is driven by the row's runtime kind, not the calling adapter", async () => {
    // Seed a WHITEBOARD row.
    const { whiteboard } = await seedWhiteboard({ kind: "whiteboard" });

    // Call via the DIAGRAM adapter — payload still reports WHITEBOARD.
    const snap = await diagramAdapter.serialize(prisma, whiteboard.id);
    expect(snap).not.toBeNull();
    expect(snap?.entityType).toBe("WHITEBOARD");
  });
});

describe("apply round-trip", () => {
  it("serialize → mutate → apply → re-serialize equals original (whiteboard)", async () => {
    const scene = makeScene({
      viewport: { x: 100, y: 200, zoom: 2 },
    });
    const { whiteboard } = await seedWhiteboard({
      kind: "whiteboard",
      title: "Original Title",
      scene,
      thumbnailSvg: "<svg>original</svg>",
    });

    const original = await whiteboardAdapter.serialize(prisma, whiteboard.id);
    expect(original).not.toBeNull();

    // Mutate live state: change title, scene, thumbnail.
    await prisma.whiteboard.update({
      where: { id: whiteboard.id },
      data: {
        title: "Garbled",
        scene: makeScene({ viewport: { x: -999, y: -999, zoom: 0.1 } }) as Prisma.InputJsonValue,
      },
    });
    // Thumbnail mutation lives on disk now.
    await writeThumbnail(whiteboard.id, "<svg>garbled</svg>");

    // Apply the original snapshot through a transaction (mirrors how the
    // snapshot service will call apply).
    await prisma.$transaction(async (tx) => {
      await whiteboardAdapter.apply(tx, whiteboard.id, original!, prisma);
    });

    const restored = await whiteboardAdapter.serialize(prisma, whiteboard.id);
    expect(restored).not.toBeNull();
    expect(restored?.title).toBe(original!.title);
    expect(restored?.thumbnailSvg).toBe(original!.thumbnailSvg);
    expect(restored?.scene).toEqual(original!.scene);
    expect(restored?.entityType).toBe("WHITEBOARD");
  });
});

describe("whiteboardAdapter.resolveWorkspaceId", () => {
  it("returns the Whiteboard's workspaceId", async () => {
    const { workspace, whiteboard } = await seedWhiteboard({ kind: "whiteboard" });
    const wsId = await whiteboardAdapter.resolveWorkspaceId(prisma, whiteboard.id);
    expect(wsId).toBe(workspace.id);
  });

  it("returns null for a missing whiteboardId", async () => {
    const wsId = await whiteboardAdapter.resolveWorkspaceId(prisma, "does-not-exist");
    expect(wsId).toBeNull();
  });

  it("returns null for a soft-deleted whiteboard", async () => {
    const { whiteboard } = await seedWhiteboard({ soft: true });
    const wsId = await whiteboardAdapter.resolveWorkspaceId(prisma, whiteboard.id);
    expect(wsId).toBeNull();
  });
});

describe("diagramAdapter.resolveWorkspaceId", () => {
  it("returns the Whiteboard's workspaceId (via the diagram adapter export path)", async () => {
    const { workspace, whiteboard } = await seedWhiteboard({ kind: "diagram" });
    const wsId = await diagramAdapter.resolveWorkspaceId(prisma, whiteboard.id);
    expect(wsId).toBe(workspace.id);
  });
});

describe("restoring a version while others have the board open", () => {
  it.each([
    ["whiteboard", "WHITEBOARD", "whiteboard:scene_changed"],
    ["diagram", "DIAGRAM", "whiteboard:drawio_resync"],
  ] as const)("a %s: they are told, and their older state cannot undo it", async (kind, entityType, event) => {
    const { user, whiteboard } = await seedWhiteboard({ kind, scene: makeScene({ drawioXml: "<old/>" }) });
    const old = await recordSnapshot(prisma, { entityType, entityId: whiteboard.id, source: "USER", authorId: user.id, force: true });
    const save = (xml: string, ifRevision: number) =>
      replaceWhiteboardScene(prisma, { userId: user.id }, whiteboard.id, makeScene({ drawioXml: xml }), ifRevision);
    expect(await save("<new/>", 0)).toMatchObject({ ok: true, data: { revision: 1 } });

    const emitted = vi.fn();
    setSnapshotEmitter(emitted);
    try {
      await restoreSnapshot(prisma, old!.id, user.id);
    } finally {
      setSnapshotEmitter(null);
    }

    expect(emitted).toHaveBeenCalledWith(event, `whiteboard:${whiteboard.id}`, expect.objectContaining({ whiteboardId: whiteboard.id }));
    expect(await save("<newer/>", 1)).toMatchObject({ ok: false, error: { code: "STALE_SCENE" } });
    expect(await prisma.whiteboard.findUnique({ where: { id: whiteboard.id } })).toMatchObject({ scene: { drawioXml: "<old/>" }, sceneRevision: 2 });
    __resetDebounceForTests();
  });
});
