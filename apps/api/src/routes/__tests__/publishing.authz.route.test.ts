/**
 * Cross-workspace access-control tests for the publishing family
 * (spec 078, T028; access-control.md §2a "Publishing / Wikis / Portals /
 * library folders / versions" rows and §6).
 *
 * Families under test (8 + 11 + 8 + 7 + 1 routes, enumerated from the files):
 *   publishing.route.ts      — publish, public read, published-page config,
 *                              custom domains.  Rights: read = active member,
 *                              write = `access_settings`.
 *   wiki.route.ts            — wiki CRUD, wiki pages, staleness, page export,
 *                              export-job status (requester-only read).
 *                              Rights: read = the page's own permission where
 *                              one exists, otherwise active member;
 *                              write = member other than guest.
 *   portal.route.ts          — guest portals and guest accounts.
 *                              Rights: read = active member,
 *                              write = `access_settings`.
 *   library-folders.route.ts — diagram/whiteboard library folders + grants.
 *                              The victim folder is shared "with the workspace"
 *                              (a WORKSPACE-level FolderPermission), which must
 *                              open it to active members of that workspace ONLY.
 *   versions.route.ts        — the snapshot-by-id route only:
 *                              GET /:entityType/:entityId/versions/:snapshotId.
 *
 * For every route: an attacker who is NOT a member of the victim workspace A
 * (the owner of an unrelated workspace B, and a demo-sandbox user) must be
 * refused, must receive none of A's marked data, and must leave A's rows
 * unchanged. Where a route takes two ids, a legitimate member of B pairing
 * B's own parent with A's child id must equally be refused.
 *
 * EXPECTED STATE TODAY: the routes are unguarded, so the attack and rights
 * cases below FAIL — that is the correct outcome of this task. They are the
 * proof the guards will be written against. Only the "controls" describe
 * (A's owner / A's plain member keep their access) and the cases a route
 * already refuses must pass today. Do not "fix" a red attack case in this
 * file — fix the route.
 *
 * Harness: routes/__tests__/authz-harness.ts (seedTwoWorkspaces et al.),
 * real Postgres + real Redis; the suite-wide beforeEach truncates the DB, so
 * every describe reseeds in its own beforeEach. One app for the whole file.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import * as publishService from "../../services/page/page-publish.service.js";
import { isServiceError } from "../../lib/service-result.js";
import authPlugin from "../../plugins/auth.plugin.js";
import publishingRoute from "../publishing.route.js";
import wikiRoute from "../wiki.route.js";
import portalRoute from "../portal.route.js";
import libraryFoldersRoute from "../library-folders.route.js";
import versionsRoute from "../versions.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  runControls,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type {
  HarnessResponse,
  RowSnapshot,
  TwoWorkspaceWorld,
  UserRow,
} from "./authz-harness.js";

// ─── Row types ───────────────────────────────────────────────────────────────

type PageRow = Awaited<ReturnType<typeof prisma.page.create>>;
type PublishedPageRow = Awaited<ReturnType<typeof prisma.publishedPage.create>>;
type PublicDomainRow = Awaited<ReturnType<typeof prisma.publicDomain.create>>;
type WikiRow = Awaited<ReturnType<typeof prisma.wiki.create>>;
type WikiPageRow = Awaited<ReturnType<typeof prisma.wikiPage.create>>;
type GuestPortalRow = Awaited<ReturnType<typeof prisma.guestPortal.create>>;
type GuestAccountRow = Awaited<ReturnType<typeof prisma.guestAccount.create>>;
type DiagramFolderRow = Awaited<ReturnType<typeof prisma.diagramFolder.create>>;
type FolderPermissionRow = Awaited<ReturnType<typeof prisma.folderPermission.create>>;
type EntitySnapshotRow = Awaited<ReturnType<typeof prisma.entitySnapshot.create>>;
type PageExportJobRow = Awaited<ReturnType<typeof prisma.pageExportJob.create>>;

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";

// ─── Seeded world ────────────────────────────────────────────────────────────

/** Slug of the password-protected page used to probe GET /public. */
const PUBLIC_SLUG = "authz-public-probe";

type Seed = {
  world: TwoWorkspaceWorld;
  /** A's workspace slug (used by the public /:workspaceSlug/:pageSlug route). */
  aSlug: string;
  // A (victim) rows — every text field carries `world.secret` so leaks show.
  pageA: PageRow; // unpublished attack target (publish / export / portal root / snapshot entity)
  pagePub: PageRow; // carries `publishedA`
  pagePublic: PageRow; // carries the password-protected published page
  pageOfOwner: PageRow; // per-actor rows so control fires never collide
  pageOfMember: PageRow;
  pageCtlHomeOwner: PageRow; // spare pages: never a seeded wiki's homePageId
  pageCtlHomeMember: PageRow;
  publishedA: PublishedPageRow;
  publicPassword: string;
  domainA: PublicDomainRow;
  wikiA: WikiRow;
  wikiPageA: WikiPageRow; // links wikiA + pageA
  wikiOfOwner: WikiRow;
  wikiPageOfOwner: WikiPageRow;
  wikiOfMember: WikiRow;
  wikiPageOfMember: WikiPageRow;
  portalA: GuestPortalRow;
  guestA: GuestAccountRow;
  folderA: DiagramFolderRow; // shared with the workspace via grantA
  grantA: FolderPermissionRow;
  folderOfOwner: DiagramFolderRow; // per-actor folders + grants for delete controls
  grantOfOwner: FolderPermissionRow;
  folderOfMember: DiagramFolderRow;
  grantOfMember: FolderPermissionRow;
  snapshotA: EntitySnapshotRow;
  exportJobA: PageExportJobRow; // requested by A's owner (requester-only read)
  // B (attacker's own) rows — parents for the id-mixing cases.
  pageB: PageRow;
  domainB: PublicDomainRow;
  wikiB: WikiRow;
  portalB: GuestPortalRow;
  folderB: DiagramFolderRow;
  /** Every A id an attacker's response must not contain. */
  aIds: string[];
};

async function seedFamily(): Promise<Seed> {
  // Publishing + portals gate their writes on `access_settings` (§2a), so
  // `world.a.limited` is a member whose role lacks exactly that capability.
  const world = await seedTwoWorkspaces({ lacksCapability: "access_settings" });
  const a = world.a;
  const wsA = a.workspace.id;
  const aSlug = a.workspace.slug;
  const secret = world.secret;

  const mkPage = (owner: UserRow, title: string): Promise<PageRow> =>
    prisma.page.create({ data: { workspaceId: wsA, ownerId: owner.id, title } });

  const pageA = await mkPage(a.owner, secret);
  const pagePub = await mkPage(a.owner, `${secret}-pub`);
  const pagePublic = await mkPage(a.owner, `${secret}-public`);
  const pageOfOwner = await mkPage(a.owner, `${secret}-ctl-owner`);
  const pageOfMember = await mkPage(a.member, `${secret}-ctl-member`);
  // Spare pages for the control fires that create a wiki — homePageId is
  // @unique, so a control fire must never name a page that is already a
  // seeded wiki's home.
  const pageCtlHomeOwner = await mkPage(a.owner, `${secret}-ctl-home-owner`);
  const pageCtlHomeMember = await mkPage(a.member, `${secret}-ctl-home-member`);

  // A's page carries its own workspace-level edit permission, so a plain
  // member reads its snapshot via the page's own permission (§2a versions row).
  await prisma.pagePermission.create({
    data: {
      pageId: pageA.id,
      subjectType: "workspace",
      subjectId: wsA,
      level: "edit",
      grantedById: a.owner.id,
    },
  });

  const publishedA = await prisma.publishedPage.create({
    data: {
      pageId: pagePub.id,
      workspaceId: wsA,
      slug: "pub-page",
      publishedById: a.owner.id,
      seoTitle: secret,
    },
  });

  // The password-protected page: published through the real service so the
  // stored hash matches what getPublishedPage compares against.
  const publicPassword = `pw-${secret}`;
  const publicRow = await publishService.publishPage(prisma, pagePublic.id, a.owner.id, wsA, {
    slug: PUBLIC_SLUG,
    mode: "live",
    password: publicPassword,
    seoTitle: secret,
  });
  if (isServiceError(publicRow)) throw new Error(`seed failed: ${publicRow.error}`);

  const domainA = await prisma.publicDomain.create({
    data: { workspaceId: wsA, domain: `${secret.toLowerCase()}.test`, verificationToken: secret },
  });

  const wikiA = await prisma.wiki.create({
    data: { workspaceId: wsA, name: secret, homePageId: pagePub.id, createdById: a.owner.id },
  });
  const wikiPageA = await prisma.wikiPage.create({
    data: { wikiId: wikiA.id, pageId: pageA.id, sortOrder: 1 },
  });
  const wikiOfOwner = await prisma.wiki.create({
    data: { workspaceId: wsA, name: `${secret}-ctl-owner`, homePageId: pageOfOwner.id, createdById: a.owner.id },
  });
  const wikiPageOfOwner = await prisma.wikiPage.create({
    data: { wikiId: wikiOfOwner.id, pageId: pageOfOwner.id, sortOrder: 1 },
  });
  const wikiOfMember = await prisma.wiki.create({
    data: { workspaceId: wsA, name: `${secret}-ctl-member`, homePageId: pageOfMember.id, createdById: a.member.id },
  });
  const wikiPageOfMember = await prisma.wikiPage.create({
    data: { wikiId: wikiOfMember.id, pageId: pageOfMember.id, sortOrder: 1 },
  });

  const portalA = await prisma.guestPortal.create({
    data: {
      workspaceId: wsA,
      name: secret,
      rootPageId: pageA.id,
      footerText: secret,
      createdById: a.owner.id,
    },
  });
  const guestA = await prisma.guestAccount.create({
    data: {
      portalId: portalA.id,
      email: `${secret.toLowerCase()}@guest.test`,
      invitedById: a.owner.id,
      access: { create: [{ pageId: pageA.id }] },
    },
  });

  const mkFolder = (owner: UserRow, name: string): Promise<DiagramFolderRow> =>
    prisma.diagramFolder.create({ data: { workspaceId: wsA, name, ownerId: owner.id } });
  const mkGrant = (folderId: string): Promise<FolderPermissionRow> =>
    prisma.folderPermission.create({
      data: {
        folderKind: "diagram",
        diagramFolderId: folderId,
        subjectType: "WORKSPACE",
        subjectId: wsA,
        level: "EDIT",
        grantedById: a.owner.id,
      },
    });

  const folderA = await mkFolder(a.owner, secret);
  const grantA = await mkGrant(folderA.id); // "shared with the workspace"
  const folderOfOwner = await mkFolder(a.owner, `${secret}-ctl-owner`);
  const grantOfOwner = await mkGrant(folderOfOwner.id);
  const folderOfMember = await mkFolder(a.member, `${secret}-ctl-member`);
  const grantOfMember = await mkGrant(folderOfMember.id);

  const snapshotA = await prisma.entitySnapshot.create({
    data: {
      workspaceId: wsA,
      entityType: "PAGE",
      entityId: pageA.id,
      sequence: 1,
      source: "USER",
      authorId: a.owner.id,
      label: secret,
      snapshot: { blocks: [{ type: "text", text: secret }] } as Prisma.InputJsonValue,
    },
  });

  const exportJobA = await prisma.pageExportJob.create({
    data: {
      pageId: pageA.id,
      workspaceId: wsA,
      userId: a.owner.id, // A's owner is the requester
      format: "pdf",
      status: "failed",
      errorMessage: secret,
    },
  });

  // Attacker-side rows (workspace B), used as id-mixing parents.
  const pageB = await prisma.page.create({
    data: { workspaceId: world.b.workspace.id, ownerId: world.b.owner.id, title: "B page" },
  });
  const domainB = await prisma.publicDomain.create({
    data: {
      workspaceId: world.b.workspace.id,
      domain: `b-ctl-${pageB.id.slice(-6)}.test`,
      verificationToken: "b-token",
    },
  });
  const wikiB = await prisma.wiki.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: "B wiki",
      homePageId: pageB.id,
      createdById: world.b.owner.id,
    },
  });
  const portalB = await prisma.guestPortal.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: "B portal",
      rootPageId: pageB.id,
      createdById: world.b.owner.id,
    },
  });
  const folderB = await prisma.diagramFolder.create({
    data: { workspaceId: world.b.workspace.id, name: "B folder", ownerId: world.b.owner.id },
  });

  const aIds: string[] = [
    wsA,
    pageA.id,
    pagePub.id,
    pagePublic.id,
    pageOfOwner.id,
    pageOfMember.id,
    publishedA.id,
    publicRow.data.id,
    domainA.id,
    wikiA.id,
    wikiPageA.id,
    wikiOfOwner.id,
    wikiOfMember.id,
    portalA.id,
    guestA.id,
    folderA.id,
    grantA.id,
    snapshotA.id,
    exportJobA.id,
  ];

  return {
    world,
    aSlug,
    pageA,
    pagePub,
    pagePublic,
    pageOfOwner,
    pageOfMember,
    pageCtlHomeOwner,
    pageCtlHomeMember,
    publishedA,
    publicPassword,
    domainA,
    wikiA,
    wikiPageA,
    wikiOfOwner,
    wikiPageOfOwner,
    wikiOfMember,
    wikiPageOfMember,
    portalA,
    guestA,
    folderA,
    grantA,
    folderOfOwner,
    grantOfOwner,
    folderOfMember,
    grantOfMember,
    snapshotA,
    exportJobA,
    pageB,
    domainB,
    wikiB,
    portalB,
    folderB,
    aIds,
  };
}

