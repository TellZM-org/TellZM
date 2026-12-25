/**
 * T022 (spec 078) — a DEACTIVATED workspace member (WorkspaceMember.isActive
 * = false) and a member of a SOFT-DELETED workspace (Workspace.deletedAt set)
 * must be treated as not a member, everywhere membership is checked.
 *
 * World: the authz-harness seedTwoWorkspaces() + one extra member of A on the
 * built-in ADMIN role whose isActive is then flipped to false. An inactive
 * ADMIN is the sharpest probe: every role/permission gate that forgets
 * isActive lets them straight through the OWNER/ADMIN fast paths, so any 200
 * below is a real authorisation hole, not a capability accident.
 *
 * Every refusal case carries a CONTROL (§6): the SAME request fired as A's
 * OWNER and as A's active plain MEMBER must succeed — a failing control is
 * labelled CONTROL FAILED so the void run is obvious.
 *
 * Blocks:
 *   1. hasCapability — the resolver directly, for a capability the role grants.
 *   2. Eleven representative routes from NINE route files covering every check
 *      family: requirePermission (permission-check), requireCapability,
 *      requireRecordAccess, project-access (task route), page permission + page
 *      create, project members (route-file lookup), tag, team, view-config,
 *      process drafts.
 *   3. Body-workspaceId attack on a requireCapability route: a member of B
 *      sends B's id in the body with A's resource in the URL — the body id
 *      must be ignored and the request refused.
 *   4. Deleted workspace: after A2.deletedAt is set, its own active members
 *      are refused too (pre-controls prove they had access before deletion).
 *
 * App wiring note: the acting-user plumbing is local (the pattern this file's
 * sibling suites — spaces.authz, pages.authz — use), reading a file-local
 * `actingUserId`; the harness's seed and assertion helpers are shared.
 */
import { describe, it, expect, afterAll } from "vitest";
import Fastify from "fastify";
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { hasCapability } from "../../services/permission-resolver.service.js";
import { checkPageAccess } from "../../services/page/page-permission.service.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import projectsRoute from "../projects.route.js";
import tagsRoute from "../tags.route.js";
import teamsRoute from "../teams.route.js";
import viewsRoute from "../views.route.js";
import tasksRoute from "../tasks.route.js";
import pagesRoute from "../pages.route.js";
import baseRecordsRoute from "../base-records.route.js";
import processInstanceDraftsRoute from "../process-instance-drafts.route.js";
import processTemplatesRoute from "../process-templates.route.js";
import {
  seedTwoWorkspaces,
  expectForbidden,
  expectRefused,
  teardownAuthzHarness,
  type HarnessResponse,
  type TwoWorkspaceWorld,
  type UserRow,
} from "./authz-harness.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

// ─── Acting user + app (file-local; see header note) ─────────────────────────

let actingUserId = "";

let appRedis: Redis | null = null;
function redis(): Redis {
  if (!appRedis) appRedis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");
  return appRedis;
}

/** The permission plugin must register first so `fastify.requirePermission`
 *  exists while the route plugins register their handlers. */
const ROUTES: Array<FastifyPluginAsync> = [
  projectsRoute,
  tagsRoute,
  teamsRoute,
  viewsRoute,
  tasksRoute,
  pagesRoute,
  baseRecordsRoute,
  processInstanceDraftsRoute,
  processTemplatesRoute,
];

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis());
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = actingUserId ? await prisma.user.findUnique({ where: { id: actingUserId } }) : null;
  });
  await app.register(permissionPlugin);
  for (const route of ROUTES) {
    await app.register(route);
  }
  await app.ready();
  return app;
}

/** §6 controls: the SAME request as A's OWNER and A's active plain MEMBER must
 *  succeed (2xx) — labelled CONTROL FAILED so a void run is obvious. */
async function runControls(
  name: string,
  world: TwoWorkspaceWorld,
  fire: () => Promise<HarnessResponse>,
): Promise<void> {
  actingUserId = world.a.owner.id;
  const owner = await fire();
  expect(
    owner.statusCode,
    `CONTROL FAILED — "${name}": A's OWNER must keep access, got ${owner.statusCode}`,
  ).toBeGreaterThanOrEqual(200);
  expect(owner.statusCode, `CONTROL FAILED — "${name}": A's OWNER, got ${owner.statusCode}`).toBeLessThan(300);

  actingUserId = world.a.member.id;
  const member = await fire();
  expect(
    member.statusCode,
    `CONTROL FAILED — "${name}": A's plain MEMBER must keep access, got ${member.statusCode}`,
  ).toBeGreaterThanOrEqual(200);
  expect(member.statusCode, `CONTROL FAILED — "${name}": A's plain MEMBER, got ${member.statusCode}`).toBeLessThan(300);
}

