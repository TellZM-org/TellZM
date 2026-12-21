/**
 * Route-level contract tests for versions.route.ts.
 *
 * We mock the entity-snapshot service module + the canEditEntity helper so
 * the tests stay focused on the route's responsibilities: auth gating,
 * entityType validation, status-code mapping, and call wiring.
 *
 * Pattern mirrors apps/api/src/routes/__tests__/calendar.route.test.ts —
 * minimal Fastify instance with a stub `prisma` decorator and a `preHandler`
 * that reads x-test-user as the auth identity.
 */
import { describe, expect, it, beforeEach, vi } from "vitest";
import Fastify from "fastify";

// ─── Mocks ─────────────────────────────────────────────────────────────────

const svcMock = {
  listSnapshots: vi.fn(),
  getSnapshot: vi.fn(),
  recordSnapshot: vi.fn(),
  restoreSnapshot: vi.fn(),
  setSnapshotPinned: vi.fn(),
  relabelSnapshot: vi.fn(),
  deleteSnapshot: vi.fn(),
};

vi.mock("../../services/entity-snapshot/entity-snapshot.service.js", () => svcMock);

const canEditEntityMock = vi.fn();
vi.mock("../../services/entity-snapshot/permissions.js", () => ({
  canEditEntity: (...args: unknown[]) => canEditEntityMock(...args),
  checkEntityEditAccess: async (...args: unknown[]) => {
    const res = await canEditEntityMock(...args);
    if (res === "NOT_FOUND" || res === "FORBIDDEN" || res === "ALLOWED") return res;
    return res ? "ALLOWED" : "FORBIDDEN";
  },
}));

// Import AFTER vi.mock so the route picks up the mocked module.
const { default: versionsRoute } = await import("../versions.route.js");

// ─── Fixture ───────────────────────────────────────────────────────────────

type StubSnapshot = { id: string; entityType: string; entityId: string } | null;

function buildApp(opts: { snapshot?: StubSnapshot } = {}) {
  const app = Fastify();

  app.decorateRequest("user", null);
  app.addHook("preHandler", async (request) => {
    const u = request.headers["x-test-user"];
    if (typeof u === "string" && u) {
      (request as unknown as { user: { id: string } }).user = { id: u };
    }
  });

  // Minimal prisma stub — only the entitySnapshot.findUnique used by the
  // restore/patch/delete routes to look up entityType+entityId before
  // calling canEditEntity. canEditEntity itself is mocked, so we don't need
  // to stub page/whiteboard/workflow lookups.
  const prismaStub = {
    entitySnapshot: {
      findUnique: async () => opts.snapshot ?? null,
    },
  };
  app.decorate("prisma", prismaStub as never);

  app.register(versionsRoute);
  return app;
}

beforeEach(() => {
  svcMock.listSnapshots.mockReset();
  svcMock.getSnapshot.mockReset();
  svcMock.recordSnapshot.mockReset();
  svcMock.restoreSnapshot.mockReset();
  svcMock.setSnapshotPinned.mockReset();
  svcMock.relabelSnapshot.mockReset();
  svcMock.deleteSnapshot.mockReset();
  canEditEntityMock.mockReset();
});

// ─── 1. GET list ───────────────────────────────────────────────────────────

