import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import Fastify from "fastify";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import pagesRoute from "../pages.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  runControls,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld, HarnessResponse } from "./authz-harness.js";

/**
 * Cross-workspace access control on the secondary Pages REST routes.
 *
 * The core page CRUD gates every by-id op with checkPageAccess (membership-
 * aware, fail-closed). But six later-added handlers skipped it and called a
 * service that does not scope by workspace, so any signed-in user could act on
 * another workspace's data by id: restore a deleted page, read or delete a
 * form block's submissions, and read or overwrite a synced block's canonical
 * content. These tests authenticate a real user who is NOT a member of the
 * target workspace — the exact situation the guard must refuse.
 *
 * The OUTSIDER assertions are the discriminating ones; the INSIDER controls
 * prove the guard does not over-reject legitimate access.
 */

let insider: string, outsider: string, wsId: string;
let activePageId: string, deletedPageId: string, formBlockId: string, canonicalBlockId: string, submissionId: string;
let actingUserId = "";

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
  });
  await app.register(pagesRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  await prisma.notification.deleteMany({});
  await prisma.formSubmission.deleteMany({});
  await prisma.syncedBlockRef.deleteMany({});
  await prisma.pageBlock.deleteMany({});
  await prisma.pagePermission.deleteMany({});
  await prisma.page.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  insider = (await prisma.user.create({
    data: { clerkId: "user_in", email: "insider@example.com", name: "Insider" },
  })).id;
  outsider = (await prisma.user.create({
    data: { clerkId: "user_out", email: "outsider@example.com", name: "Outsider" },
  })).id;

  const company = await prisma.company.create({ data: { name: "Acme", slug: `acme-${Date.now()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "Private", slug: `private-${Date.now()}`, companyId: company.id },
  });
  wsId = ws.id;
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: insider, role: "OWNER", isActive: true },
  });

  const active = await prisma.page.create({
    data: { workspaceId: wsId, ownerId: insider, title: "Active", status: "draft" },
  });
  activePageId = active.id;
  const deleted = await prisma.page.create({
    data: { workspaceId: wsId, ownerId: insider, title: "Deleted", status: "draft", deletedAt: new Date(), deletedById: insider },
  });
  deletedPageId = deleted.id;

  formBlockId = (await prisma.pageBlock.create({
    data: { pageId: activePageId, type: "form", content: {}, props: { targetType: "none", targetId: "none", fields: [] }, position: 0, createdById: insider },
  })).id;
  canonicalBlockId = (await prisma.pageBlock.create({
    data: { pageId: activePageId, type: "paragraph", content: { text: "canonical" }, props: {}, position: 1, createdById: insider },
  })).id;
  submissionId = (await prisma.formSubmission.create({
    data: { pageId: activePageId, blockId: formBlockId, submitterId: insider, values: {}, targetType: "none", targetId: "none" },
  })).id;
});

describe("pages REST — secondary routes enforce workspace membership", () => {
  it("restore: refuses an outsider (page stays deleted) and allows the member", async () => {
    actingUserId = outsider;
    let app = await buildApp();
    const bad = await app.inject({ method: "POST", url: `/pages/${deletedPageId}/restore` });
    expect(bad.statusCode).not.toBe(200);
    await app.close();
    const stillDeleted = await prisma.page.findUnique({ where: { id: deletedPageId }, select: { deletedAt: true } });
    expect(stillDeleted?.deletedAt).not.toBeNull();

    actingUserId = insider;
    app = await buildApp();
    const ok = await app.inject({ method: "POST", url: `/pages/${deletedPageId}/restore` });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("listSubmissions: refuses an outsider and allows the member", async () => {
    actingUserId = outsider;
    let app = await buildApp();
    const bad = await app.inject({ method: "GET", url: `/pages/${activePageId}/blocks/${formBlockId}/submissions` });
    expect(bad.statusCode).not.toBe(200);
    await app.close();

    actingUserId = insider;
    app = await buildApp();
    const ok = await app.inject({ method: "GET", url: `/pages/${activePageId}/blocks/${formBlockId}/submissions` });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("deleteSubmission: refuses an outsider (submission survives) and allows the member", async () => {
    actingUserId = outsider;
    let app = await buildApp();
    const bad = await app.inject({ method: "DELETE", url: `/pages/${activePageId}/blocks/${formBlockId}/submissions/${submissionId}` });
    expect(bad.statusCode).not.toBe(200);
    await app.close();
    const survived = await prisma.formSubmission.findUnique({ where: { id: submissionId } });
    expect(survived).not.toBeNull();

    actingUserId = insider;
    app = await buildApp();
    const ok = await app.inject({ method: "DELETE", url: `/pages/${activePageId}/blocks/${formBlockId}/submissions/${submissionId}` });
    expect(ok.statusCode).toBe(200);
    await app.close();
    const gone = await prisma.formSubmission.findUnique({ where: { id: submissionId } });
    expect(gone).toBeNull();
  });

  it("updateCanonical: refuses an outsider (content unchanged) and allows the member", async () => {
    actingUserId = outsider;
    let app = await buildApp();
    const bad = await app.inject({
      method: "PATCH",
      url: `/synced-blocks/${canonicalBlockId}`,
      payload: { content: { text: "PWNED" } },
    });
    expect(bad.statusCode).not.toBe(200);
    await app.close();
    const block = await prisma.pageBlock.findUnique({ where: { id: canonicalBlockId }, select: { content: true } });
    expect((block?.content as { text?: string })?.text).toBe("canonical");

    actingUserId = insider;
    app = await buildApp();
    const ok = await app.inject({
      method: "PATCH",
      url: `/synced-blocks/${canonicalBlockId}`,
      payload: { content: { text: "updated" } },
    });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("listHosts: refuses an outsider and allows the member", async () => {
    actingUserId = outsider;
    let app = await buildApp();
    const bad = await app.inject({ method: "GET", url: `/synced-blocks/${canonicalBlockId}/hosts` });
    expect(bad.statusCode).not.toBe(200);
    await app.close();

    actingUserId = insider;
    app = await buildApp();
    const ok = await app.inject({ method: "GET", url: `/synced-blocks/${canonicalBlockId}/hosts` });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("submitForm: refuses an outsider and allows the member", async () => {
    actingUserId = outsider;
    let app = await buildApp();
    const bad = await app.inject({
      method: "POST",
      url: `/pages/${activePageId}/blocks/${formBlockId}/submit`,
      payload: { values: {} },
    });
    expect(bad.statusCode).not.toBe(201);
    expect(bad.statusCode).not.toBe(200);
    await app.close();
    // no submission was created for the outsider
    const count = await prisma.formSubmission.count({ where: { pageId: activePageId, blockId: formBlockId } });
    expect(count).toBe(1); // only the beforeEach seed

    actingUserId = insider;
    app = await buildApp();
    const ok = await app.inject({
      method: "POST",
      url: `/pages/${activePageId}/blocks/${formBlockId}/submit`,
      payload: { values: {} },
    });
    expect(ok.statusCode).toBe(201);
    await app.close();
  });
});

// ─── Spec 078 / T029 — the eight partial holes of pages.route.ts ────────────
//
// Every handler below already runs checkPageAccess(pageId, ...) — the page's
// own permission model — on the :pageId in the URL. The hole is the OTHER id
// each handler acts on: it is never verified to belong to that page or to that
// page's workspace:
//
//   PATCH  /pages/:pageId/blocks/:blockId            block not checked against the page
//   DELETE /pages/:pageId/blocks/:blockId            block not checked against the page
//   POST   /pages/:pageId/blocks/reorder             body block ids not checked
//   POST   /pages/:pageId/permissions                body subject not workspace-checked
//   DELETE /pages/:pageId/permissions/:permissionId  permission row not checked against the page
//   POST   /pages/:pageId/blocks/sync-ref            canonical block not workspace-checked
//   POST   /pages/:pageId/move                       destination not reach-checked
//   POST   /pages/:pageId/blocks/:blockId/execute    button's update_record target not scoped
//
// So a caller who may edit their OWN page — the owner of workspace B, or a
// demo-session user in their own sandbox — reaches workspace A's rows by
// passing A's id under B's URL (or inside B's own block config). Pages keep
// their existing permission model (access-control.md §2a); the new cases here
// are the id-mixing attacks.
//
// Expected outcome while the routes are unguarded: the direct attacks (A's ids
// in the URL) already answer 403 from checkPageAccess, so they assert
// 403-or-404 + no leak + no change (the existing refusal is accepted). The
// id-mixing attacks answer 2xx and act on A's rows — those tests FAIL today by
// design; they are the proof the workspace guard must satisfy. Controls prove
// the seeds and request bodies are valid; rights prove the existing 403s for
// A's guest and for a member holding no page grant survive.

type PageRow = Awaited<ReturnType<typeof prisma.page.create>>;
type BlockRow = Awaited<ReturnType<typeof prisma.pageBlock.create>>;
type PermRow = Awaited<ReturnType<typeof prisma.pagePermission.create>>;
type TableRow = Awaited<ReturnType<typeof prisma.baseTable.create>>;
type FieldRow = Awaited<ReturnType<typeof prisma.baseField.create>>;
type RecordRow = Awaited<ReturnType<typeof prisma.baseRecord.create>>;

type FamilyRows = {
  aPage: PageRow;
  aChild: PageRow;
  aBlock: BlockRow;
  /** A's explicit "full" page grant for the plain member — how the page's own model authorises a non-owner. */
  aPerm: PermRow;
  aTable: TableRow;
  aField: FieldRow;
  aRecord: RecordRow;
  /** A's own button block — the control target for the execute route. */
  aButton: BlockRow;
  bPage: PageRow;
  bBlock: BlockRow;
  /** B's own button block whose update_record action targets A's record. */
  bButton: BlockRow;
  demoPage: PageRow;
  demoButton: BlockRow;
};

async function seedFamily(w: TwoWorkspaceWorld): Promise<FamilyRows> {
  const aPage = await prisma.page.create({
    data: { workspaceId: w.a.workspace.id, ownerId: w.a.owner.id, title: `Victim page ${w.secret}`, status: "draft" },
  });
  const aChild = await prisma.page.create({
    data: { workspaceId: w.a.workspace.id, ownerId: w.a.owner.id, parentPageId: aPage.id, title: `Victim child ${w.secret}`, status: "draft" },
  });
  const aPerm = await prisma.pagePermission.create({
    data: { pageId: aPage.id, subjectType: "user", subjectId: w.a.member.id, level: "full", grantedById: w.a.owner.id },
  });

  const aTable = await prisma.baseTable.create({
    data: { workspaceId: w.a.workspace.id, name: `Victim table ${w.secret}`, createdById: w.a.owner.id },
  });
  const aField = await prisma.baseField.create({
    data: { tableId: aTable.id, name: "Name", type: "text", config: {}, position: 0, isPrimary: true },
  });
  const aRecord = await prisma.baseRecord.create({
    data: { tableId: aTable.id, createdById: w.a.owner.id, values: { [aField.id]: w.secret } as Prisma.InputJsonValue },
  });

  const aBlock = await prisma.pageBlock.create({
    data: { pageId: aPage.id, type: "paragraph", content: { text: w.secret }, props: {}, position: 0, createdById: w.a.owner.id },
  });
  const aButton = await prisma.pageBlock.create({
    data: {
      pageId: aPage.id,
      type: "button",
      content: {},
      props: {
        actions: [
          { type: "update_record", config: { recordId: aRecord.id, tableId: aTable.id, values: { [aField.id]: w.secret } } },
        ],
      } as Prisma.InputJsonValue,
      position: 1,
      createdById: w.a.owner.id,
    },
  });

  const bPage = await prisma.page.create({
    data: { workspaceId: w.b.workspace.id, ownerId: w.b.owner.id, title: "Attacker page", status: "draft" },
  });
  const bBlock = await prisma.pageBlock.create({
    data: { pageId: bPage.id, type: "paragraph", content: { text: "attacker block" }, props: {}, position: 0, createdById: w.b.owner.id },
  });
  const bButton = await prisma.pageBlock.create({
    data: {
      pageId: bPage.id,
      type: "button",
      content: {},
      props: {
        actions: [
          { type: "update_record", config: { recordId: aRecord.id, tableId: aTable.id, values: { [aField.id]: "PWNED" } } },
        ],
      } as Prisma.InputJsonValue,
      position: 1,
      createdById: w.b.owner.id,
    },
  });

  const demoPage = await prisma.page.create({
    data: { workspaceId: w.demo.workspace.id, ownerId: w.demo.user.id, title: "Demo page", status: "draft" },
  });
  const demoButton = await prisma.pageBlock.create({
    data: {
      pageId: demoPage.id,
      type: "button",
      content: {},
      props: {
        actions: [
          { type: "update_record", config: { recordId: aRecord.id, tableId: aTable.id, values: { [aField.id]: "PWNED" } } },
        ],
      } as Prisma.InputJsonValue,
      position: 0,
      createdById: w.demo.user.id,
    },
  });

  return { aPage, aChild, aBlock, aPerm, aTable, aField, aRecord, aButton, bPage, bBlock, bButton, demoPage, demoButton };
}

function victimIds(w: TwoWorkspaceWorld, rows: FamilyRows): string[] {
  return [
    w.a.workspace.id,
    rows.aPage.id,
    rows.aChild.id,
    rows.aBlock.id,
    rows.aPerm.id,
    rows.aTable.id,
    rows.aField.id,
    rows.aRecord.id,
  ];
}

/**
 * The direct attacks already answer 403 from checkPageAccess today; the
 * existing refusal is acceptable, so attack cases assert 403-or-404 with no
 * leak and no change instead of the strict 404 envelope.
 */
function expectRefusal403Or404(res: HarnessResponse, what: string): void {
  expect(
    [403, 404],
    `${what}: expected 403 or 404, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toContain(res.statusCode);
}

/** Everything of A's the eight routes could touch — one snapshot covers any case. */
function aRowSnapshots(w: TwoWorkspaceWorld, rows: FamilyRows): Record<string, () => Promise<unknown>> {
  return {
    aPage: () => prisma.page.findUnique({ where: { id: rows.aPage.id } }),
    aChild: () => prisma.page.findUnique({ where: { id: rows.aChild.id } }),
    aBlock: () => prisma.pageBlock.findUnique({ where: { id: rows.aBlock.id } }),
    aPerm: () => prisma.pagePermission.findUnique({ where: { id: rows.aPerm.id } }),
    aTable: () => prisma.baseTable.findUnique({ where: { id: rows.aTable.id } }),
    aField: () => prisma.baseField.findUnique({ where: { id: rows.aField.id } }),
    aRecord: () => prisma.baseRecord.findUnique({ where: { id: rows.aRecord.id } }),
    childrenOfAChild: () => prisma.page.count({ where: { parentPageId: rows.aChild.id } }),
    syncRefsToABlock: () => prisma.syncedBlockRef.count({ where: { canonicalBlockId: rows.aBlock.id } }),
    secretCopiedIntoB: async () =>
      (await prisma.pageBlock.findMany({ where: { pageId: rows.bPage.id } })).some(
        (b) => JSON.stringify(b.content).includes(w.secret),
      ),
  };
}

describe("GET /pages/:pageId — canEdit (spec 079 T028)", () => {
  // The page is owned by `insider` (OWNER of the workspace in the shared seed).
  // Each other person is added here with exactly the role or grant named.
  async function addMember(label: string, role: "ADMIN" | "MEMBER"): Promise<string> {
    const id = (await prisma.user.create({
      data: { clerkId: `user_${label}`, email: `${label}@example.com`, name: label },
    })).id;
    await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId: id, role, isActive: true } });
    return id;
  }

  async function canEditFor(userId: string): Promise<unknown> {
    actingUserId = userId;
    const app = await buildApp();
    try {
      const res = await app.inject({ method: "GET", url: `/pages/${activePageId}` });
      expect(res.statusCode).toBe(200);
      return (res.json() as { data: Record<string, unknown> }).data.canEdit;
    } finally {
      await app.close();
    }
  }

  it("is true for the page's owner", async () => {
    // The owner is a plain MEMBER here, so the answer comes from ownership, not from a role.
    const owner = await addMember("page-owner", "MEMBER");
    await prisma.page.update({ where: { id: activePageId }, data: { ownerId: owner } });
    expect(await canEditFor(owner)).toBe(true);
  });

  it("is true for a workspace admin", async () => {
    expect(await canEditFor(await addMember("ws-admin", "ADMIN"))).toBe(true);
  });

  it("is true for a member holding an edit grant on the page", async () => {
    const editor = await addMember("grant-editor", "MEMBER");
    await prisma.pagePermission.create({
      data: { pageId: activePageId, subjectType: "user", subjectId: editor, level: "edit", grantedById: insider },
    });
    expect(await canEditFor(editor)).toBe(true);
  });

  it("is false for a plain member (view only), who can still read the page", async () => {
    expect(await canEditFor(await addMember("plain-member", "MEMBER"))).toBe(false);
  });

  it("is false for a member holding only a view grant", async () => {
    const viewer = await addMember("grant-viewer", "MEMBER");
    await prisma.pagePermission.create({
      data: { pageId: activePageId, subjectType: "user", subjectId: viewer, level: "view", grantedById: insider },
    });
    expect(await canEditFor(viewer)).toBe(false);
  });
});