// ─── Seeding ──────────────────────────────────────────────────────────────────

type World = {
  world: TwoWorkspaceWorld;
  /** A's former ADMIN member, isActive flipped to false. */
  deactivated: UserRow;
  projectId: string;
  projectViewId: string;
  taskId: string;
  pageId: string;
  tableId: string;
  draftTemplateId: string;
};

async function addDeactivatedAdmin(workspaceId: string): Promise<UserRow> {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `de_${s}`, email: `deactivated-${s}@local`, name: `Deactivated ${s}` },
  });
  const adminRole = await prisma.workspaceRole.findUniqueOrThrow({
    where: { workspaceId_name: { workspaceId, name: BUILT_IN_ROLE_DEFAULTS.ADMIN.name } },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: user.id, role: "ADMIN", isActive: true, roleId: adminRole.id },
  });
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId, userId: user.id } },
    data: { isActive: false, deactivatedAt: new Date() },
  });
  return user;
}

/** Seed A's guarded resources directly (rows, not routes — the routes under
 *  test must not be the thing creating the fixtures). */
async function seedResources(w: TwoWorkspaceWorld): Promise<Omit<World, "world" | "deactivated">> {
  const a = w.a;
  const s = sfx();

  const project = await prisma.project.create({
    data: { workspaceId: a.workspace.id, name: `A Project ${s}`, slug: `a-proj-${s}` },
  });
  await prisma.projectMember.create({
    data: { projectId: project.id, userId: a.owner.id, role: "OWNER" },
  });
  const view = await prisma.projectView.create({
    data: { projectId: project.id, name: "Board", type: "BOARD", config: {} },
  });
  const task = await prisma.task.create({
    data: { projectId: project.id, workspaceId: a.workspace.id, title: "A Task", status: "todo", creatorId: a.owner.id },
  });
  const page = await prisma.page.create({
    data: { workspaceId: a.workspace.id, title: "A Page", ownerId: a.member.id, status: "draft" },
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: a.workspace.id, name: `A Table ${s}`, createdById: a.owner.id },
  });
  const triggerForm = await prisma.form.create({
    data: {
      workspaceId: a.workspace.id,
      name: `A Form ${s}`,
      slug: `a-form-${s}`,
      tableId: table.id,
      fields: [],
      fieldMappings: {},
      createdById: a.owner.id,
    },
  });
  const draftTemplate = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: a.workspace.id,
      name: `A Process ${s}`,
      triggerFormId: triggerForm.id,
      triggerFormRef: "n1",
      masterTableId: table.id,
      createdById: a.owner.id,
      nodes: [],
      edges: [],
    },
  });

  return {
    projectId: project.id,
    projectViewId: view.id,
    taskId: task.id,
    pageId: page.id,
    tableId: table.id,
    draftTemplateId: draftTemplate.id,
  };
}

async function seedDeactivatedWorld(): Promise<World> {
  const world = await seedTwoWorkspaces();
  const deactivated = await addDeactivatedAdmin(world.a.workspace.id);
  const resources = await seedResources(world);
  return { world, deactivated, ...resources };
}

afterAll(async () => {
  if (appRedis) {
    const r = appRedis;
    appRedis = null;
    await r.quit().catch(() => undefined);
  }
  await teardownAuthzHarness();
});

// ─── 1. The resolver ──────────────────────────────────────────────────────────