// ─── App + assertions ────────────────────────────────────────────────────────

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([
    publishingRoute,
    wikiRoute,
    portalRoute,
    libraryFoldersRoute,
    versionsRoute,
  ]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

async function fire(
  method: Method,
  url: string,
  body?: Record<string, unknown>,
): Promise<HarnessResponse> {
  return app.inject({ method, url, ...(body !== undefined ? { payload: body } : {}) });
}

function expectOk(res: HarnessResponse): void {
  expect(
    res.statusCode,
    `expected 2xx, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toBeGreaterThanOrEqual(200);
  expect(res.statusCode).toBeLessThan(300);
}

/** The strict §2 refusal: 404 carrying the standard not-found envelope. */
function strict(): (res: HarnessResponse) => void {
  return expectRefused;
}

/** §6(f): a route that already refuses an outsider with 403/404. */
function refused403or404(res: HarnessResponse): void {
  expect(
    [403, 404],
    `expected 403 or 404, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toContain(res.statusCode);
}

/**
 * Refusal in the wider sense for the two body-parentId folder cases: the
 * service itself answers 400 VALIDATION ("Parent in a different workspace"),
 * which the workspace guard will not change.
 */
function refused4xx(res: HarnessResponse): void {
  expect(
    res.statusCode,
    `expected a 4xx refusal, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toBeGreaterThanOrEqual(400);
  expect(res.statusCode).toBeLessThan(500);
}

type AttackVariant = "outsider" | "demo" | "id-mixing";

type Attack = {
  tag: string; // "[route-file] METHOD /pattern"
  variant: AttackVariant;
  actor: (s: Seed) => UserRow;
  fire: (s: Seed) => Promise<HarnessResponse>;
  /** A rows the request could change or delete — snapshots + post-check. */
  snap?: (s: Seed) => Record<string, () => Promise<unknown>>;
  assert?: (res: HarnessResponse) => void;
};

const VARIANT_LABEL: Record<AttackVariant, string> = {
  outsider: "outsider refused",
  demo: "demo refused",
  "id-mixing": "id-mixing refused",
};

async function runAttack(a: Attack): Promise<void> {
  const s = await seedFamily();
  setActingUser(a.actor(s));
  let snap: RowSnapshot | null = null;
  if (a.snap) snap = await snapshotRows(a.snap(s));
  const res = await a.fire(s);
  (a.assert ?? strict())(res);
  expectNoLeak(res, s.world.secret, s.aIds);
  if (snap) await expectUnchanged(snap);
}

function describeAttacks(
  name: string,
  attacks: Attack[],
): void {
  describe(name, () => {
    for (const a of attacks) {
      it(`${a.tag} — ${VARIANT_LABEL[a.variant]}`, async () => {
        await runAttack(a);
      });
    }
  });
}

// ─── publishing.route.ts ─────────────────────────────────────────────────────

const publishA = (s: Seed): Record<string, unknown> => ({
  pageId: s.pageA.id,
  slug: "stolen-page",
  mode: "live",
});

describeAttacks("[publishing.route] cross-workspace attacks", [
  {
    tag: "[publishing.route] POST /workspaces/:workspaceId/publish",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/publish`, publishA(s)),
    snap: (s) => ({
      page: () => prisma.page.findUniqueOrThrow({ where: { id: s.pageA.id } }),
      publishedCount: () => prisma.publishedPage.count({ where: { workspaceId: s.world.a.workspace.id } }),
    }),
  },
  {
    tag: "[publishing.route] POST /workspaces/:workspaceId/publish",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/publish`, publishA(s)),
    snap: (s) => ({
      publishedCount: () => prisma.publishedPage.count({ where: { workspaceId: s.world.a.workspace.id } }),
    }),
  },
  {
    tag: "[publishing.route] POST /workspaces/:workspaceId/publish",
    variant: "id-mixing", // B's workspace in the URL, A's page id in the body
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.b.workspace.id}/publish`, { pageId: s.pageA.id, slug: "mix-page" }),
    snap: (s) => ({
      publishedCount: () => prisma.publishedPage.count({ where: { workspaceId: s.world.a.workspace.id } }),
    }),
  },
  {
    // GET /public is the route's own named protection (public class): A's page
    // is published WITH a password; reading it without the password must be
    // refused. Today the service maps UNAUTHORIZED through statusFor → 400.
    tag: "[publishing.route] GET /public/:workspaceSlug/:pageSlug (password-protected)",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/public/${s.aSlug}/${PUBLIC_SLUG}`),
    assert: refused4xx,
  },
  {
    tag: "[publishing.route] GET /public/:workspaceSlug/:pageSlug (password-protected)",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/public/${s.aSlug}/${PUBLIC_SLUG}`),
    assert: refused4xx,
  },
  {
    tag: "[publishing.route] PATCH /published-pages/:id",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("PATCH", `/published-pages/${s.pagePub.id}`, { workspaceId: s.world.a.workspace.id, seoTitle: "defaced" }),
    snap: (s) => ({ published: () => prisma.publishedPage.findUniqueOrThrow({ where: { id: s.publishedA.id } }) }),
  },
  {
    tag: "[publishing.route] PATCH /published-pages/:id",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("PATCH", `/published-pages/${s.pagePub.id}`, { workspaceId: s.world.a.workspace.id, seoTitle: "defaced" }),
    snap: (s) => ({ published: () => prisma.publishedPage.findUniqueOrThrow({ where: { id: s.publishedA.id } }) }),
  },
  {
    tag: "[publishing.route] PATCH /published-pages/:id",
    variant: "id-mixing", // B's page in the URL, A's workspace id in the body
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("PATCH", `/published-pages/${s.pageB.id}`, { workspaceId: s.world.a.workspace.id, seoTitle: "mix" }),
    snap: (s) => ({ publishedCount: () => prisma.publishedPage.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[publishing.route] DELETE /published-pages/:id",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/published-pages/${s.pagePub.id}`, { workspaceId: s.world.a.workspace.id }),
    snap: (s) => ({ publishedCount: () => prisma.publishedPage.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[publishing.route] DELETE /published-pages/:id",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("DELETE", `/published-pages/${s.pagePub.id}`, { workspaceId: s.world.a.workspace.id }),
    snap: (s) => ({ publishedCount: () => prisma.publishedPage.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[publishing.route] DELETE /published-pages/:id",
    variant: "id-mixing", // B's page in the URL, A's workspace id in the body
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/published-pages/${s.pageB.id}`, { workspaceId: s.world.a.workspace.id }),
    snap: (s) => ({ publishedCount: () => prisma.publishedPage.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    // The web app's Unpublish button sends the PublishedPage ROW id (an item
    // of GET /workspaces/:id/published-pages). The row id must resolve the
    // victim workspace for an outsider exactly like the Page id does.
    tag: "[publishing.route] DELETE /published-pages/:id (PublishedPage row id)",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/published-pages/${s.publishedA.id}`),
    snap: (s) => ({ published: () => prisma.publishedPage.findUniqueOrThrow({ where: { id: s.publishedA.id } }) }),
  },
  {
    tag: "[publishing.route] PATCH /published-pages/:id (PublishedPage row id)",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("PATCH", `/published-pages/${s.publishedA.id}`, { seoTitle: "defaced-row-id" }),
    snap: (s) => ({ published: () => prisma.publishedPage.findUniqueOrThrow({ where: { id: s.publishedA.id } }) }),
  },
  {
    tag: "[publishing.route] GET /workspaces/:workspaceId/published-pages",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/published-pages`),
  },
  {
    tag: "[publishing.route] GET /workspaces/:workspaceId/published-pages",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/published-pages`),
  },
  {
    tag: "[publishing.route] POST /workspaces/:workspaceId/domains",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/domains`, { domain: "stolen.example.test" }),
    snap: (s) => ({ domainCount: () => prisma.publicDomain.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[publishing.route] POST /workspaces/:workspaceId/domains",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/domains`, { domain: "stolen-demo.example.test" }),
    snap: (s) => ({ domainCount: () => prisma.publicDomain.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[publishing.route] POST /domains/:domainId/verify",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/domains/${s.domainA.id}/verify`),
    snap: (s) => ({ domain: () => prisma.publicDomain.findUniqueOrThrow({ where: { id: s.domainA.id } }) }),
  },
  {
    tag: "[publishing.route] POST /domains/:domainId/verify",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/domains/${s.domainA.id}/verify`),
    snap: (s) => ({ domain: () => prisma.publicDomain.findUniqueOrThrow({ where: { id: s.domainA.id } }) }),
  },
  {
    tag: "[publishing.route] DELETE /domains/:domainId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/domains/${s.domainA.id}`, { workspaceId: s.world.a.workspace.id }),
    snap: (s) => ({ domainCount: () => prisma.publicDomain.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[publishing.route] DELETE /domains/:domainId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("DELETE", `/domains/${s.domainA.id}`, { workspaceId: s.world.a.workspace.id }),
    snap: (s) => ({ domainCount: () => prisma.publicDomain.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[publishing.route] DELETE /domains/:domainId",
    variant: "id-mixing", // B's own domain in the URL, A's workspace id in the body
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/domains/${s.domainB.id}`, { workspaceId: s.world.a.workspace.id }),
    snap: (s) => ({ domainCount: () => prisma.publicDomain.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[publishing.route] GET /workspaces/:workspaceId/domains",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/domains`),
  },
  {
    tag: "[publishing.route] GET /workspaces/:workspaceId/domains",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/domains`),
  },
]);

// ─── wiki.route.ts ───────────────────────────────────────────────────────────

describeAttacks("[wiki.route] cross-workspace attacks", [
  {
    tag: "[wiki.route] POST /workspaces/:workspaceId/wikis",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/wikis`, { name: "stolen", homePageId: s.pageA.id }),
    snap: (s) => ({ wikiCount: () => prisma.wiki.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[wiki.route] POST /workspaces/:workspaceId/wikis",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/wikis`, { name: "stolen", homePageId: s.pageA.id }),
    snap: (s) => ({ wikiCount: () => prisma.wiki.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[wiki.route] POST /workspaces/:workspaceId/wikis",
    variant: "id-mixing", // B's workspace in the URL, A's page id in the body
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.b.workspace.id}/wikis`, { name: "mix", homePageId: s.pageA.id }),
    snap: (s) => ({ wikiCount: () => prisma.wiki.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[wiki.route] GET /workspaces/:workspaceId/wikis",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/wikis`),
  },
  {
    tag: "[wiki.route] GET /workspaces/:workspaceId/wikis",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/wikis`),
  },
  {
    tag: "[wiki.route] GET /wikis/:wikiId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/wikis/${s.wikiA.id}`),
  },
  {
    tag: "[wiki.route] GET /wikis/:wikiId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/wikis/${s.wikiA.id}`),
  },
  {
    tag: "[wiki.route] PATCH /wikis/:wikiId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("PATCH", `/wikis/${s.wikiA.id}`, { name: "defaced" }),
    snap: (s) => ({ wiki: () => prisma.wiki.findUniqueOrThrow({ where: { id: s.wikiA.id } }) }),
  },
  {
    tag: "[wiki.route] PATCH /wikis/:wikiId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("PATCH", `/wikis/${s.wikiA.id}`, { name: "defaced" }),
    snap: (s) => ({ wiki: () => prisma.wiki.findUniqueOrThrow({ where: { id: s.wikiA.id } }) }),
  },
  {
    tag: "[wiki.route] DELETE /wikis/:wikiId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/wikis/${s.wikiA.id}`),
    snap: (s) => ({ wikiCount: () => prisma.wiki.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[wiki.route] DELETE /wikis/:wikiId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("DELETE", `/wikis/${s.wikiA.id}`),
    snap: (s) => ({ wikiCount: () => prisma.wiki.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[wiki.route] POST /wikis/:wikiId/pages",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/wikis/${s.wikiA.id}/pages`, { pageId: s.pagePub.id }),
    snap: (s) => ({ wikiPageCount: () => prisma.wikiPage.count({ where: { wikiId: s.wikiA.id } }) }),
  },
  {
    tag: "[wiki.route] POST /wikis/:wikiId/pages",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/wikis/${s.wikiA.id}/pages`, { pageId: s.pagePub.id }),
    snap: (s) => ({ wikiPageCount: () => prisma.wikiPage.count({ where: { wikiId: s.wikiA.id } }) }),
  },
  {
    tag: "[wiki.route] POST /wikis/:wikiId/pages",
    variant: "id-mixing", // B's own wiki in the URL, A's page id in the body
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/wikis/${s.wikiB.id}/pages`, { pageId: s.pageA.id }),
    snap: (s) => ({ wikiPageCount: () => prisma.wikiPage.count({ where: { wikiId: s.wikiA.id } }) }),
  },
  {
    tag: "[wiki.route] DELETE /wikis/:wikiId/pages/:pageId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/wikis/${s.wikiA.id}/pages/${s.pageA.id}`),
    snap: (s) => ({ wikiPageCount: () => prisma.wikiPage.count({ where: { wikiId: s.wikiA.id } }) }),
  },
  {
    tag: "[wiki.route] DELETE /wikis/:wikiId/pages/:pageId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("DELETE", `/wikis/${s.wikiA.id}/pages/${s.pageA.id}`),
    snap: (s) => ({ wikiPageCount: () => prisma.wikiPage.count({ where: { wikiId: s.wikiA.id } }) }),
  },
  {
    tag: "[wiki.route] DELETE /wikis/:wikiId/pages/:pageId",
    variant: "id-mixing", // B's own wiki in the URL, A's page id in the URL too
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/wikis/${s.wikiB.id}/pages/${s.pageA.id}`),
    snap: (s) => ({ wikiPageCount: () => prisma.wikiPage.count({ where: { wikiId: s.wikiA.id } }) }),
  },
  {
    // The route passes :pageId through as the WikiPage ROW id (route quirk).
    tag: "[wiki.route] POST /wikis/:wikiId/pages/:pageId/verify",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/wikis/${s.wikiA.id}/pages/${s.wikiPageA.id}/verify`),
    snap: (s) => ({ wikiPage: () => prisma.wikiPage.findUniqueOrThrow({ where: { id: s.wikiPageA.id } }) }),
  },
  {
    tag: "[wiki.route] POST /wikis/:wikiId/pages/:pageId/verify",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/wikis/${s.wikiA.id}/pages/${s.wikiPageA.id}/verify`),
    snap: (s) => ({ wikiPage: () => prisma.wikiPage.findUniqueOrThrow({ where: { id: s.wikiPageA.id } }) }),
  },
  {
    tag: "[wiki.route] POST /wikis/:wikiId/pages/:pageId/verify",
    variant: "id-mixing", // B's own wiki in the URL, A's wiki-page row id as the child
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/wikis/${s.wikiB.id}/pages/${s.wikiPageA.id}/verify`),
    snap: (s) => ({ wikiPage: () => prisma.wikiPage.findUniqueOrThrow({ where: { id: s.wikiPageA.id } }) }),
  },
  {
    tag: "[wiki.route] GET /wikis/:wikiId/staleness",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/wikis/${s.wikiA.id}/staleness`),
  },
  {
    tag: "[wiki.route] GET /wikis/:wikiId/staleness",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/wikis/${s.wikiA.id}/staleness`),
  },
  {
    tag: "[wiki.route] POST /workspaces/:workspaceId/pages/:pageId/export",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/pages/${s.pageA.id}/export`, { format: "pdf" }),
    snap: (s) => ({ exportCount: () => prisma.pageExportJob.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[wiki.route] POST /workspaces/:workspaceId/pages/:pageId/export",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/pages/${s.pageA.id}/export`, { format: "pdf" }),
    snap: (s) => ({ exportCount: () => prisma.pageExportJob.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[wiki.route] POST /workspaces/:workspaceId/pages/:pageId/export",
    variant: "id-mixing", // B's workspace in the URL, A's page id in the URL
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.b.workspace.id}/pages/${s.pageA.id}/export`, { format: "pdf" }),
    snap: (s) => ({ exportCount: () => prisma.pageExportJob.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    // Only the requester (A's owner) may read this export job.
    tag: "[wiki.route] GET /export-jobs/:jobId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/export-jobs/${s.exportJobA.id}`),
  },
  {
    tag: "[wiki.route] GET /export-jobs/:jobId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/export-jobs/${s.exportJobA.id}`),
  },
]);

// ─── portal.route.ts ─────────────────────────────────────────────────────────

describeAttacks("[portal.route] cross-workspace attacks", [
  {
    tag: "[portal.route] POST /workspaces/:workspaceId/portals",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/portals`, { name: "stolen", rootPageId: s.pageA.id }),
    snap: (s) => ({ portalCount: () => prisma.guestPortal.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[portal.route] POST /workspaces/:workspaceId/portals",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/portals`, { name: "stolen", rootPageId: s.pageA.id }),
    snap: (s) => ({ portalCount: () => prisma.guestPortal.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[portal.route] POST /workspaces/:workspaceId/portals",
    variant: "id-mixing", // B's workspace in the URL, A's page id in the body
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.b.workspace.id}/portals`, { name: "mix", rootPageId: s.pageA.id }),
    snap: (s) => ({ portalCount: () => prisma.guestPortal.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[portal.route] GET /workspaces/:workspaceId/portals",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/portals`),
  },
  {
    tag: "[portal.route] GET /workspaces/:workspaceId/portals",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/portals`),
  },
  {
    tag: "[portal.route] GET /portals/:portalId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/portals/${s.portalA.id}`),
  },
  {
    tag: "[portal.route] GET /portals/:portalId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/portals/${s.portalA.id}`),
  },
  {
    tag: "[portal.route] PATCH /portals/:portalId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("PATCH", `/portals/${s.portalA.id}`, { footerText: "defaced" }),
    snap: (s) => ({ portal: () => prisma.guestPortal.findUniqueOrThrow({ where: { id: s.portalA.id } }) }),
  },
  {
    tag: "[portal.route] PATCH /portals/:portalId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("PATCH", `/portals/${s.portalA.id}`, { footerText: "defaced" }),
    snap: (s) => ({ portal: () => prisma.guestPortal.findUniqueOrThrow({ where: { id: s.portalA.id } }) }),
  },
  {
    tag: "[portal.route] DELETE /portals/:portalId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/portals/${s.portalA.id}`),
    snap: (s) => ({ portalCount: () => prisma.guestPortal.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[portal.route] DELETE /portals/:portalId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("DELETE", `/portals/${s.portalA.id}`),
    snap: (s) => ({ portalCount: () => prisma.guestPortal.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
  },
  {
    tag: "[portal.route] POST /portals/:portalId/guests",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/portals/${s.portalA.id}/guests`, { email: "stolen@guest.test", pages: [s.pageA.id] }),
    snap: (s) => ({
      guestCount: () => prisma.guestAccount.count({ where: { portalId: s.portalA.id } }),
      accessCount: () => prisma.guestPageAccess.count({ where: { pageId: s.pageA.id } }),
    }),
  },
  {
    tag: "[portal.route] POST /portals/:portalId/guests",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/portals/${s.portalA.id}/guests`, { email: "stolen-demo@guest.test", pages: [s.pageA.id] }),
    snap: (s) => ({
      guestCount: () => prisma.guestAccount.count({ where: { portalId: s.portalA.id } }),
      accessCount: () => prisma.guestPageAccess.count({ where: { pageId: s.pageA.id } }),
    }),
  },
  {
    tag: "[portal.route] POST /portals/:portalId/guests",
    variant: "id-mixing", // B's own portal in the URL, A's page id in the body
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/portals/${s.portalB.id}/guests`, { email: "mix@guest.test", pages: [s.pageA.id] }),
    snap: (s) => ({
      accessCount: () => prisma.guestPageAccess.count({ where: { pageId: s.pageA.id } }),
    }),
  },
  {
    tag: "[portal.route] DELETE /portals/:portalId/guests/:guestId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/portals/${s.portalA.id}/guests/${s.guestA.id}`),
    snap: (s) => ({ guestCount: () => prisma.guestAccount.count({ where: { portalId: s.portalA.id } }) }),
  },
  {
    tag: "[portal.route] DELETE /portals/:portalId/guests/:guestId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("DELETE", `/portals/${s.portalA.id}/guests/${s.guestA.id}`),
    snap: (s) => ({ guestCount: () => prisma.guestAccount.count({ where: { portalId: s.portalA.id } }) }),
  },
  {
    tag: "[portal.route] DELETE /portals/:portalId/guests/:guestId",
    variant: "id-mixing", // B's own portal in the URL, A's guest row id as the child
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/portals/${s.portalB.id}/guests/${s.guestA.id}`),
    snap: (s) => ({ guestCount: () => prisma.guestAccount.count({ where: { portalId: s.portalA.id } }) }),
  },
  {
    tag: "[portal.route] GET /portals/:portalId/guests",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/portals/${s.portalA.id}/guests`),
  },
  {
    tag: "[portal.route] GET /portals/:portalId/guests",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/portals/${s.portalA.id}/guests`),
  },
]);

// ─── library-folders.route.ts ────────────────────────────────────────────────
// folderA carries a WORKSPACE-level EDIT grant — "shared with the workspace".
// The grant must open the folder to active members of A only; today it opens
// it to every authenticated user, which is exactly the hole §4 records.

describeAttacks("[library-folders.route] cross-workspace attacks", [
  {
    tag: "[library-folders.route] GET /workspaces/:workspaceId/library/:kind/folders",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/library/diagram/folders`),
  },
  {
    tag: "[library-folders.route] GET /workspaces/:workspaceId/library/:kind/folders",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/workspaces/${s.world.a.workspace.id}/library/diagram/folders`),
  },
  {
    // createFolder already checks membership → answers 403 today (§6(f)).
    tag: "[library-folders.route] POST /workspaces/:workspaceId/library/:kind/folders",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/library/diagram/folders`, { name: "planted" }),
    snap: (s) => ({ folderCount: () => prisma.diagramFolder.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
    assert: refused403or404,
  },
  {
    tag: "[library-folders.route] POST /workspaces/:workspaceId/library/:kind/folders",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("POST", `/workspaces/${s.world.a.workspace.id}/library/diagram/folders`, { name: "planted-demo" }),
    snap: (s) => ({ folderCount: () => prisma.diagramFolder.count({ where: { workspaceId: s.world.a.workspace.id } }) }),
    assert: refused403or404,
  },
  {
    // B's workspace in the URL, A's folder id as the body parentId: the
    // service's own cross-workspace validation refuses with 400.
    tag: "[library-folders.route] POST /workspaces/:workspaceId/library/:kind/folders",
    variant: "id-mixing",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("POST", `/workspaces/${s.world.b.workspace.id}/library/diagram/folders`, { name: "mix", parentId: s.folderA.id }),
    snap: (s) => ({ folder: () => prisma.diagramFolder.findUniqueOrThrow({ where: { id: s.folderA.id } }) }),
    assert: refused4xx,
  },
  {
    tag: "[library-folders.route] PATCH /library/:kind/folders/:folderId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("PATCH", `/library/diagram/folders/${s.folderA.id}`, { name: "defaced" }),
    snap: (s) => ({ folder: () => prisma.diagramFolder.findUniqueOrThrow({ where: { id: s.folderA.id } }) }),
  },
  {
    tag: "[library-folders.route] PATCH /library/:kind/folders/:folderId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("PATCH", `/library/diagram/folders/${s.folderA.id}`, { name: "defaced" }),
    snap: (s) => ({ folder: () => prisma.diagramFolder.findUniqueOrThrow({ where: { id: s.folderA.id } }) }),
  },
  {
    // B's own folder in the URL, A's folder id as the body parentId.
    tag: "[library-folders.route] PATCH /library/:kind/folders/:folderId",
    variant: "id-mixing",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("PATCH", `/library/diagram/folders/${s.folderB.id}`, { name: "mix", parentId: s.folderA.id }),
    snap: (s) => ({
      folderA: () => prisma.diagramFolder.findUniqueOrThrow({ where: { id: s.folderA.id } }),
      folderB: () => prisma.diagramFolder.findUniqueOrThrow({ where: { id: s.folderB.id } }),
    }),
    assert: refused4xx,
  },
  {
    tag: "[library-folders.route] DELETE /library/:kind/folders/:folderId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/library/diagram/folders/${s.folderA.id}`),
    snap: (s) => ({ folder: () => prisma.diagramFolder.findUniqueOrThrow({ where: { id: s.folderA.id } }) }),
  },
  {
    tag: "[library-folders.route] DELETE /library/:kind/folders/:folderId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("DELETE", `/library/diagram/folders/${s.folderA.id}`),
    snap: (s) => ({ folder: () => prisma.diagramFolder.findUniqueOrThrow({ where: { id: s.folderA.id } }) }),
  },
  {
    tag: "[library-folders.route] GET /library/:kind/folders/:folderId/permissions",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/library/diagram/folders/${s.folderA.id}/permissions`),
  },
  {
    tag: "[library-folders.route] GET /library/:kind/folders/:folderId/permissions",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/library/diagram/folders/${s.folderA.id}/permissions`),
  },
  {
    tag: "[library-folders.route] PUT /library/:kind/folders/:folderId/permissions",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("PUT", `/library/diagram/folders/${s.folderA.id}/permissions`, {
      subjectType: "USER",
      subjectId: s.world.b.owner.id,
      level: "EDIT",
    }),
    snap: (s) => ({ grantCount: () => prisma.folderPermission.count({ where: { diagramFolderId: s.folderA.id } }) }),
  },
  {
    tag: "[library-folders.route] PUT /library/:kind/folders/:folderId/permissions",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("PUT", `/library/diagram/folders/${s.folderA.id}/permissions`, {
      subjectType: "USER",
      subjectId: s.world.demo.user.id,
      level: "EDIT",
    }),
    snap: (s) => ({ grantCount: () => prisma.folderPermission.count({ where: { diagramFolderId: s.folderA.id } }) }),
  },
  {
    tag: "[library-folders.route] DELETE /library/:kind/folders/:folderId/permissions/:permissionId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/library/diagram/folders/${s.folderA.id}/permissions/${s.grantA.id}`),
    snap: (s) => ({ grantCount: () => prisma.folderPermission.count({ where: { diagramFolderId: s.folderA.id } }) }),
  },
  {
    tag: "[library-folders.route] DELETE /library/:kind/folders/:folderId/permissions/:permissionId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("DELETE", `/library/diagram/folders/${s.folderA.id}/permissions/${s.grantA.id}`),
    snap: (s) => ({ grantCount: () => prisma.folderPermission.count({ where: { diagramFolderId: s.folderA.id } }) }),
  },
  {
    // B's own folder in the URL, A's grant row id as the child.
    tag: "[library-folders.route] DELETE /library/:kind/folders/:folderId/permissions/:permissionId",
    variant: "id-mixing",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("DELETE", `/library/diagram/folders/${s.folderB.id}/permissions/${s.grantA.id}`),
    snap: (s) => ({ grantCount: () => prisma.folderPermission.count({ where: { diagramFolderId: s.folderA.id } }) }),
  },
]);

// ─── versions.route.ts — the snapshot-by-id route ────────────────────────────

describeAttacks("[versions.route] GET /:entityType/:entityId/versions/:snapshotId", [
  {
    // checkPageAccess denies the stranger at "edit" level → 403 today (§6(f)).
    tag: "[versions.route] GET /:entityType/:entityId/versions/:snapshotId",
    variant: "outsider",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/page/${s.pageA.id}/versions/${s.snapshotA.id}`),
    assert: refused403or404,
  },
  {
    tag: "[versions.route] GET /:entityType/:entityId/versions/:snapshotId",
    variant: "demo",
    actor: (s) => s.world.demo.user,
    fire: (s) => fire("GET", `/page/${s.pageA.id}/versions/${s.snapshotA.id}`),
    assert: refused403or404,
  },
  {
    // THE hole (§4 "Read any snapshot's full contents"): the guard only checks
    // the entity in the URL — B's own page — never whether the snapshotId
    // belongs to that entity. B's owner reads A's snapshot payload.
    tag: "[versions.route] GET /:entityType/:entityId/versions/:snapshotId",
    variant: "id-mixing",
    actor: (s) => s.world.b.owner,
    fire: (s) => fire("GET", `/page/${s.pageB.id}/versions/${s.snapshotA.id}`),
  },
]);

// ─── Controls (§6) ───────────────────────────────────────────────────────────
// A's owner and A's plain member keep their access, proving the seeds and the
// request bodies are valid. Publishing/portal WRITES are owner-only controls:
// §2a gives those writes to `access_settings`, which the built-in Member role
// does not hold, so the member-2xx control would be wrong there forever.

describe("controls — A's owner and member keep access", () => {
  let s: Seed;
  beforeEach(async () => {
    s = await seedFamily();
  });

  it("[publishing.route] POST /workspaces/:id/publish — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/publish`, {
      pageId: s.pageOfOwner.id,
      slug: "ctl-publish",
      mode: "live",
    });
    expectOk(res);
  });

  it("[publishing.route] GET /workspaces/:id/published-pages — owner and member controls", async () => {
    await runControls("list published pages", s.world, () =>
      fire("GET", `/workspaces/${s.world.a.workspace.id}/published-pages`),
    );
  });

  it("[publishing.route] PATCH /published-pages/:id — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("PATCH", `/published-pages/${s.pagePub.id}`, {
      workspaceId: s.world.a.workspace.id,
      seoTitle: "ctl",
    });
    expectOk(res);
  });

  it("[publishing.route] DELETE /published-pages/:id — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("DELETE", `/published-pages/${s.pagePub.id}`, {
      workspaceId: s.world.a.workspace.id,
    });
    expectOk(res);
  });

  // The web app sends the PublishedPage ROW id (GET /published-pages list
  // item) with no workspace id — this is the defect fix's own contract.
  it("[publishing.route] DELETE /published-pages/:id — owner control (PublishedPage row id, no workspace id)", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("DELETE", `/published-pages/${s.publishedA.id}`);
    expectOk(res);
    const gone = await prisma.publishedPage.findUnique({ where: { id: s.publishedA.id } });
    expect(gone).toBeNull();
  });

  it("[publishing.route] PATCH /published-pages/:id — owner control (PublishedPage row id)", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("PATCH", `/published-pages/${s.publishedA.id}`, {
      seoTitle: "ctl-row-id",
    });
    expectOk(res);
    const row = await prisma.publishedPage.findUniqueOrThrow({ where: { id: s.publishedA.id } });
    expect(row.seoTitle).toBe("ctl-row-id");
  });

  // T069 moved the password from the query string into the POST body — the
  // old form of this control (GET ?password=…) now answers 401 by design.
  it("[publishing.route] POST /public/:workspaceSlug/:pageSlug — owner and member controls (with password)", async () => {
    await runControls("read own published page", s.world, () =>
      fire("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, { password: s.publicPassword }),
    );
  });

  it("[publishing.route] POST /workspaces/:id/domains — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/domains`, {
      domain: "ctl-owner.example.test",
    });
    expectOk(res);
  });

  it("[publishing.route] POST /domains/:domainId/verify — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("POST", `/domains/${s.domainA.id}/verify`);
    // Spec 078 T168: the owner passes the access_settings guard and reaches
    // the real DNS TXT check; the seeded .test domain does not resolve, so
    // the route answers "not verified yet" (400 VERIFICATION_FAILED) — never
    // a 500. The guard failures for outsiders/demo variants stay 403/404.
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe("VERIFICATION_FAILED");
  });

  it("[publishing.route] DELETE /domains/:domainId — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("DELETE", `/domains/${s.domainA.id}`, { workspaceId: s.world.a.workspace.id });
    expectOk(res);
  });

  it("[publishing.route] GET /workspaces/:id/domains — owner and member controls", async () => {
    await runControls("list domains", s.world, () =>
      fire("GET", `/workspaces/${s.world.a.workspace.id}/domains`),
    );
  });

  it("[wiki.route] POST /workspaces/:id/wikis — owner and member controls", async () => {
    await runControls("create wiki", s.world, (actor) =>
      fire("POST", `/workspaces/${s.world.a.workspace.id}/wikis`, {
        name: `ctl-${actor.id}`,
        homePageId:
          actor.id === s.world.a.owner.id ? s.pageCtlHomeOwner.id : s.pageCtlHomeMember.id,
      }),
    );
  });

  it("[wiki.route] GET /workspaces/:id/wikis — owner and member controls", async () => {
    await runControls("list wikis", s.world, () =>
      fire("GET", `/workspaces/${s.world.a.workspace.id}/wikis`),
    );
  });

  it("[wiki.route] GET /wikis/:id — owner and member controls", async () => {
    await runControls("get wiki", s.world, () => fire("GET", `/wikis/${s.wikiA.id}`));
  });

  it("[wiki.route] PATCH /wikis/:id — owner and member controls", async () => {
    await runControls("update wiki", s.world, (actor) =>
      fire("PATCH", `/wikis/${actor.id === s.world.a.owner.id ? s.wikiOfOwner.id : s.wikiOfMember.id}`, {
        name: `ctl-${actor.id}`,
      }),
    );
  });

  it("[wiki.route] DELETE /wikis/:id — owner and member controls", async () => {
    await runControls("delete wiki", s.world, (actor) =>
      fire("DELETE", `/wikis/${actor.id === s.world.a.owner.id ? s.wikiOfOwner.id : s.wikiOfMember.id}`),
    );
  });

  it("[wiki.route] POST /wikis/:id/pages — owner and member controls", async () => {
    await runControls("add wiki page", s.world, (actor) =>
      fire("POST", `/wikis/${actor.id === s.world.a.owner.id ? s.wikiOfOwner.id : s.wikiOfMember.id}/pages`, {
        pageId: s.pagePub.id,
      }),
    );
  });

  it("[wiki.route] DELETE /wikis/:id/pages/:pageId — owner and member controls", async () => {
    await runControls("remove wiki page", s.world, (actor) =>
      fire(
        "DELETE",
        actor.id === s.world.a.owner.id
          ? `/wikis/${s.wikiOfOwner.id}/pages/${s.pageOfOwner.id}`
          : `/wikis/${s.wikiOfMember.id}/pages/${s.pageOfMember.id}`,
      ),
    );
  });

  it("[wiki.route] POST /wikis/:id/pages/:pageId/verify — owner and member controls", async () => {
    await runControls("verify wiki page", s.world, (actor) =>
      fire(
        "POST",
        actor.id === s.world.a.owner.id
          ? `/wikis/${s.wikiOfOwner.id}/pages/${s.wikiPageOfOwner.id}/verify`
          : `/wikis/${s.wikiOfMember.id}/pages/${s.wikiPageOfMember.id}/verify`,
      ),
    );
  });

  it("[wiki.route] GET /wikis/:id/staleness — owner and member controls", async () => {
    await runControls("wiki staleness", s.world, () => fire("GET", `/wikis/${s.wikiA.id}/staleness`));
  });

  // R23 (spec 078 T112): the asynchronous page export answers 410
  // NOT_AVAILABLE until its worker is real, so "keep access" for entitled
  // members is now the Gone answer rather than a 2xx (outsiders and demo
  // sessions are still refused by the guard — covered by the attack cases).
  it("[wiki.route] POST /workspaces/:id/pages/:pageId/export — owner and member get 410 NOT_AVAILABLE", async () => {
    for (const actor of [s.world.a.owner, s.world.a.member]) {
      setActingUser(actor);
      const res = await fire(
        "POST",
        actor.id === s.world.a.owner.id
          ? `/workspaces/${s.world.a.workspace.id}/pages/${s.pageOfOwner.id}/export`
          : `/workspaces/${s.world.a.workspace.id}/pages/${s.pageOfMember.id}/export`,
        { format: "pdf" },
      );
      expect(res.statusCode).toBe(410);
      const body = res.json() as { error?: { code?: string } };
      expect(body.error?.code).toBe("NOT_AVAILABLE");
    }
  });

  it("[wiki.route] GET /export-jobs/:jobId — requester control", async () => {
    setActingUser(s.world.a.owner); // the job's requester
    const res = await fire("GET", `/export-jobs/${s.exportJobA.id}`);
    expectOk(res);
    expect(res.body).toContain(s.exportJobA.id);
  });

  it("[portal.route] POST /workspaces/:id/portals — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/portals`, {
      name: "ctl portal",
      rootPageId: s.pageOfOwner.id,
    });
    expectOk(res);
  });

  it("[portal.route] GET /workspaces/:id/portals — owner and member controls", async () => {
    await runControls("list portals", s.world, () =>
      fire("GET", `/workspaces/${s.world.a.workspace.id}/portals`),
    );
  });

  it("[portal.route] GET /portals/:id — owner and member controls", async () => {
    await runControls("get portal", s.world, () => fire("GET", `/portals/${s.portalA.id}`));
  });

  it("[portal.route] PATCH /portals/:id — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("PATCH", `/portals/${s.portalA.id}`, { footerText: "ctl" });
    expectOk(res);
  });

  it("[portal.route] DELETE /portals/:id — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("DELETE", `/portals/${s.portalA.id}`);
    expectOk(res);
  });

  it("[portal.route] POST /portals/:id/guests — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("POST", `/portals/${s.portalA.id}/guests`, {
      email: "ctl-owner-guest@test",
      pages: [s.pageOfOwner.id],
    });
    expectOk(res);
  });

  it("[portal.route] DELETE /portals/:id/guests/:guestId — owner control", async () => {
    setActingUser(s.world.a.owner);
    const res = await fire("DELETE", `/portals/${s.portalA.id}/guests/${s.guestA.id}`);
    expectOk(res);
  });

  it("[portal.route] GET /portals/:id/guests — owner control; a member without the right to the settings is refused", async () => {
    setActingUser(s.world.a.owner);
    expectOk(await fire("GET", `/portals/${s.portalA.id}/guests`));
    setActingUser(s.world.a.member);
    expect((await fire("GET", `/portals/${s.portalA.id}/guests`)).statusCode).toBe(403);
  });

  it("[library-folders.route] GET /workspaces/:id/library/:kind/folders — owner and member controls", async () => {
    const { owner, member } = await runControls("list library folders", s.world, () =>
      fire("GET", `/workspaces/${s.world.a.workspace.id}/library/diagram/folders`),
    );
    expect(owner.body).toContain(s.folderA.id);
    expect(member.body).toContain(s.folderA.id); // visible via the workspace grant
  });

  it("[library-folders.route] POST /workspaces/:id/library/:kind/folders — owner and member controls", async () => {
    await runControls("create library folder", s.world, (actor) =>
      fire("POST", `/workspaces/${s.world.a.workspace.id}/library/diagram/folders`, {
        name: `ctl-${actor.id}`,
      }),
    );
  });

  it("[library-folders.route] PATCH /library/:kind/folders/:folderId — owner and member controls", async () => {
    await runControls("update library folder", s.world, (actor) =>
      fire("PATCH", `/library/diagram/folders/${s.folderA.id}`, { name: `ctl-${actor.id}` }),
    );
  });

  it("[library-folders.route] DELETE /library/:kind/folders/:folderId — owner and member controls", async () => {
    await runControls("delete library folder", s.world, (actor) =>
      fire(
        "DELETE",
        actor.id === s.world.a.owner.id
          ? `/library/diagram/folders/${s.folderOfOwner.id}`
          : `/library/diagram/folders/${s.folderOfMember.id}`,
      ),
    );
  });

  it("[library-folders.route] GET /library/:kind/folders/:folderId/permissions — owner and member controls", async () => {
    await runControls("list folder permissions", s.world, () =>
      fire("GET", `/library/diagram/folders/${s.folderA.id}/permissions`),
    );
  });

  it("[library-folders.route] PUT /library/:kind/folders/:folderId/permissions — owner and member controls", async () => {
    await runControls("grant folder permission", s.world, (actor) =>
      fire("PUT", `/library/diagram/folders/${s.folderA.id}/permissions`, {
        // The subject must not be the folder's owner (service validation).
        subjectType: "USER",
        subjectId: actor.id === s.world.a.owner.id ? s.world.a.member.id : s.world.a.guest.id,
        level: "VIEW",
      }),
    );
  });

  it("[library-folders.route] DELETE /library/:kind/folders/:folderId/permissions/:permissionId — owner and member controls", async () => {
    await runControls("revoke folder permission", s.world, (actor) =>
      fire(
        "DELETE",
        actor.id === s.world.a.owner.id
          ? `/library/diagram/folders/${s.folderOfOwner.id}/permissions/${s.grantOfOwner.id}`
          : `/library/diagram/folders/${s.folderOfMember.id}/permissions/${s.grantOfMember.id}`,
      ),
    );
  });

  it("[versions.route] GET /:entityType/:entityId/versions/:snapshotId — owner and member controls", async () => {
    // A's page carries an explicit workspace-level edit PagePermission, so the
    // plain member reads via the page's own permission (§2a versions row).
    await runControls("read snapshot by id", s.world, () =>
      fire("GET", `/page/${s.pageA.id}/versions/${s.snapshotA.id}`),
    );
  });
});