describe("pages REST — spec 078 T029: the eight partial holes refuse cross-workspace ids", () => {
  let app: FastifyInstance;
  let w: TwoWorkspaceWorld;
  let rows: FamilyRows;

  beforeAll(async () => {
    app = await buildAuthzApp([pagesRoute]);
  });

  afterAll(async () => {
    await app.close();
    await teardownAuthzHarness();
  });

  beforeEach(async () => {
    w = await seedTwoWorkspaces();
    rows = await seedFamily(w);
  });

  // ── PATCH /pages/:pageId/blocks/:blockId ─────────────────────────────────

  it("[pages.route.ts] PATCH /pages/:pageId/blocks/:blockId — outsider refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "PATCH",
      url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}`,
      payload: { content: { text: "PWNED" } },
    });
    expectRefusal403Or404(res, "outsider PATCH A's block");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] PATCH /pages/:pageId/blocks/:blockId — demo refused", async () => {
    setActingUser(w.demo.user);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "PATCH",
      url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}`,
      payload: { content: { text: "PWNED" } },
    });
    expectRefusal403Or404(res, "demo PATCH A's block");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] PATCH /pages/:pageId/blocks/:blockId — id-mixing refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "PATCH",
      url: `/pages/${rows.bPage.id}/blocks/${rows.aBlock.id}`,
      payload: { content: { text: "PWNED" } },
    });
    expectRefusal403Or404(res, "A's block id passed under B's own page URL");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] PATCH /pages/:pageId/blocks/:blockId — control: owner and member keep access", async () => {
    await runControls("PATCH own page's block", w, () =>
      app.inject({
        method: "PATCH",
        url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}`,
        payload: { content: { text: "control edit" } },
      }),
    );
  });

  // ── DELETE /pages/:pageId/blocks/:blockId ────────────────────────────────

  it("[pages.route.ts] DELETE /pages/:pageId/blocks/:blockId — outsider refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}` });
    expectRefusal403Or404(res, "outsider DELETE A's block");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] DELETE /pages/:pageId/blocks/:blockId — demo refused", async () => {
    setActingUser(w.demo.user);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}` });
    expectRefusal403Or404(res, "demo DELETE A's block");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] DELETE /pages/:pageId/blocks/:blockId — id-mixing refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({ method: "DELETE", url: `/pages/${rows.bPage.id}/blocks/${rows.aBlock.id}` });
    expectRefusal403Or404(res, "A's block id passed under B's own page URL");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] DELETE /pages/:pageId/blocks/:blockId — control: owner and member keep access", async () => {
    // Each fire deletes a block of its own — a destructive control cannot share one target.
    await runControls("DELETE own page's block", w, async () => {
      const disposable = await prisma.pageBlock.create({
        data: { pageId: rows.aPage.id, type: "paragraph", content: {}, props: {}, position: 900, createdById: w.a.owner.id },
      });
      return app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/blocks/${disposable.id}` });
    });
  });

  // ── POST /pages/:pageId/blocks/reorder ───────────────────────────────────

  it("[pages.route.ts] POST /pages/:pageId/blocks/reorder — outsider refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.aPage.id}/blocks/reorder`,
      payload: { blocks: [{ id: rows.aBlock.id, position: 99 }] },
    });
    expectRefusal403Or404(res, "outsider reorder A's blocks");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/reorder — demo refused", async () => {
    setActingUser(w.demo.user);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.aPage.id}/blocks/reorder`,
      payload: { blocks: [{ id: rows.aBlock.id, position: 99 }] },
    });
    expectRefusal403Or404(res, "demo reorder A's blocks");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/reorder — id-mixing refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    // A legitimate reorder of B's own block, with A's block id planted in the body.
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/blocks/reorder`,
      payload: {
        blocks: [
          { id: rows.bBlock.id, position: 1 },
          { id: rows.aBlock.id, position: 99 },
        ],
      },
    });
    expectRefusal403Or404(res, "A's block id planted in the reorder body under B's own page URL");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/reorder — control: owner and member keep access", async () => {
    await runControls("reorder own page's blocks", w, () =>
      app.inject({
        method: "POST",
        url: `/pages/${rows.aPage.id}/blocks/reorder`,
        payload: { blocks: [{ id: rows.aBlock.id, position: 0 }] },
      }),
    );
  });

  // ── POST /pages/:pageId/permissions ──────────────────────────────────────

  it("[pages.route.ts] POST /pages/:pageId/permissions — outsider refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.aPage.id}/permissions`,
      payload: { subjectType: "user", subjectId: w.b.owner.id, level: "full" },
    });
    expectRefusal403Or404(res, "outsider grants themself a permission on A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/permissions — demo refused", async () => {
    setActingUser(w.demo.user);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.aPage.id}/permissions`,
      payload: { subjectType: "user", subjectId: w.demo.user.id, level: "full" },
    });
    expectRefusal403Or404(res, "demo grants themself a permission on A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/permissions — id-mixing refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    // The page is the attacker's own; the body id names workspace A — planting a
    // cross-workspace grant must be refused.
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/permissions`,
      payload: { subjectType: "workspace", subjectId: w.a.workspace.id, level: "full" },
    });
    expectRefusal403Or404(res, "A's workspace id planted as the grant subject under B's own page URL");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/permissions — control: owner and member keep access", async () => {
    await runControls("grant a permission on own page", w, () =>
      app.inject({
        method: "POST",
        url: `/pages/${rows.aPage.id}/permissions`,
        payload: { subjectType: "user", subjectId: w.a.guest.id, level: "view" },
      }),
    );
  });

  // ── DELETE /pages/:pageId/permissions/:permissionId ──────────────────────

  it("[pages.route.ts] DELETE /pages/:pageId/permissions/:permissionId — outsider refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/permissions/${rows.aPerm.id}` });
    expectRefusal403Or404(res, "outsider revokes a permission of A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] DELETE /pages/:pageId/permissions/:permissionId — demo refused", async () => {
    setActingUser(w.demo.user);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/permissions/${rows.aPerm.id}` });
    expectRefusal403Or404(res, "demo revokes a permission of A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] DELETE /pages/:pageId/permissions/:permissionId — id-mixing refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    // The page is the attacker's own (they hold admin on it); A's permission row
    // id is passed under it — the row must survive.
    const res = await app.inject({ method: "DELETE", url: `/pages/${rows.bPage.id}/permissions/${rows.aPerm.id}` });
    expectRefusal403Or404(res, "A's permission row id passed under B's own page URL");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] DELETE /pages/:pageId/permissions/:permissionId — control: owner and member keep access", async () => {
    // Each fire revokes a permission row of its own — a destructive control cannot share one target.
    await runControls("revoke a permission on own page", w, async () => {
      const disposable = await prisma.pagePermission.create({
        data: { pageId: rows.aPage.id, subjectType: "user", subjectId: w.a.limited.id, level: "view", grantedById: w.a.owner.id },
      });
      return app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/permissions/${disposable.id}` });
    });
  });

  // ── POST /pages/:pageId/blocks/sync-ref ──────────────────────────────────

  it("[pages.route.ts] POST /pages/:pageId/blocks/sync-ref — outsider refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.aPage.id}/blocks/sync-ref`,
      payload: { canonicalBlockId: rows.aBlock.id },
    });
    expectRefusal403Or404(res, "outsider sync-refs within A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/sync-ref — demo refused", async () => {
    setActingUser(w.demo.user);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.aPage.id}/blocks/sync-ref`,
      payload: { canonicalBlockId: rows.aBlock.id },
    });
    expectRefusal403Or404(res, "demo sync-refs within A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/sync-ref — id-mixing refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    // The host page is the attacker's own; the canonical block is A's — this
    // would copy A's secret content into B's page and live-track it.
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/blocks/sync-ref`,
      payload: { canonicalBlockId: rows.aBlock.id },
    });
    expectRefusal403Or404(res, "A's canonical block id planted under B's own page URL");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/sync-ref — control: owner and member keep access", async () => {
    await runControls("sync-ref within own page", w, () =>
      app.inject({
        method: "POST",
        url: `/pages/${rows.aPage.id}/blocks/sync-ref`,
        payload: { canonicalBlockId: rows.aBlock.id },
      }),
    );
  });

  // ── POST /pages/:pageId/move ─────────────────────────────────────────────

  it("[pages.route.ts] POST /pages/:pageId/move — outsider refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.aPage.id}/move`,
      payload: { parentPageId: rows.aChild.id },
    });
    expectRefusal403Or404(res, "outsider moves A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/move — demo refused", async () => {
    setActingUser(w.demo.user);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.aPage.id}/move`,
      payload: { parentPageId: rows.aChild.id },
    });
    expectRefusal403Or404(res, "demo moves A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/move — id-mixing refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    // The moved page is the attacker's own; the destination is A's child page,
    // which the caller cannot reach — this plants B's page inside A's tree.
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/move`,
      payload: { parentPageId: rows.aChild.id },
    });
    expectRefusal403Or404(res, "B's own page moved under A's unreachable destination");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/move — control: owner and member keep access", async () => {
    await runControls("move own page to the workspace root", w, () =>
      app.inject({
        method: "POST",
        url: `/pages/${rows.aPage.id}/move`,
        payload: { parentPageId: null },
      }),
    );
  });

  // ── POST /pages/:pageId/blocks/:blockId/execute ──────────────────────────

  it("[pages.route.ts] POST /pages/:pageId/blocks/:blockId/execute — outsider refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}/execute` });
    expectRefusal403Or404(res, "outsider executes a button on A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/:blockId/execute — demo refused", async () => {
    setActingUser(w.demo.user);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}/execute` });
    expectRefusal403Or404(res, "demo executes a button on A's page");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/:blockId/execute — id-mixing refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    // The page and the button block are the attacker's own; the button's
    // update_record action targets A's record — the write must be scoped.
    const res = await app.inject({ method: "POST", url: `/pages/${rows.bPage.id}/blocks/${rows.bButton.id}/execute` });
    expectRefusal403Or404(res, "B's own button whose update_record targets A's record");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/:blockId/execute (A's block under B's page) — id-mixing refused", async () => {
    setActingUser(w.b.owner);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({ method: "POST", url: `/pages/${rows.bPage.id}/blocks/${rows.aBlock.id}/execute` });
    expectRefusal403Or404(res, "A's block id passed under B's own page URL");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/:blockId/execute — id-mixing refused (demo sandbox button)", async () => {
    setActingUser(w.demo.user);
    const snap = await snapshotRows(aRowSnapshots(w, rows));
    const res = await app.inject({ method: "POST", url: `/pages/${rows.demoPage.id}/blocks/${rows.demoButton.id}/execute` });
    expectRefusal403Or404(res, "demo sandbox button whose update_record targets A's record");
    expectNoLeak(res, w.secret, victimIds(w, rows));
    await expectUnchanged(snap);
  });

  it("[pages.route.ts] POST /pages/:pageId/blocks/:blockId/execute — control: owner and member keep access", async () => {
    // A's own button block, firing at A's own record — same request shape as the attacks.
    await runControls("execute own page's button", w, () =>
      app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/${rows.aButton.id}/execute` }),
    );
  });

  describe("rights", () => {
    // Pages keep their existing permission model (§2a): a GUEST-role member and
    // a member holding no page grant are refused every write here with 403.
    // These assert that the guard-to-be cannot regress the existing model.

    it("[pages.route.ts] PATCH /pages/:pageId/blocks/:blockId — rights: guest and member without a page grant refused", async () => {
      setActingUser(w.a.guest);
      expectForbidden(
        await app.inject({
          method: "PATCH",
          url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}`,
          payload: { content: { text: "guest edit" } },
        }),
      );
      setActingUser(w.a.limited);
      expectForbidden(
        await app.inject({
          method: "PATCH",
          url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}`,
          payload: { content: { text: "limited edit" } },
        }),
      );
    });

    it("[pages.route.ts] DELETE /pages/:pageId/blocks/:blockId — rights: guest and member without a page grant refused", async () => {
      setActingUser(w.a.guest);
      expectForbidden(await app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}` }));
      setActingUser(w.a.limited);
      expectForbidden(await app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}` }));
    });

    it("[pages.route.ts] POST /pages/:pageId/blocks/reorder — rights: guest and member without a page grant refused", async () => {
      const body = { blocks: [{ id: rows.aBlock.id, position: 42 }] };
      setActingUser(w.a.guest);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/reorder`, payload: body }));
      setActingUser(w.a.limited);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/reorder`, payload: body }));
    });

    it("[pages.route.ts] POST /pages/:pageId/permissions — rights: guest and member without a page grant refused", async () => {
      const body = { subjectType: "user", subjectId: w.a.guest.id, level: "view" };
      setActingUser(w.a.guest);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/permissions`, payload: body }));
      setActingUser(w.a.limited);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/permissions`, payload: body }));
    });

    it("[pages.route.ts] DELETE /pages/:pageId/permissions/:permissionId — rights: guest and member without a page grant refused", async () => {
      setActingUser(w.a.guest);
      expectForbidden(await app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/permissions/${rows.aPerm.id}` }));
      setActingUser(w.a.limited);
      expectForbidden(await app.inject({ method: "DELETE", url: `/pages/${rows.aPage.id}/permissions/${rows.aPerm.id}` }));
    });

    it("[pages.route.ts] POST /pages/:pageId/blocks/sync-ref — rights: guest and member without a page grant refused", async () => {
      const body = { canonicalBlockId: rows.aBlock.id };
      setActingUser(w.a.guest);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/sync-ref`, payload: body }));
      setActingUser(w.a.limited);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/sync-ref`, payload: body }));
    });

    it("[pages.route.ts] POST /pages/:pageId/move — rights: guest and member without a page grant refused", async () => {
      const body = { parentPageId: rows.aChild.id };
      setActingUser(w.a.guest);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/move`, payload: body }));
      setActingUser(w.a.limited);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/move`, payload: body }));
    });

    it("[pages.route.ts] POST /pages/:pageId/blocks/:blockId/execute — rights: guest and member without a page grant refused", async () => {
      setActingUser(w.a.guest);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}/execute` }));
      setActingUser(w.a.limited);
      expectForbidden(await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/${rows.aBlock.id}/execute` }));
    });
  });
});