describe("deactivated member (isActive=false) — resolver and routes", () => {
  it("hasCapability is false for the deactivated member for a capability their role grants; active members keep it", async () => {
    const w = await seedDeactivatedWorld();
    const wsId = w.world.a.workspace.id;
    // ADMIN role grants view_projects — but the member is inactive.
    expect(
      await hasCapability(prisma, w.deactivated.id, wsId, "view_projects"),
      "deactivated ADMIN must hold no capabilities",
    ).toBe(false);
    // CONTROL: A's active plain member (view_projects = "workspace") and owner keep theirs.
    expect(await hasCapability(prisma, w.world.a.member.id, wsId, "view_projects")).toBe(true);
    expect(await hasCapability(prisma, w.world.a.owner.id, wsId, "view_projects")).toBe(true);
  });

  // ─── 2. Representative routes ───────────────────────────────────────────────

  it("requirePermission route (GET projects) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () =>
        app.inject({ method: "GET", url: `/workspaces/${w.world.a.workspace.id}/projects` });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectRefused(res);
      await runControls("list projects", w.world, () => fire());
    } finally {
      await app.close();
    }
  });

  it("requireCapability route (GET process-templates) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () =>
        app.inject({ method: "GET", url: `/workspaces/${w.world.a.workspace.id}/process-templates` });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectForbidden(res);
      await runControls("list process templates", w.world, () => fire());
    } finally {
      await app.close();
    }
  });

  it("requireRecordAccess route (GET base-records by table) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () =>
        app.inject({
          method: "GET",
          url: `/base-records?sourceKind=custom&sourceId=${w.tableId}`,
        });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectRefused(res);
      await runControls("list base records", w.world, () => fire());
    } finally {
      await app.close();
    }
  });

  it("task route (GET /tasks/:id) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () => app.inject({ method: "GET", url: `/tasks/${w.taskId}` });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectRefused(res);
      await runControls("read task", w.world, () => fire());
    } finally {
      await app.close();
    }
  });

  it("page route (GET /pages/:id) refuses the deactivated member even via the admin bypass", async () => {
    // The page is owned by A's plain member, so the deactivated ADMIN can only
    // get in through the workspace-admin bypass — which must check isActive.
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () => app.inject({ method: "GET", url: `/pages/${w.pageId}` });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectRefused(res); // the pages guard answers a deactivated member like a stranger: 404
      // CONTROL: the page's owner (A's active plain member) keeps access.
      actingUserId = w.world.a.member.id;
      const ok = await fire();
      expect(ok.statusCode, `CONTROL FAILED — page owner kept access, got ${ok.statusCode}`).toBe(200);
      // A's OWNER holds the workspace-admin bypass too.
      actingUserId = w.world.a.owner.id;
      const ownerRes = await fire();
      expect(ownerRes.statusCode, `CONTROL FAILED — A's OWNER kept access, got ${ownerRes.statusCode}`).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("page create (POST /workspaces/:id/pages) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () =>
        app.inject({
          method: "POST",
          url: `/workspaces/${w.world.a.workspace.id}/pages`,
          payload: { title: "sneaky page" },
        });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectRefused(res); // the pages guard answers a deactivated member like a stranger: 404
      const count = await prisma.page.count({
        where: { workspaceId: w.world.a.workspace.id, title: "sneaky page" },
      });
      expect(count, "deactivated member must not create a page").toBe(0);
      await runControls("create page", w.world, () => fire());
    } finally {
      await app.close();
    }
  });

  it("project members route (GET /projects/:id/members) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () => app.inject({ method: "GET", url: `/projects/${w.projectId}/members` });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectRefused(res);
      await runControls("list project members", w.world, () => fire());
    } finally {
      await app.close();
    }
  });

  it("tag route (GET /workspaces/:id/tags) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () =>
        app.inject({ method: "GET", url: `/workspaces/${w.world.a.workspace.id}/tags` });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectForbidden(res);
      await runControls("list tags", w.world, () => fire());
    } finally {
      await app.close();
    }
  });

  it("team route (GET /workspaces/:id/teams) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () =>
        app.inject({ method: "GET", url: `/workspaces/${w.world.a.workspace.id}/teams` });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectForbidden(res);
      await runControls("list teams", w.world, () => fire());
    } finally {
      await app.close();
    }
  });

  it("view-config route (GET /views/:id/columns) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () => app.inject({ method: "GET", url: `/views/${w.projectViewId}/columns` });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectRefused(res);
      await runControls("read view columns", w.world, () => fire());
    } finally {
      await app.close();
    }
  });

  it("draft route (POST /workspaces/:id/templates/:tid/draft/new) refuses the deactivated member", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      const fire = () =>
        app.inject({
          method: "POST",
          url: `/workspaces/${w.world.a.workspace.id}/templates/${w.draftTemplateId}/draft/new`,
          payload: {},
        });
      actingUserId = w.deactivated.id;
      const res = await fire();
      expectRefused(res);
      await runControls("create draft", w.world, () => fire());
    } finally {
      await app.close();
    }
  });
});

// ─── 3. A workspaceId in the BODY must be ignored ─────────────────────────────