// ─── Rights (§2a / §6) ───────────────────────────────────────────────────────

describe("published-pages list carries the title and status the publish screen shows (T215)", () => {
  let s: Seed;
  beforeEach(async () => {
    s = await seedFamily();
  });

  it("each item has pageTitle and status: active, expired or draft", async () => {
    const wsA = s.world.a.workspace.id;
    const owner = s.world.a.owner.id;
    const expiredPage = await prisma.page.create({
      data: { workspaceId: wsA, ownerId: owner, title: "Expired title" },
    });
    await prisma.publishedPage.create({
      data: {
        pageId: expiredPage.id,
        workspaceId: wsA,
        slug: "list-expired",
        publishedById: owner,
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const draftPage = await prisma.page.create({
      data: { workspaceId: wsA, ownerId: owner, title: "Draft title" },
    });
    await prisma.publishedPage.create({
      data: { pageId: draftPage.id, workspaceId: wsA, slug: "list-draft", publishedById: owner, isActive: false },
    });

    setActingUser(s.world.a.owner);
    const res = await fire("GET", `/workspaces/${wsA}/published-pages`);
    expect(res.statusCode).toBe(200);
    const rows = (res.json() as { data: Array<Record<string, unknown>> }).data;
    const byPage = (pageId: string) => rows.find((r) => r["pageId"] === pageId);
    expect(byPage(s.pagePub.id)).toMatchObject({ pageTitle: `${s.world.secret}-pub`, status: "active" });
    expect(byPage(expiredPage.id)).toMatchObject({ pageTitle: "Expired title", status: "expired" });
    expect(byPage(draftPage.id)).toMatchObject({ pageTitle: "Draft title", status: "draft" });
  });
});

describe("rights — guests and capability-limited members", () => {
  let s: Seed;
  beforeEach(async () => {
    s = await seedFamily();
  });

  // Publishing + portals: write = `access_settings`. Guest and the member
  // whose role lacks `access_settings` must be refused with 403.
  it("guest cannot publish a page (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/publish`, {
      pageId: s.pageOfOwner.id,
      slug: "guest-publish",
    });
    expectForbidden(res);
  });

  it("member without access_settings cannot publish a page (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/publish`, {
      pageId: s.pageOfOwner.id,
      slug: "limited-publish",
    });
    expectForbidden(res);
  });

  it("guest cannot update publish config (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("PATCH", `/published-pages/${s.pagePub.id}`, {
      workspaceId: s.world.a.workspace.id,
      seoTitle: "guest",
    });
    expectForbidden(res);
  });

  it("member without access_settings cannot update publish config (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("PATCH", `/published-pages/${s.pagePub.id}`, {
      workspaceId: s.world.a.workspace.id,
      seoTitle: "limited",
    });
    expectForbidden(res);
  });

  it("guest cannot unpublish (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("DELETE", `/published-pages/${s.pagePub.id}`, {
      workspaceId: s.world.a.workspace.id,
    });
    expectForbidden(res);
  });

  it("member without access_settings cannot unpublish (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("DELETE", `/published-pages/${s.pagePub.id}`, {
      workspaceId: s.world.a.workspace.id,
    });
    expectForbidden(res);
  });

  // Same right when the caller uses the PublishedPage ROW id (what the web
  // app sends) instead of the Page id.
  it("member without access_settings cannot unpublish via the PublishedPage row id (403)", async () => {
    setActingUser(s.world.a.member);
    const res = await fire("DELETE", `/published-pages/${s.publishedA.id}`);
    expectForbidden(res);
  });

  it("member without access_settings cannot update publish config via the PublishedPage row id (403)", async () => {
    setActingUser(s.world.a.member);
    const res = await fire("PATCH", `/published-pages/${s.publishedA.id}`, { seoTitle: "member-row-id" });
    expectForbidden(res);
  });

  it("guest cannot register a domain (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/domains`, {
      domain: "guest.example.test",
    });
    expectForbidden(res);
  });

  it("member without access_settings cannot register a domain (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/domains`, {
      domain: "limited.example.test",
    });
    expectForbidden(res);
  });

  it("guest cannot verify a domain (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("POST", `/domains/${s.domainA.id}/verify`);
    expectForbidden(res);
  });

  it("member without access_settings cannot verify a domain (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("POST", `/domains/${s.domainA.id}/verify`);
    expectForbidden(res);
  });

  it("guest cannot remove a domain (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("DELETE", `/domains/${s.domainA.id}`, { workspaceId: s.world.a.workspace.id });
    expectForbidden(res);
  });

  it("member without access_settings cannot remove a domain (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("DELETE", `/domains/${s.domainA.id}`, { workspaceId: s.world.a.workspace.id });
    expectForbidden(res);
  });

  it("guest may read the published-pages list (active member read)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("GET", `/workspaces/${s.world.a.workspace.id}/published-pages`);
    expectOk(res);
  });

  it("member without access_settings may read the domains list (active member read)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("GET", `/workspaces/${s.world.a.workspace.id}/domains`);
    expectOk(res);
  });

  // Wikis: write = member other than guest. Reads follow the page's own
  // permission, otherwise any active member.
  it("guest cannot create a wiki (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/wikis`, {
      name: "guest wiki",
      homePageId: s.pageCtlHomeOwner.id,
    });
    expectForbidden(res);
  });

  it("guest cannot update a wiki (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("PATCH", `/wikis/${s.wikiA.id}`, { name: "guest" });
    expectForbidden(res);
  });

  it("guest cannot delete a wiki (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("DELETE", `/wikis/${s.wikiOfOwner.id}`);
    expectForbidden(res);
  });

  it("guest cannot add a wiki page (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("POST", `/wikis/${s.wikiOfOwner.id}/pages`, { pageId: s.pagePub.id });
    expectForbidden(res);
  });

  it("guest cannot remove a wiki page (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("DELETE", `/wikis/${s.wikiOfOwner.id}/pages/${s.pageOfOwner.id}`);
    expectForbidden(res);
  });

  it("guest cannot verify a wiki page (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("POST", `/wikis/${s.wikiOfOwner.id}/pages/${s.wikiPageOfOwner.id}/verify`);
    expectForbidden(res);
  });

  it("guest may read the wiki list (active member read)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("GET", `/workspaces/${s.world.a.workspace.id}/wikis`);
    expectOk(res);
  });

  it("guest may read a wiki (active member read)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("GET", `/wikis/${s.wikiA.id}`);
    expectOk(res);
  });

  // Portals: write = `access_settings`.
  it("guest cannot create a portal (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/portals`, {
      name: "guest portal",
      rootPageId: s.pageOfOwner.id,
    });
    expectForbidden(res);
  });

  it("member without access_settings cannot create a portal (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/portals`, {
      name: "limited portal",
      rootPageId: s.pageOfOwner.id,
    });
    expectForbidden(res);
  });

  it("guest cannot update a portal (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("PATCH", `/portals/${s.portalA.id}`, { footerText: "guest" });
    expectForbidden(res);
  });

  it("member without access_settings cannot update a portal (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("PATCH", `/portals/${s.portalA.id}`, { footerText: "limited" });
    expectForbidden(res);
  });

  it("guest cannot delete a portal (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("DELETE", `/portals/${s.portalA.id}`);
    expectForbidden(res);
  });

  it("guest cannot invite a portal guest (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("POST", `/portals/${s.portalA.id}/guests`, {
      email: "guest-invite@test",
      pages: [s.pageOfOwner.id],
    });
    expectForbidden(res);
  });

  it("member without access_settings cannot invite a portal guest (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("POST", `/portals/${s.portalA.id}/guests`, {
      email: "limited-invite@test",
      pages: [s.pageOfOwner.id],
    });
    expectForbidden(res);
  });

  it("guest cannot revoke a portal guest (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("DELETE", `/portals/${s.portalA.id}/guests/${s.guestA.id}`);
    expectForbidden(res);
  });

  it("member without access_settings cannot revoke a portal guest (403)", async () => {
    setActingUser(s.world.a.limited);
    const res = await fire("DELETE", `/portals/${s.portalA.id}/guests/${s.guestA.id}`);
    expectForbidden(res);
  });

  it("guest may read the portal list (active member read)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("GET", `/workspaces/${s.world.a.workspace.id}/portals`);
    expectOk(res);
  });

  // Library folders: write = member other than guest.
  it("guest cannot create a library folder (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/library/diagram/folders`, {
      name: "guest folder",
    });
    expectForbidden(res);
  });

  it("guest cannot update a library folder (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("PATCH", `/library/diagram/folders/${s.folderA.id}`, { name: "guest" });
    expectForbidden(res);
  });

  it("guest cannot delete a library folder (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("DELETE", `/library/diagram/folders/${s.folderOfOwner.id}`);
    expectForbidden(res);
  });

  it("guest cannot grant a folder permission (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("PUT", `/library/diagram/folders/${s.folderA.id}/permissions`, {
      subjectType: "USER",
      subjectId: s.world.a.member.id,
      level: "VIEW",
    });
    expectForbidden(res);
  });

  it("guest cannot revoke a folder permission (403)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire(
      "DELETE",
      `/library/diagram/folders/${s.folderOfOwner.id}/permissions/${s.grantOfOwner.id}`,
    );
    expectForbidden(res);
  });

  it("guest may list library folders shared with the workspace (folder's own permission)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("GET", `/workspaces/${s.world.a.workspace.id}/library/diagram/folders`);
    expectOk(res);
    expect(res.body).toContain(s.folderA.id);
  });

  // Versions: read follows the page's own permission (the workspace-level edit
  // grant seeded on pageA), otherwise the active-member floor.
  it("guest may read a page snapshot (page's own permission)", async () => {
    setActingUser(s.world.a.guest);
    const res = await fire("GET", `/page/${s.pageA.id}/versions/${s.snapshotA.id}`);
    expectOk(res);
  });

  // Export jobs: only the requester may read the job's status.
  it("a member of A who is not the requester cannot read the export job (404)", async () => {
    setActingUser(s.world.a.member);
    const res = await fire("GET", `/export-jobs/${s.exportJobA.id}`);
    expectRefused(res);
  });
});