describe("GET /:entityType/:entityId/versions — list", () => {
  it("401 when no auth", async () => {
    const app = buildApp();
    await app.ready();
    const r = await app.inject({ method: "GET", url: "/page/p1/versions" });
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe("UNAUTHORIZED");
  });

  it("400 when entityType is unknown", async () => {
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/banana/x1/versions",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("BAD_REQUEST");
  });

  it("403 when user lacks edit access (different workspace)", async () => {
    canEditEntityMock.mockResolvedValueOnce(false);
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/page/p1/versions",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe("FORBIDDEN");
  });

  it("200 returns items array (newest-first) with nextCursor", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.listSnapshots.mockResolvedValueOnce({
      items: [
        { id: "s2", sequence: 2, createdAt: "2026-05-25T10:00:00Z" },
        { id: "s1", sequence: 1, createdAt: "2026-05-24T10:00:00Z" },
      ],
      nextCursor: null,
    });
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/page/p1/versions?limit=20",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(2);
    expect(body.data.items[0].id).toBe("s2");
    expect(svcMock.listSnapshots).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ entityType: "PAGE", entityId: "p1", limit: 20 }),
    );
  });

  it("200 + falls back to default page size on garbage ?limit=abc (no NaN crash)", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.listSnapshots.mockResolvedValueOnce({ items: [], nextCursor: null });
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/page/p1/versions?limit=abc",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    // listSnapshots called WITHOUT a `limit` key — the service applies its
    // own default (20). NaN must NOT leak into the call.
    const callArgs = svcMock.listSnapshots.mock.calls[0]![1] as { limit?: number };
    expect(callArgs.limit).toBeUndefined();
  });

  it("200 + falls back to default on zero/negative ?limit=0 (rejected by schema)", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.listSnapshots.mockResolvedValueOnce({ items: [], nextCursor: null });
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/page/p1/versions?limit=0",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    const callArgs = svcMock.listSnapshots.mock.calls[0]![1] as { limit?: number };
    expect(callArgs.limit).toBeUndefined();
  });
});

// ─── 2. GET one ────────────────────────────────────────────────────────────

describe("GET /:entityType/:entityId/versions/:snapshotId — one", () => {
  it("200 returns the snapshot with payload", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.getSnapshot.mockResolvedValueOnce({
      id: "s1",
      entityType: "PAGE",
      entityId: "p1",
      payload: { kind: "PAGE", blocks: [] },
    });
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/page/p1/versions/s1",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ id: "s1", payload: { kind: "PAGE" } });
  });

  it("a workflow version shows its web-call header values masked, never the stored text (T126 item 2)", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.getSnapshot.mockResolvedValueOnce({
      id: "s2",
      entityType: "WORKFLOW",
      entityId: "w1",
      payload: {
        entityType: "WORKFLOW",
        workflow: { name: "W", description: null, isActive: false, projectId: null },
        rules: [
          {
            id: "r1",
            sortOrder: 0,
            trigger: { type: "task.created", config: {} },
            conditions: { match: "all", items: [] },
            isActive: false,
            triggerType: "task.created",
            steps: [
              {
                id: "call",
                kind: "action",
                type: "http.request",
                config: {
                  method: "POST",
                  url: "https://example.com/hook",
                  headers: [{ name: "X-Api-Key", value: "enc:c2VjcmV0c2VjcmV0c2VjcmV0" }],
                },
                stopOnError: true,
              },
            ],
          },
        ],
      },
    });
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/workflow/w1/versions/s2",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    const shownHeaders = r.json().data.payload.rules[0].steps[0].config.headers;
    expect(shownHeaders).toEqual([{ name: "X-Api-Key", value: "__unchanged__" }]);
    expect(r.body).not.toContain("c2VjcmV0c2VjcmV0c2VjcmV0");
  });

  it("404 when snapshot missing", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.getSnapshot.mockResolvedValueOnce(null);
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/page/p1/versions/missing",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(404);
  });
});

// ─── 3. POST checkpoint ────────────────────────────────────────────────────

