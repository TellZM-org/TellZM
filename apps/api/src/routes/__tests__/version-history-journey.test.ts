/**
 * End-to-end journey test for the entity version-history feature (T23).
 *
 * The spec called for a Playwright browser e2e at apps/web/e2e/version-history.spec.ts,
 * but apps/web has no playwright config or e2e harness today. The plan
 * explicitly allowed falling back to an integration test when the e2e
 * infrastructure isn't present — so this file exercises the full
 * create → mutate → checkpoint → restore round-trip at the API layer
 * using the same testcontainer Postgres that the rest of the API tests
 * already lean on (see global-setup.ts).
 *
 * Strategy:
 *   1. Mount the REAL versions.route.ts against a minimal Fastify app
 *      decorated with the REAL prisma client (no service mocks — this
 *      is the integration variant of versions.route.test.ts, which does
 *      the same setup but with everything mocked).
 *   2. Seed a workspace + owner-user + page + two blocks.
 *   3. POST /page/:id/versions with `{ label: "v1" }` — explicit checkpoint
 *      (the route forces `force: true` internally, no 30s debounce wait).
 *   4. Mutate the page title + replace blocks directly via Prisma.
 *   5. POST /page/:id/versions with `{ label: "v2" }`.
 *   6. GET /page/:id/versions — assert the list has ≥ 2 checkpoints.
 *   7. POST /versions/:v1Id/restore — assert the response carries a new
 *      HEAD snapshot whose label starts with `restore:from-seq-`.
 *   8. Re-read the page via Prisma and assert title + block contents
 *      match the v1 payload.
 *   9. List versions again; assert a `pre-restore:*` row was inserted
 *      and the new HEAD's label is `restore:from-seq-<v1-sequence>`.
 *
 * The auth model is satisfied by giving the test user a `preHandler`
 * that sets `request.user = { id }` from an `x-test-user` header — same
 * trick versions.route.test.ts uses. The route's canEditEntity check
 * runs for REAL against the real prisma, so we must seed a real
 * workspace member with the right ownership chain.
 */
import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { __drainPrunesForTests } from "../../services/entity-snapshot/entity-snapshot.service.js";

// Import the route under test AFTER the test file is loaded (no vi.mock here —
// we want the real service module so we hit prisma end-to-end).
const { default: versionsRoute } = await import("../versions.route.js");

// ─── App builder ───────────────────────────────────────────────────────────

/**
 * Build a minimal Fastify app that:
 *   - decorates with the REAL prisma testcontainer client,
 *   - mounts the REAL versions.route.ts (no service mocking),
 *   - injects the auth identity via an `x-test-user` header preHandler.
 */
function buildApp() {
  const app = Fastify();

  app.decorateRequest("user", null);
  app.addHook("preHandler", async (request) => {
    const u = request.headers["x-test-user"];
    if (typeof u === "string" && u) {
      (request as unknown as { user: { id: string } }).user = { id: u };
    }
  });

  // Real prisma — not a stub. The route's restoreSnapshot/PATCH/DELETE
  // handlers call fastify.prisma.entitySnapshot.findUnique to discover
  // entityType+entityId before invoking canEditEntity; that lookup must
  // hit the actual rows we seed below.
  app.decorate("prisma", prisma as never);

  app.register(versionsRoute);
  return app;
}

/**
 * Seed a fresh workspace + owner-user + page with two paragraph blocks.
 * Uses a per-test random suffix so two runs in the same vitest session
 * don't collide on the workspace `slug` unique constraint.
 */