// ─── Public published-page routes (spec 078, T069) ──────────────────────────
//
// GET/POST /public/:workspaceSlug/:pageSlug are now truly public: the auth
// plugin lets the two route patterns through for anonymous callers, the
// password travels only in the POST body, wrong guesses are capped per client
// address + page, and everything "not there" answers one uniform 404.
// Anonymous here = setActingUser(null) — the harness app has no auth plugin,
// so the plugin-level cases live in their own describe at the bottom of this
// file, which builds an app with the REAL auth plugin.

describe("public published-page routes (078 T069) — anonymous via the harness app", () => {
  let s: Seed;
  beforeEach(async () => {
    s = await seedFamily();
  });

  /** Fire through the raw inject so header assertions are possible. */
  async function injectRaw(
    method: Method,
    url: string,
    opts: { body?: Record<string, unknown>; headers?: Record<string, string> } = {},
  ) {
    return app.inject({
      method,
      url,
      ...(opts.body !== undefined ? { payload: opts.body } : {}),
      ...(opts.headers !== undefined ? { headers: opts.headers } : {}),
    });
  }

  it("each block carries reader-facing fields only — no page id, no author ids, no timestamps (T215)", async () => {
    await prisma.pageBlock.create({
      data: {
        pageId: s.pagePub.id,
        type: "paragraph",
        content: { text: "hello reader" } as Prisma.InputJsonValue,
        position: 1,
        createdById: s.world.a.owner.id,
        updatedById: s.world.a.member.id,
      },
    });
    setActingUser(null);
    const res = await fire("GET", `/public/${s.aSlug}/pub-page`);
    expect(res.statusCode).toBe(200);
    const blocks = (res.json() as { data: { blocks: Array<Record<string, unknown>> } }).data.blocks;
    const block = blocks.find((b) => b["type"] === "paragraph");
    expect(block).toBeDefined();
    // Spec 079: the public read emits the canonical block, one document node.
    expect(block!["content"]).toEqual({ type: "paragraph", content: [{ type: "text", text: "hello reader" }] });
    for (const internal of ["pageId", "createdById", "updatedById", "createdAt", "updatedAt"]) {
      expect(block!, `block must not carry "${internal}"`).not.toHaveProperty(internal);
    }
    expect(res.body).not.toContain(s.world.a.owner.id);
    expect(res.body).not.toContain(s.world.a.member.id);
  });

  // T215 part 2: an allow-list per block type. Every block below carries LEAK in
  // each field the reader does not draw, and real page/user ids where a block
  // type could carry them. The reader-visible strings must survive; LEAK and
  // the ids must not appear anywhere in the response. A block type that is not
  // on the list (or a synced copy) comes back as a placeholder: content null,
  // props {}.
  it("T215: every block type returns only its allow-listed fields (a secret planted elsewhere never travels)", async () => {
    const LEAK = `leak-${s.world.secret}`;
    const owner = s.world.a.owner.id;
    type Planted = {
      type: string;
      content: Prisma.InputJsonValue;
      props: Prisma.InputJsonValue;
      allowed: boolean;
      visible: string[];
    };
    const planted: Planted[] = [
      // On the allow-list: the reader draws these.
      { type: "paragraph", content: { text: "visible-paragraph", secret: LEAK }, props: { secret: LEAK }, allowed: true, visible: ["visible-paragraph"] },
      { type: "heading", content: { text: "visible-heading", secret: LEAK }, props: { level: 2, secret: LEAK }, allowed: true, visible: ["visible-heading"] },
      { type: "bulletListItem", content: [{ text: "visible-bullet", ref: LEAK }], props: { secret: LEAK }, allowed: true, visible: ["visible-bullet"] },
      { type: "numberedListItem", content: [{ text: "visible-numbered", ref: LEAK }], props: { secret: LEAK }, allowed: true, visible: ["visible-numbered"] },
      { type: "checkListItem", content: [{ text: "visible-check", checked: true, ref: LEAK }], props: { secret: LEAK }, allowed: true, visible: ["visible-check"] },
      { type: "quote", content: { text: "visible-quote", secret: LEAK }, props: { secret: LEAK }, allowed: true, visible: ["visible-quote"] },
      { type: "callout", content: { text: "visible-callout", secret: LEAK }, props: { icon: "💡", color: "blue", secret: LEAK }, allowed: true, visible: ["visible-callout"] },
      { type: "codeBlock", content: { text: "visible-code", secret: LEAK }, props: { language: "ts", secret: LEAK }, allowed: true, visible: ["visible-code"] },
      { type: "divider", content: { secret: LEAK }, props: { secret: LEAK }, allowed: true, visible: [] },
      { type: "image", content: { secret: LEAK }, props: { url: "https://cdn.example.com/a.png", alt: "visible-image", width: 320, secret: LEAK }, allowed: true, visible: ["visible-image", "https://cdn.example.com/a.png"] },
      { type: "table", content: { rows: [["visible-cell"]], secret: LEAK }, props: { secret: LEAK }, allowed: true, visible: ["visible-cell"] },
      {
        type: "toggle",
        content: {
          text: "visible-toggle",
          secret: LEAK,
          blocks: [{ id: "toggle-child", type: "paragraph", content: { text: "visible-child", secret: LEAK }, props: { secret: LEAK }, createdById: owner }],
        },
        props: { secret: LEAK },
        allowed: true,
        visible: ["visible-toggle", "visible-child"],
      },
      { type: "equation", content: { text: "visible-equation", secret: LEAK }, props: { secret: LEAK }, allowed: true, visible: ["visible-equation"] },
      { type: "bookmark", content: { url: "https://example.com/read", text: "visible-bookmark", secret: LEAK }, props: { url: "https://example.com/read", title: "visible-title", secret: LEAK }, allowed: true, visible: ["visible-title", "https://example.com/read"] },
      { type: "tableOfContents", content: { secret: LEAK }, props: { secret: LEAK }, allowed: true, visible: [] },
      {
        type: "columnList",
        content: { columns: [{ blocks: [{ id: "column-child", type: "paragraph", content: { text: "visible-column" }, props: { secret: LEAK }, createdById: owner }], secret: LEAK }] },
        props: { ratio: "1:1", secret: LEAK },
        allowed: true,
        visible: ["visible-column"],
      },
      // Not on the list: placeholders. The reader draws none of these.
      { type: "pageMention", content: { pageId: s.pageA.id, title: LEAK }, props: { pageId: s.pageA.id, userId: owner, secret: LEAK }, allowed: false, visible: [] },
      { type: "taskMention", content: { title: LEAK }, props: { taskId: LEAK, userId: owner }, allowed: false, visible: [] },
      { type: "form", content: { secret: LEAK }, props: { targetId: LEAK, fields: [{ key: LEAK }], fieldMappings: [{ targetFieldId: LEAK }] }, allowed: false, visible: [] },
      { type: "whiteboard_embed", content: { secret: LEAK }, props: { whiteboardId: LEAK }, allowed: false, visible: [] },
      { type: "whiteboard", content: { drawioXml: LEAK }, props: { secret: LEAK }, allowed: false, visible: [] },
      { type: "embed", content: { secret: LEAK }, props: { sourceType: "base_table", sourceId: LEAK }, allowed: false, visible: [] },
      { type: "video", content: { url: LEAK }, props: { src: LEAK }, allowed: false, visible: [] },
      // A synced copy of an allow-listed type is still a placeholder: its
      // content is the source block's, which this page's publisher may not have published.
      { type: "paragraph", content: { text: LEAK }, props: { _syncedFrom: LEAK }, allowed: false, visible: [] },
    ];

    const rows: Array<{ id: string; type: string; allowed: boolean; visible: string[] }> = [];
    for (const [i, p] of planted.entries()) {
      const row = await prisma.pageBlock.create({
        data: {
          pageId: s.pagePub.id,
          type: p.type,
          content: p.content,
          props: p.props,
          position: 100 + i,
          createdById: owner,
          updatedById: s.world.a.member.id,
        },
      });
      rows.push({ id: row.id, type: p.type, allowed: p.allowed, visible: p.visible });
    }

    setActingUser(null);
    const res = await fire("GET", `/public/${s.aSlug}/pub-page`);
    expect(res.statusCode).toBe(200);
    const blocks = (res.json() as { data: { blocks: Array<Record<string, unknown>> } }).data.blocks;

    expect(res.body, "a planted secret travels").not.toContain(LEAK);
    expect(res.body, "a page id beyond the page travels").not.toContain(s.pageA.id);
    expect(res.body, "a user id travels").not.toContain(owner);
    for (const r of rows) {
      const got = blocks.find((b) => b["id"] === r.id);
      expect(got, `${r.type} block is returned`).toBeDefined();
      expect(got!["type"], `${r.type} keeps its type`).toBe(r.type);
      if (!r.allowed) {
        expect(got!["content"], `${r.type} is an empty placeholder`).toBeNull();
        expect(got!["props"], `${r.type} is an empty placeholder`).toEqual({});
      }
      for (const v of r.visible) {
        expect(res.body, `${r.type} keeps ${v}`).toContain(v);
      }
    }
  });

  it("T215: a snapshot's stored blocks are filtered by the same allow-list", async () => {
    const LEAK = `leak-${s.world.secret}`;
    const owner = s.world.a.owner.id;
    const snapPage = await prisma.page.create({
      data: { workspaceId: s.world.a.workspace.id, ownerId: owner, title: "snap" },
    });
    await prisma.publishedPage.create({
      data: {
        pageId: snapPage.id,
        workspaceId: s.world.a.workspace.id,
        slug: "snap-page",
        publishedById: owner,
        mode: "snapshot",
        snapshotAt: new Date(),
        snapshotBlocks: [
          {
            id: "snap-mention",
            pageId: s.pageA.id,
            type: "pageMention",
            content: { title: LEAK },
            props: { pageId: s.pageA.id },
            parentBlockId: null,
            position: 1,
            createdById: owner,
          },
          {
            id: "snap-para",
            pageId: snapPage.id,
            type: "paragraph",
            content: { text: "visible-snap", secret: LEAK },
            props: { secret: LEAK },
            parentBlockId: null,
            position: 2,
            createdById: owner,
          },
        ] as Prisma.InputJsonValue,
      },
    });
    setActingUser(null);
    const res = await fire("GET", `/public/${s.aSlug}/snap-page`);
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(LEAK);
    expect(res.body).not.toContain(s.pageA.id);
    expect(res.body).not.toContain(owner);
    expect(res.body).toContain("visible-snap");
    const blocks = (res.json() as { data: { blocks: Array<Record<string, unknown>> } }).data.blocks;
    const mention = blocks.find((b) => b["id"] === "snap-mention");
    expect(mention!["content"]).toBeNull();
    expect(mention!["props"]).toEqual({});
  });

  it("anonymous GET of an unprotected published page → 200 with the public shape only", async () => {
    setActingUser(null);
    const res = await fire("GET", `/public/${s.aSlug}/pub-page`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { success: boolean; data: Record<string, unknown> };
    expect(body.success).toBe(true);
    expect(body.data["slug"]).toBe("pub-page");
    expect(body.data["mode"]).toBe("live");
    expect(body.data).toHaveProperty("pageTitle");
    expect(body.data).toHaveProperty("blocks");
    expect(Array.isArray(body.data["blocks"])).toBe(true);
    expect(body.data).toHaveProperty("seoTitle");
    expect(body.data).toHaveProperty("denyIndexing");
    expect(body.data).toHaveProperty("snapshotAt");
    expect(body.data).toHaveProperty("expiresAt");
    // No internal ids, no duplicate snapshot, no bookkeeping fields.
    for (const forbidden of [
      "id",
      "pageId",
      "workspaceId",
      "publishedById",
      "customDomainId",
      "snapshotBlocks",
      "hasPassword",
      "isActive",
      "createdAt",
      "updatedAt",
    ]) {
      expect(body.data).not.toHaveProperty(forbidden);
    }
    // And none of A's row ids anywhere in the body.
    for (const id of s.aIds) {
      expect(res.body).not.toContain(id);
    }
  });

  it("anonymous GET of a protected page → 401 PASSWORD_REQUIRED", async () => {
    setActingUser(null);
    const res = await fire("GET", `/public/${s.aSlug}/${PUBLIC_SLUG}`);
    expect(res.statusCode).toBe(401);
    const body = res.json() as { error?: { code?: string } };
    expect(body.error?.code).toBe("PASSWORD_REQUIRED");
  });

  it("anonymous GET of a protected page with the RIGHT password in the query → still 401 PASSWORD_REQUIRED", async () => {
    setActingUser(null);
    const res = await fire(
      "GET",
      `/public/${s.aSlug}/${PUBLIC_SLUG}?password=${encodeURIComponent(s.publicPassword)}`,
    );
    expect(res.statusCode).toBe(401);
    const body = res.json() as { error?: { code?: string } };
    expect(body.error?.code).toBe("PASSWORD_REQUIRED");
  });

  it("anonymous POST with the right password → 200 public shape + Cache-Control: no-store", async () => {
    setActingUser(null);
    const res = await injectRaw("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, {
      body: { password: s.publicPassword },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.json() as { success: boolean; data: Record<string, unknown> };
    expect(body.success).toBe(true);
    expect(body.data["slug"]).toBe(PUBLIC_SLUG);
    for (const forbidden of ["id", "pageId", "workspaceId", "publishedById", "hasPassword"]) {
      expect(body.data).not.toHaveProperty(forbidden);
    }
  });

  it("anonymous POST with a wrong password → 401", async () => {
    setActingUser(null);
    const res = await fire("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, {
      password: `wrong-${s.world.secret}`,
    });
    expect(res.statusCode).toBe(401);
    const body = res.json() as { error?: { code?: string } };
    expect(body.error?.code).toBe("INVALID_PASSWORD");
  });

  it("anonymous POST with a body that fails validation → 400", async () => {
    setActingUser(null);
    for (const bad of [{}, { password: "" }, { password: 123 }, { password: "x".repeat(201) }]) {
      const res = await fire("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, bad);
      expect(res.statusCode, `body ${JSON.stringify(bad).slice(0, 40)}`).toBe(400);
      const body = res.json() as { error?: { code?: string } };
      expect(body.error?.code).toBe("VALIDATION");
    }
  });

  it("an unprotected page carries neither X-Robots-Tag nor Cache-Control", async () => {
    setActingUser(null);
    const res = await injectRaw("GET", `/public/${s.aSlug}/pub-page`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-robots-tag"]).toBeUndefined();
    expect(res.headers["cache-control"]).toBeUndefined();
  });

  it("denyIndexing: true → X-Robots-Tag: noindex", async () => {
    const row = await prisma.publishedPage.create({
      data: {
        pageId: s.pageCtlHomeOwner.id,
        workspaceId: s.world.a.workspace.id,
        slug: "pub-noindex",
        publishedById: s.world.a.owner.id,
        denyIndexing: true,
      },
    });
    setActingUser(null);
    try {
      const res = await injectRaw("GET", `/public/${s.aSlug}/${row.slug}`);
      expect(res.statusCode).toBe(200);
      expect(res.headers["x-robots-tag"]).toBe("noindex");
    } finally {
      await prisma.publishedPage.delete({ where: { id: row.id } });
    }
  });

  it("expired → 410", async () => {
    const page = await prisma.page.create({
      data: { workspaceId: s.world.a.workspace.id, ownerId: s.world.a.owner.id, title: "expired" },
    });
    await prisma.publishedPage.create({
      data: {
        pageId: page.id,
        workspaceId: s.world.a.workspace.id,
        slug: "pub-expired",
        publishedById: s.world.a.owner.id,
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    setActingUser(null);
    const res = await fire("GET", `/public/${s.aSlug}/pub-expired`);
    expect(res.statusCode).toBe(410);
  });

  it("unknown workspace, unknown page slug, inactive publication, soft-deleted page → byte-identical 404 bodies", async () => {
    // inactive publication
    await prisma.publishedPage.create({
      data: {
        pageId: s.pageCtlHomeMember.id,
        workspaceId: s.world.a.workspace.id,
        slug: "pub-inactive",
        publishedById: s.world.a.owner.id,
        isActive: false,
      },
    });
    // publication of a soft-deleted page
    const deadPage = await prisma.page.create({
      data: { workspaceId: s.world.a.workspace.id, ownerId: s.world.a.owner.id, title: "dead" },
    });
    await prisma.page.update({ where: { id: deadPage.id }, data: { deletedAt: new Date() } });
    await prisma.publishedPage.create({
      data: {
        pageId: deadPage.id,
        workspaceId: s.world.a.workspace.id,
        slug: "pub-dead-page",
        publishedById: s.world.a.owner.id,
      },
    });

    setActingUser(null);
    const urls = [
      `/public/no-such-ws-${s.world.secret.toLowerCase()}/pub-page`, // unknown workspace slug
      `/public/${s.aSlug}/no-such-page`, // unknown page slug
      `/public/${s.aSlug}/pub-inactive`, // inactive publication
      `/public/${s.aSlug}/pub-dead-page`, // soft-deleted page
    ];
    const bodies: string[] = [];
    for (const url of urls) {
      const res = await fire("GET", url);
      expect(res.statusCode, url).toBe(404);
      const body = res.json() as { error?: { code?: string; message?: string } };
      expect(body.error?.code, url).toBe("NOT_FOUND");
      expect(body.error?.message, url).toBe("Not found");
      bodies.push(res.body);
    }
    expect(new Set(bodies).size).toBe(1);

    // The POST path refuses identically.
    const post = await fire("POST", `/public/${s.aSlug}/no-such-page`, { password: "x" });
    expect(post.statusCode).toBe(404);
    expect(post.body).toBe(bodies[0]);
  });

  // ── Wrong-guess cap (10 / 10 min per client address + page) ──

  it("11 wrong POSTs from one address → the 11th is 429 with Retry-After", async () => {
    setActingUser(null);
    process.env["CLIENT_IP_HEADER"] = "x-forwarded-for";
    try {
      for (let i = 1; i <= 10; i++) {
        const res = await injectRaw("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, {
          body: { password: `wrong-${i}` },
          headers: { "x-forwarded-for": "10.1.0.1" },
        });
        expect(res.statusCode, `wrong attempt ${i}`).toBe(401);
      }
      const eleventh = await injectRaw("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, {
        body: { password: "wrong-11" },
        headers: { "x-forwarded-for": "10.1.0.1" },
      });
      expect(eleventh.statusCode).toBe(429);
      const retryAfter = Number(eleventh.headers["retry-after"]);
      expect(Number.isFinite(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(600);
    } finally {
      delete process.env["CLIENT_IP_HEADER"];
    }
  });

  it("a different address is not limited by another address's wrong guesses (control)", async () => {
    setActingUser(null);
    process.env["CLIENT_IP_HEADER"] = "x-forwarded-for";
    try {
      for (let i = 1; i <= 11; i++) {
        await injectRaw("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, {
          body: { password: `wrong-${i}` },
          headers: { "x-forwarded-for": "10.2.0.1" },
        });
      }
      const other = await injectRaw("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, {
        body: { password: `wrong-other` },
        headers: { "x-forwarded-for": "10.2.0.2" },
      });
      expect(other.statusCode).toBe(401);
    } finally {
      delete process.env["CLIENT_IP_HEADER"];
    }
  });

  it("a correct password after 3 wrong ones still succeeds (control)", async () => {
    setActingUser(null);
    process.env["CLIENT_IP_HEADER"] = "x-forwarded-for";
    try {
      for (let i = 1; i <= 3; i++) {
        const wrong = await injectRaw("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, {
          body: { password: `wrong-${i}` },
          headers: { "x-forwarded-for": "10.3.0.1" },
        });
        expect(wrong.statusCode, `wrong attempt ${i}`).toBe(401);
      }
      const right = await injectRaw("POST", `/public/${s.aSlug}/${PUBLIC_SLUG}`, {
        body: { password: s.publicPassword },
        headers: { "x-forwarded-for": "10.3.0.1" },
      });
      expect(right.statusCode).toBe(200);
    } finally {
      delete process.env["CLIENT_IP_HEADER"];
    }
  });

  // ── Every other publishing route still refuses anonymous callers ──

  it("representative read stays 401 for an anonymous caller: GET /workspaces/:id/published-pages", async () => {
    setActingUser(null);
    const res = await fire("GET", `/workspaces/${s.world.a.workspace.id}/published-pages`);
    expect(res.statusCode).toBe(401);
  });

  it("representative write stays 401 for an anonymous caller: POST /workspaces/:id/publish", async () => {
    setActingUser(null);
    const res = await fire("POST", `/workspaces/${s.world.a.workspace.id}/publish`, {
      pageId: s.pageA.id,
      slug: "anon-publish",
    });
    expect(res.statusCode).toBe(401);
  });
});

// ─── Public routes vs the auth plugin and the assistant host (078 T069) ─────
//
// The harness app above has no auth plugin, so it cannot prove the plugin
// itself lets the two route patterns through — nor that the assistant host
// (mcp.tellzm.com) still refuses them. This describe wires the REAL auth
// plugin (same style as plugins/__tests__/auth.mcp-host.test.ts) in front of
// the real publishing route.

describe("public published-page routes (078 T069) — real auth plugin", () => {
  // Anonymous requests never verify a Clerk token; the plugin only needs the
  // variable present.
  process.env["CLERK_SECRET_KEY"] ??= "sk_test_publishing_authz_suite";

  let pluginApp: FastifyInstance;
  let pluginRedis: Redis;
  let s: Seed;

  beforeAll(async () => {
    process.env["APP_URL"] = "https://tellzm.com";
    process.env["API_PUBLIC_URL"] = "https://api.tellzm.com";
    process.env["MCP_PUBLIC_ORIGIN"] = "https://mcp.tellzm.com";
    pluginRedis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");
    pluginApp = Fastify();
    pluginApp.decorate("prisma", prisma);
    pluginApp.decorate("redis", pluginRedis);
    await pluginApp.register(authPlugin);
    await pluginApp.register(publishingRoute);
    await pluginApp.ready();
  });

  // The suite-wide beforeEach truncates the DB before each test, so — like
  // every other describe in this file — the world is reseeded per test, not
  // in beforeAll.
  beforeEach(async () => {
    s = await seedFamily();
  });

  afterAll(async () => {
    await pluginApp.close();
    await pluginRedis.quit().catch(() => undefined);
  });

  it("with Host mcp.tellzm.com, GET /public/... is 404 from the auth plugin (not the handler)", async () => {
    const res = await pluginApp.inject({
      method: "GET",
      url: `/public/${s.aSlug}/pub-page`,
      headers: { host: "mcp.tellzm.com" },
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { error?: { code?: string } };
    expect(body.error?.code).toBe("NOT_FOUND");
    // The page exists and is unprotected — had the handler run it would have
    // answered 200 (see the api-host control below), so a 404 proves the
    // plugin's assistant-host rule stopped the request before the handler.
  });

  it("with Host mcp.tellzm.com, POST /public/... is 404 from the auth plugin (not the handler)", async () => {
    const res = await pluginApp.inject({
      method: "POST",
      url: `/public/${s.aSlug}/${PUBLIC_SLUG}`,
      headers: { host: "mcp.tellzm.com", "content-type": "application/json" },
      payload: { password: "x" },
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { error?: { code?: string } };
    expect(body.error?.code).toBe("NOT_FOUND");
  });

  it("control: on the api host the plugin lets an anonymous GET /public/... reach the handler (200)", async () => {
    const res = await pluginApp.inject({
      method: "GET",
      url: `/public/${s.aSlug}/pub-page`,
      headers: { host: "api.tellzm.com" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { success?: boolean; error?: { message?: string } };
    expect(body.success).toBe(true);
    expect(body.error?.message).not.toBe("Invalid or missing authentication token");
  });

  it("control: on the api host the plugin still 401s an anonymous management route", async () => {
    const res = await pluginApp.inject({
      method: "GET",
      url: `/workspaces/${s.world.a.workspace.id}/published-pages`,
      headers: { host: "api.tellzm.com" },
    });
    expect(res.statusCode).toBe(401);
    const body = res.json() as { error?: { message?: string } };
    expect(body.error?.message).toBe("Invalid or missing authentication token");
  });
});