describe("POST /:entityType/:entityId/versions — checkpoint", () => {
  it("201 returns the new snapshot", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.recordSnapshot.mockResolvedValueOnce({ id: "s3", sequence: 3 });
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/page/p1/versions",
      headers: { "x-test-user": "u1" },
      payload: { label: "My checkpoint" },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().data).toMatchObject({ id: "s3", sequence: 3 });
    expect(svcMock.recordSnapshot).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        entityType: "PAGE",
        entityId: "p1",
        source: "USER",
        authorId: "u1",
        label: "My checkpoint",
        force: true,
      }),
    );
    // No pin call because `pinned` wasn't set.
    expect(svcMock.setSnapshotPinned).not.toHaveBeenCalled();
  });

  it("201 + pin when pinned: true is in the body — response reflects isPinned: true", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.recordSnapshot.mockResolvedValueOnce({ id: "s4", sequence: 4 });
    svcMock.setSnapshotPinned.mockResolvedValueOnce({
      id: "s4",
      sequence: 4,
      label: "Big release",
      isPinned: true,
    });
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/page/p1/versions",
      headers: { "x-test-user": "u1" },
      payload: { label: "Big release", pinned: true },
    });
    expect(r.statusCode).toBe(201);
    expect(svcMock.setSnapshotPinned).toHaveBeenCalledWith(expect.anything(), "s4", true);
    // The response MUST reflect the pin — clients shouldn't see isPinned:
    // false on a row they just asked to be pinned.
    expect(r.json().data).toMatchObject({ id: "s4", isPinned: true });
  });

  it("201 + pin — falls back to the unpinned row if setSnapshotPinned returns null", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.recordSnapshot.mockResolvedValueOnce({ id: "s5", sequence: 5 });
    svcMock.setSnapshotPinned.mockResolvedValueOnce(null); // row vanished mid-request
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/page/p1/versions",
      headers: { "x-test-user": "u1" },
      payload: { pinned: true },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().data).toMatchObject({ id: "s5" });
  });

  it("404 when entity is missing or soft-deleted", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.recordSnapshot.mockResolvedValueOnce(null);
    const app = buildApp();
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/page/missing/versions",
      headers: { "x-test-user": "u1" },
      payload: {},
    });
    expect(r.statusCode).toBe(404);
  });
});

// ─── 4. POST restore ───────────────────────────────────────────────────────