async function seedPageWithBlocks() {
  const suf = Math.random().toString(36).slice(2);
  const user = await prisma.user.create({
    data: {
      clerkId: `clerk_${suf}`,
      email: `u_${suf}@local`,
      name: "Journey Test User",
      updatedAt: new Date(),
    },
  });
  const co = await prisma.company.create({
    data: { name: "Journey Co", slug: `journey-co-${suf}` },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: "Journey Workspace",
      slug: `ws-${suf}`,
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
      title: "v1 title",
      ownerId: user.id,
    },
  });
  await prisma.pageBlock.createMany({
    data: [
      {
        pageId: page.id,
        type: "paragraph",
        content: { text: "Hello" } as Prisma.InputJsonValue,
        props: {} as Prisma.InputJsonValue,
        position: 1,
        createdById: user.id,
      },
      {
        pageId: page.id,
        type: "paragraph",
        content: { text: "World" } as Prisma.InputJsonValue,
        props: {} as Prisma.InputJsonValue,
        position: 2,
        createdById: user.id,
      },
    ],
  });
  return { user, workspace, page };
}

// ─── Test ──────────────────────────────────────────────────────────────────

describe("entity version history — full journey", () => {
  it("create → checkpoint v1 → mutate → checkpoint v2 → restore v1 round-trip", async () => {
    const { user, page } = await seedPageWithBlocks();
    const app = buildApp();
    await app.ready();

    // ─── 1. Checkpoint v1 via the REST route ───────────────────────────────
    //
    // The route forces `force: true` internally, so this is synchronous and
    // we don't need to drain a debounced flush.
    const v1Res = await app.inject({
      method: "POST",
      url: `/page/${page.id}/versions`,
      headers: { "x-test-user": user.id },
      payload: { label: "v1" },
    });
    expect(v1Res.statusCode).toBe(201);
    const v1Body = v1Res.json();
    expect(v1Body.success).toBe(true);
    const v1Id: string = v1Body.data.id;
    const v1Sequence: number = v1Body.data.sequence;
    expect(v1Id).toBeTruthy();
    expect(v1Sequence).toBe(1);
    // recordSnapshot's return DTO is metadata-light (`{ id, sequence }`) — the
    // full label is observable via GET list (asserted in step 4).

    // Drain any inline prune so the next steps see a clean state.
    await __drainPrunesForTests();

    // ─── 2. Mutate the page state (simulates a user edit) ──────────────────
    //
    // We bypass the page service here and write straight to prisma — the
    // contract is "whatever shape the entity has when checkpoint v2 is
    // recorded is what gets snapshotted", not "the snapshot service
    // observes every edit".
    await prisma.page.update({
      where: { id: page.id },
      data: { title: "v2 title (changed)" },
    });
    await prisma.pageBlock.deleteMany({ where: { pageId: page.id } });
    await prisma.pageBlock.createMany({
      data: [
        {
          pageId: page.id,
          type: "heading",
          content: { text: "Different content" } as Prisma.InputJsonValue,
          props: { level: 1 } as Prisma.InputJsonValue,
          position: 1,
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "Block 2 v2" } as Prisma.InputJsonValue,
          props: {} as Prisma.InputJsonValue,
          position: 2,
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "Block 3 v2" } as Prisma.InputJsonValue,
          props: {} as Prisma.InputJsonValue,
          position: 3,
          createdById: user.id,
        },
      ],
    });

    // ─── 3. Checkpoint v2 via the REST route ───────────────────────────────
    const v2Res = await app.inject({
      method: "POST",
      url: `/page/${page.id}/versions`,
      headers: { "x-test-user": user.id },
      payload: { label: "v2" },
    });
    expect(v2Res.statusCode).toBe(201);
    const v2Body = v2Res.json();
    expect(v2Body.data.sequence).toBe(2);
    expect(v2Body.data.id).toBeTruthy();
    await __drainPrunesForTests();

    // ─── 4. List versions — assert ≥ 2 checkpoints visible ────────────────
    //
    // The list endpoint returns newest-first. We seeded two explicit
    // checkpoints; any additional rows (e.g. inline page-block hooks that
    // recorded debounced snapshots) would only ADD to the count, never
    // subtract, so `>=` is the safe assertion.
    const listRes = await app.inject({
      method: "GET",
      url: `/page/${page.id}/versions`,
      headers: { "x-test-user": user.id },
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json();
    expect(listBody.success).toBe(true);
    expect(listBody.data.items.length).toBeGreaterThanOrEqual(2);

    // The two user-labelled checkpoints must both appear in the list.
    const labelsInList = listBody.data.items.map(
      (r: { label: string | null }) => r.label,
    );
    expect(labelsInList).toContain("v1");
    expect(labelsInList).toContain("v2");

    // ─── 5. Restore v1 ─────────────────────────────────────────────────────
    const restoreRes = await app.inject({
      method: "POST",
      url: `/versions/${v1Id}/restore`,
      headers: { "x-test-user": user.id },
    });
    expect(restoreRes.statusCode).toBe(200);
    const restoreBody = restoreRes.json();
    expect(restoreBody.success).toBe(true);
    const newHead = restoreBody.data.newSnapshot;
    expect(newHead).toBeDefined();
    expect(newHead.id).toBeTruthy();
    // SnapshotInsertResult is the same `{ id, sequence }` DTO that recordSnapshot
    // returns — labels surface in the list endpoint, asserted in step 7.
    expect(typeof newHead.sequence).toBe("number");
    await __drainPrunesForTests();

    // ─── 6. Verify entity state matches v1 ─────────────────────────────────
    //
    // The restored page should carry the title we used at v1 and the two
    // original "Hello"/"World" paragraphs in order.
    const restoredPage = await prisma.page.findUnique({
      where: { id: page.id },
      select: { title: true },
    });
    expect(restoredPage).not.toBeNull();
    expect(restoredPage!.title).toBe("v1 title");

    const restoredBlocks = await prisma.pageBlock.findMany({
      where: { pageId: page.id },
      orderBy: { position: "asc" },
      select: { type: true, content: true, position: true },
    });
    expect(restoredBlocks).toHaveLength(2);
    expect(restoredBlocks[0]!.type).toBe("paragraph");
    // Restored rows are stored in the canonical document form (spec 079).
    expect(restoredBlocks[0]!.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "Hello" }] });
    expect(restoredBlocks[1]!.type).toBe("paragraph");
    expect(restoredBlocks[1]!.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "World" }] });

    // ─── 7. Verify snapshot history side-effects ───────────────────────────
    //
    // After the restore we should now see:
    //   - the original v1 checkpoint,
    //   - the v2 checkpoint,
    //   - a SYSTEM pre-restore safety snapshot (label: `pre-restore:<v1Id>`),
    //   - a USER post-restore HEAD (label: `restore:from-seq-<v1Sequence>`).
    const finalListRes = await app.inject({
      method: "GET",
      url: `/page/${page.id}/versions`,
      headers: { "x-test-user": user.id },
    });
    expect(finalListRes.statusCode).toBe(200);
    const finalItems = finalListRes.json().data.items as Array<{
      id: string;
      label: string | null;
      source: string;
      sequence: number;
    }>;

    // A pre-restore safety row must exist for this exact restore target.
    const preRestore = finalItems.find((r) => r.label === `pre-restore:${v1Id}`);
    expect(preRestore, "pre-restore safety snapshot must be recorded").toBeDefined();
    expect(preRestore!.source).toBe("SYSTEM");

    // The restore marker (new HEAD) must exist with the expected label and
    // be the highest sequence (the list is newest-first, so it's at index 0
    // unless a debounced post-restore snapshot also fired — which would
    // still leave the restore marker among the top rows).
    const restoreMarker = finalItems.find(
      (r) => r.label === `restore:from-seq-${v1Sequence}`,
    );
    expect(restoreMarker, "restore:from-seq-* marker must be the new HEAD").toBeDefined();
    expect(restoreMarker!.source).toBe("USER");
    expect(restoreMarker!.id).toBe(newHead.id);

    // Both pre-existing labelled checkpoints survive.
    const allLabels = finalItems.map((r) => r.label);
    expect(allLabels).toContain("v1");
    expect(allLabels).toContain("v2");

    await app.close();
  });
});