describe("deactivated member — the page access function itself", () => {
  it("checkPageAccess refuses a deactivated ADMIN at every level, also on a page they own", async () => {
    const w = await seedDeactivatedWorld();
    const ownPage = await prisma.page.create({
      data: { workspaceId: w.world.a.workspace.id, title: "Theirs", ownerId: w.deactivated.id, status: "draft" },
    });
    for (const pageId of [w.pageId, ownPage.id]) {
      for (const level of ["view", "comment", "edit", "admin"] as const) {
        expect(
          await checkPageAccess(prisma, pageId, w.deactivated.id, level),
          `deactivated admin must not have "${level}" on ${pageId === ownPage.id ? "their own page" : "a workspace page"}`,
        ).toBe(false);
      }
    }
    // CONTROL — the page's active owner and the workspace owner can view it.
    expect(await checkPageAccess(prisma, w.pageId, w.world.a.member.id, "view"), "CONTROL FAILED").toBe(true);
    expect(await checkPageAccess(prisma, w.pageId, w.world.a.owner.id, "view"), "CONTROL FAILED").toBe(true);
  });
});

describe("a workspaceId in the BODY must be ignored by requireCapability", () => {
  it("a member of B sending B's id in the body with A's template in the URL is refused", async () => {
    const w = await seedDeactivatedWorld();
    const app = await buildApp();
    try {
      // Attacker: B's OWNER — holds every capability in B, none in A. The body
      // carries B's workspace id; the URL names A's workspace + template.
      // Spec 078 T216: an outsider to A answers the same 404 as a missing
      // template, BEFORE the capability check would run.
      actingUserId = w.world.b.owner.id;
      const attack = await app.inject({
        method: "POST",
        url: `/workspaces/${w.world.a.workspace.id}/templates/${w.draftTemplateId}/draft/new`,
        payload: { workspaceId: w.world.b.workspace.id },
      });
      expectRefused(attack);
      const created = await prisma.processInstanceDraft.count({
        where: { templateId: w.draftTemplateId },
      });
      expect(created, "attack must not mint a draft").toBe(0);

      // CONTROL: A's active plain member fires the same URL with A's id in the
      // body and succeeds (trigger_processes = "team" on the Member role).
      actingUserId = w.world.a.member.id;
      const ok = await app.inject({
        method: "POST",
        url: `/workspaces/${w.world.a.workspace.id}/templates/${w.draftTemplateId}/draft/new`,
        payload: { workspaceId: w.world.a.workspace.id },
      });
      expect(ok.statusCode, `CONTROL FAILED — A's member kept access, got ${ok.statusCode}`).toBe(201);
    } finally {
      await app.close();
    }
  });
});

// ─── 4. Soft-deleted workspace ────────────────────────────────────────────────

describe("soft-deleted workspace — its own members are treated as strangers", () => {
  it("after Workspace.deletedAt is set, hasCapability and membership routes refuse A's own active member", async () => {
    const w = await seedDeactivatedWorld();
    const a = w.world.a;
    const app = await buildApp();
    try {
      // Pre-controls: before deletion the active member has access.
      expect(await hasCapability(prisma, a.member.id, a.workspace.id, "view_projects")).toBe(true);
      actingUserId = a.member.id;
      const before = await app.inject({ method: "GET", url: `/workspaces/${a.workspace.id}/tags` });
      expect(before.statusCode, `CONTROL FAILED — member kept access pre-deletion, got ${before.statusCode}`).toBe(200);

      await prisma.workspace.update({
        where: { id: a.workspace.id },
        data: { deletedAt: new Date(), deletedById: a.owner.id },
      });

      expect(
        await hasCapability(prisma, a.member.id, a.workspace.id, "view_projects"),
        "member of a deleted workspace must hold no capabilities",
      ).toBe(false);
      expect(
        await hasCapability(prisma, a.owner.id, a.workspace.id, "view_projects"),
        "owner of a deleted workspace must hold no capabilities",
      ).toBe(false);

      actingUserId = a.member.id;
      const tags = await app.inject({ method: "GET", url: `/workspaces/${a.workspace.id}/tags` });
      expectForbidden(tags);
      const task = await app.inject({ method: "GET", url: `/tasks/${w.taskId}` });
      expectRefused(task);
      const records = await app.inject({
        method: "GET",
        url: `/base-records?sourceKind=custom&sourceId=${w.tableId}`,
      });
      expectRefused(records);

      // A stranger (B's owner) is refused too — deletion never opens access.
      actingUserId = w.world.b.owner.id;
      const stranger = await app.inject({ method: "GET", url: `/workspaces/${a.workspace.id}/tags` });
      expectForbidden(stranger);
    } finally {
      await app.close();
    }
  });
});