describe("POST /versions/:snapshotId/restore", () => {
  it("200 returns the new HEAD snapshot", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.restoreSnapshot.mockResolvedValueOnce({
      newSnapshot: { id: "s99", sequence: 99 },
    });
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/versions/s1/restore",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.newSnapshot.id).toBe("s99");
  });

  it("404 when snapshotId missing (the entitySnapshot lookup is null)", async () => {
    const app = buildApp({ snapshot: null });
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/versions/missing/restore",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe("NOT_FOUND");
  });

  it("404 when restoreSnapshot throws 'Snapshot not found' (race)", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.restoreSnapshot.mockRejectedValueOnce(new Error("Snapshot not found"));
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/versions/s1/restore",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe("NOT_FOUND");
    expect(r.json().error.message).toBe("Snapshot not found");
  });

  it("409 when restoreSnapshot throws post-restore capture failure (concurrent delete)", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.restoreSnapshot.mockRejectedValueOnce(
      new Error(
        "Failed to capture post-restore snapshot — entity may have been deleted concurrently",
      ),
    );
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/versions/s1/restore",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("CONFLICT");
    // The client-facing message is the STABLE one — no raw err.message leak.
    expect(r.json().error.message).toMatch(/deleted concurrently/);
  });

  it("500 INTERNAL with generic message on unknown throws (no err.message leak)", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    // An unanticipated error from deep inside the adapter stack. The route
    // must log it server-side and return a generic message — never leak the
    // raw error to the client.
    svcMock.restoreSnapshot.mockRejectedValueOnce(
      new Error("ECONNREFUSED something internal stack trace"),
    );
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    // Silence the expected console.error so the test output stays clean.
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await app.inject({
      method: "POST",
      url: "/versions/s1/restore",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(500);
    expect(r.json().error.code).toBe("INTERNAL");
    expect(r.json().error.message).toBe("Internal error");
    expect(r.json().error.message).not.toMatch(/ECONNREFUSED/);
    // The error was logged server-side.
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("403 when actor lacks edit access on the target entity", async () => {
    canEditEntityMock.mockResolvedValueOnce(false);
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/versions/s1/restore",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(403);
  });
});

// ─── 5. PATCH rename / pin ─────────────────────────────────────────────────

describe("PATCH /versions/:snapshotId", () => {
  it("200 relabels", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.relabelSnapshot.mockResolvedValueOnce({ id: "s1", label: "Renamed" });
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "PATCH",
      url: "/versions/s1",
      headers: { "x-test-user": "u1" },
      payload: { label: "Renamed" },
    });
    expect(r.statusCode).toBe(200);
    expect(svcMock.relabelSnapshot).toHaveBeenCalledWith(expect.anything(), "s1", "Renamed");
  });

  it("200 pins", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.setSnapshotPinned.mockResolvedValueOnce({ id: "s1", isPinned: true });
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "PATCH",
      url: "/versions/s1",
      headers: { "x-test-user": "u1" },
      payload: { isPinned: true },
    });
    expect(r.statusCode).toBe(200);
    expect(svcMock.setSnapshotPinned).toHaveBeenCalledWith(expect.anything(), "s1", true);
  });

  it("200 relabels AND pins — response reflects BOTH fields (re-fetched via getSnapshot)", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.relabelSnapshot.mockResolvedValueOnce({ id: "s1", label: "X", isPinned: false });
    // setSnapshotPinned would normally return the row with both writes, but
    // the route re-fetches via getSnapshot when BOTH fields were sent so the
    // response is guaranteed-consistent regardless of return-value ordering.
    svcMock.setSnapshotPinned.mockResolvedValueOnce({ id: "s1", isPinned: true, label: "X" });
    svcMock.getSnapshot.mockResolvedValueOnce({
      id: "s1",
      sequence: 1,
      label: "X",
      isPinned: true,
      payload: { kind: "PAGE", blocks: [] },
    });
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "PATCH",
      url: "/versions/s1",
      headers: { "x-test-user": "u1" },
      payload: { label: "X", isPinned: true },
    });
    expect(r.statusCode).toBe(200);
    expect(svcMock.relabelSnapshot).toHaveBeenCalled();
    expect(svcMock.setSnapshotPinned).toHaveBeenCalled();
    expect(svcMock.getSnapshot).toHaveBeenCalledWith(expect.anything(), "s1");
    // BOTH fields must be in the response.
    const data = r.json().data;
    expect(data).toMatchObject({ id: "s1", label: "X", isPinned: true });
    // The PATCH response is metadata-only — no payload key.
    expect(data.payload).toBeUndefined();
  });

  it("404 when snapshot missing", async () => {
    const app = buildApp({ snapshot: null });
    await app.ready();
    const r = await app.inject({
      method: "PATCH",
      url: "/versions/missing",
      headers: { "x-test-user": "u1" },
      payload: { label: "X" },
    });
    expect(r.statusCode).toBe(404);
  });
});

// ─── 6. DELETE ─────────────────────────────────────────────────────────────

describe("DELETE /versions/:snapshotId", () => {
  it("204 on success", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.deleteSnapshot.mockResolvedValueOnce(undefined);
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "DELETE",
      url: "/versions/s1",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(204);
  });

  it("409 on pinned snapshot (service throws)", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.deleteSnapshot.mockRejectedValueOnce(new Error("Cannot delete a pinned snapshot"));
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "DELETE",
      url: "/versions/s1",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("CONFLICT");
  });

  it("409 on pre-restore safety snapshot (service throws)", async () => {
    canEditEntityMock.mockResolvedValueOnce(true);
    svcMock.deleteSnapshot.mockRejectedValueOnce(
      new Error("Cannot delete a pre-restore safety snapshot"),
    );
    const app = buildApp({ snapshot: { id: "s1", entityType: "PAGE", entityId: "p1" } });
    await app.ready();
    const r = await app.inject({
      method: "DELETE",
      url: "/versions/s1",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(409);
  });

  it("404 when snapshot missing", async () => {
    const app = buildApp({ snapshot: null });
    await app.ready();
    const r = await app.inject({
      method: "DELETE",
      url: "/versions/missing",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(404);
  });
});
