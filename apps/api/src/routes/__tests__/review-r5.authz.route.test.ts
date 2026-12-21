/**
 * Review round R5 (spec 078 T076) — cross-workspace / deactivated-member /
 * body-id findings, one failing-test-first family per finding.
 *
 * F1  GET /thumbnails/:id.svg now demands a SIGNED address (the id alone was
 *     enough to read any drawing's preview). Refusals are the same 404 a
 *     missing thumbnail gets; a signed address minted by the API keeps working.
 * F2  Author shortcuts that skipped membership: comment PATCH/DELETE, attachment
 *     DELETE, the dashboard task list's query workspaceId, and the personal
 *     deleted-items list. A DEACTIVATED member (or a stranger) must get the
 *     same answer a missing row gets; active members keep everything.
 * F3  The permission helpers themselves: checkPageAccess's owner shortcut,
 *     isTeamMember, the company-grant layer of the capability resolver, and
 *     assertWorkspaceMcpEnabled — each must require active membership and a
 *     live workspace (unit level where the route guard already covers them).
 * F4  Body/URL ids the guard cannot see: a page block's parentBlockId must be
 *     a block of the SAME page; the bucket "effective" route must not read a
 *     foreign task's tags.
 *
 * World: authz-harness seedTwoWorkspaces() (A victim + B attacker + a demo
 * sandbox) re-seeded per test (the shared setup truncates before every test).
 * Refusals: expectRefused / expectNoLeak / expectUnchanged. Every attack has
 * the §6 control: the same request from the caller's own workspace succeeds.
 */
import { describe, it, expect, afterAll } from "vitest";
import Fastify from "fastify";
import { createHmac } from "node:crypto";
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import { Redis } from "ioredis";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import {
  seedTwoWorkspaces,
  expectRefused,
  expectNoLeak,
  expectUnchanged,
  snapshotRows,
  teardownAuthzHarness,
  type TwoWorkspaceWorld,
  type UserRow,
  type HarnessResponse,
} from "./authz-harness.js";
import thumbnailsRoute from "../thumbnails.route.js";
import tasksRoute from "../tasks.route.js";
import attachmentsRoute from "../attachments.route.js";
import dashboardRoute from "../dashboard.route.js";
import deletedItemsRoute from "../deleted-items.route.js";
import pagesRoute from "../pages.route.js";
import bucketsRoute from "../buckets.route.js";
import { thumbnailUrlFor, endOfNextUtcDay } from "../../services/diagram/thumbnail-url.service.js";
import { createWhiteboardInLibrary } from "../../services/diagram/whiteboard.service.js";
import { checkPageAccess } from "../../services/page/page-permission.service.js";
import { isTeamMember, canEditProcessTemplate } from "../../services/process/permissions.js";
import { hasCapability } from "../../services/permission-resolver.service.js";
import { assertWorkspaceMcpEnabled, WorkspaceMcpDisabledError } from "../../services/mcp/scope-guard.js";

// The thumbnail signing key derives from ENCRYPTION_KEY; the runtime container
// sets it, tests set the standard stand-in before anything reads it.
if (!process.env["ENCRYPTION_KEY"]) {
  process.env["ENCRYPTION_KEY"] = "0".repeat(64); // 32 bytes hex
}

const sfx = (): string => Math.random().toString(36).slice(2, 9);

// ─── App plumbing (file-local, the sibling-suites' pattern) ──────────────────

let actingUserId = "";
let appRedis: Redis | null = null;
function redis(): Redis {
  if (!appRedis) appRedis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");
  return appRedis;
}

async function buildApp(routes: FastifyPluginAsync[]): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis());
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = actingUserId ? await prisma.user.findUnique({ where: { id: actingUserId } }) : null;
  });
  for (const route of routes) {
    await app.register(route);
  }
  await app.ready();
  return app;
}

/** §6 controls: the SAME request as A's OWNER and A's active MEMBER must be 2xx. */
async function runControls(
  name: string,
  world: TwoWorkspaceWorld,
  fire: (actor: UserRow) => Promise<HarnessResponse>,
): Promise<void> {
  for (const actor of [world.a.owner, world.a.member]) {
    actingUserId = actor.id;
    const res = await fire(actor);
    expect(
      res.statusCode,
      `CONTROL FAILED — "${name}" as ${actor.id === world.a.owner.id ? "OWNER" : "MEMBER"}, got ${res.statusCode} ${res.body.slice(0, 160)}`,
    ).toBeGreaterThanOrEqual(200);
    expect(res.statusCode, `CONTROL FAILED — "${name}", got ${res.statusCode}`).toBeLessThan(300);
  }
}

// ─── Seeding helpers ─────────────────────────────────────────────────────────

/** An A-member whose membership is then flipped inactive — the R5 attacker. */
async function addDeactivatedMember(workspaceId: string): Promise<UserRow> {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `de_${s}`, email: `deactivated-${s}@local`, name: `Deactivated ${s}` },
  });
  const memberRole = await prisma.workspaceRole.findUniqueOrThrow({
    where: { workspaceId_name: { workspaceId, name: BUILT_IN_ROLE_DEFAULTS.MEMBER.name } },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: user.id, role: "MEMBER", isActive: true, roleId: memberRole.id },
  });
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId, userId: user.id } },
    data: { isActive: false, deactivatedAt: new Date() },
  });
  return user;
}

async function seedProject(world: TwoWorkspaceWorld, label: string) {
  const s = sfx();
  const project = await prisma.project.create({
    data: { workspaceId: world.a.workspace.id, name: `${label} Project ${s}`, slug: `${label}-proj-${s}` },
  });
  await prisma.projectMember.create({
    data: { projectId: project.id, userId: world.a.owner.id, role: "OWNER" },
  });
  return project;
}

function seedTask(input: {
  projectId: string;
  workspaceId: string;
  creatorId: string;
  title: string;
  assigneeId?: string;
  dueToday?: boolean;
}) {
  return prisma.task.create({
    data: {
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      title: input.title,
      status: "todo",
      creatorId: input.creatorId,
      ...(input.assigneeId ? { assigneeId: input.assigneeId } : {}),
      ...(input.dueToday ? { dueDate: new Date() } : {}),
    },
  });
}

afterAll(async () => {
  if (appRedis) {
    const r = appRedis;
    appRedis = null;
    await r.quit().catch(() => undefined);
  }
  await teardownAuthzHarness();
});

// ─── F1: signed thumbnails ───────────────────────────────────────────────────

describe("F1 — GET /thumbnails/:id.svg demands a signed address", () => {
  const DERIVED_KEY = (() => {
    // Same derivation as thumbnail-url.service.ts: HMAC(ENCRYPTION_KEY, "thumbnail-url-v1").
    return createHmac("sha256", Buffer.from(process.env["ENCRYPTION_KEY"]!, "hex"))
      .update("thumbnail-url-v1")
      .digest();
  })();
  const sign = (id: string, exp: number): string =>
    createHmac("sha256", DERIVED_KEY).update(`thumbnail:${id}:${exp}`).digest("hex");

  async function seedBoard(world: TwoWorkspaceWorld, title: string) {
    return prisma.whiteboard.create({
      data: {
        workspaceId: world.a.workspace.id,
        title,
        ownerId: world.a.owner.id,
        scene: {
          shapes: [{ id: "s1", type: "rect", x: 0, y: 0, width: 10, height: 10, style: {}, text: world.secret }],
          connections: [],
          groups: [],
          viewport: { x: 0, y: 0, zoom: 1 },
          schemaVersion: 1,
        },
      },
    });
  }

  it("no signature → 404 Thumbnail not found, nothing read", async () => {
    const world = await seedTwoWorkspaces();
    const wb = await seedBoard(world, "Unsigned");
    const app = await buildApp([thumbnailsRoute]);
    try {
      const res = await app.inject({ method: "GET", url: `/thumbnails/${wb.id}.svg` });
      expectRefused(res);
      expect(res.body).toContain("Thumbnail not found");
    } finally {
      await app.close();
    }
  });

  it("wrong signature → 404", async () => {
    const world = await seedTwoWorkspaces();
    const wb = await seedBoard(world, "Wrong sig");
    const exp = endOfNextUtcDay();
    const app = await buildApp([thumbnailsRoute]);
    try {
      const bogus = "0".repeat(64);
      const res = await app.inject({
        method: "GET",
        url: `/thumbnails/${wb.id}.svg?v=${wb.updatedAt.getTime()}&exp=${exp}&sig=${bogus}`,
      });
      expectRefused(res);
    } finally {
      await app.close();
    }
  });

  it("expired signature (valid sig, exp in the past) → 404", async () => {
    const world = await seedTwoWorkspaces();
    const wb = await seedBoard(world, "Expired");
    const app = await buildApp([thumbnailsRoute]);
    try {
      const expired = Math.floor(Date.now() / 1000) - 60;
      const res = await app.inject({
        method: "GET",
        url: `/thumbnails/${wb.id}.svg?v=${wb.updatedAt.getTime()}&exp=${expired}&sig=${sign(wb.id, expired)}`,
      });
      expectRefused(res);
    } finally {
      await app.close();
    }
  });

  it("signature minted for ANOTHER id → 404", async () => {
    const world = await seedTwoWorkspaces();
    const wb = await seedBoard(world, "Borrowed sig");
    const other = await seedBoard(world, "Other board");
    const app = await buildApp([thumbnailsRoute]);
    try {
      const exp = endOfNextUtcDay();
      const res = await app.inject({
        method: "GET",
        url: `/thumbnails/${wb.id}.svg?v=${wb.updatedAt.getTime()}&exp=${exp}&sig=${sign(other.id, exp)}`,
      });
      expectRefused(res);
    } finally {
      await app.close();
    }
  });

  it("CONTROL: an address taken from a real whiteboard response serves the SVG (200, private cache)", async () => {
    const world = await seedTwoWorkspaces();
    const created = await createWhiteboardInLibrary(
      prisma,
      { userId: world.a.owner.id, workspaceId: world.a.workspace.id },
      "Real address",
    );
    if (!created.ok) throw new Error(`seed failed: ${created.error.message}`);
    const url = created.data.whiteboard.thumbnailUrl;
    expect(url, "the service must return a signed thumbnail address").not.toBeNull();
    expect(url).toContain("exp=");
    expect(url).toContain("sig=");
    const app = await buildApp([thumbnailsRoute]);
    try {
      const res = await app.inject({ method: "GET", url: url! });
      expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
      expect(res.headers["content-type"]).toContain("image/svg+xml");
      expect(res.headers["cache-control"]).toBe("private, max-age=300");
      expect(res.body).toContain("<svg");
    } finally {
      await app.close();
    }
  });
});

// ─── F2a: comment PATCH/DELETE — the author shortcut needs membership ────────

describe("F2a — comment edit/delete: a deactivated author is refused like a missing row", () => {
  type CW = { world: TwoWorkspaceWorld; deactivated: UserRow; taskId: string; own: string; victims: string[] };

  async function seedCommentWorld(): Promise<CW> {
    const world = await seedTwoWorkspaces();
    const deactivated = await addDeactivatedMember(world.a.workspace.id);
    const project = await seedProject(world, "comments");
    const task = await seedTask({ projectId: project.id, workspaceId: world.a.workspace.id, creatorId: world.a.owner.id, title: "Comment task" });
    const mk = (authorId: string, marker: string) =>
      prisma.comment.create({
        data: { taskId: task.id, authorId, body: { text: marker } },
      });
    const victimOwn = await mk(deactivated.id, world.secret);
    const control = await mk(world.a.member.id, "control-comment");
    const stranger = await mk(world.b.owner.id, "stranger-comment");
    return { world, deactivated, taskId: task.id, own: control.id, victims: [victimOwn.id, stranger.id] };
  }

  it("deactivated author PATCH own comment → 404, comment unchanged", async () => {
    const w = await seedCommentWorld();
    const app = await buildApp([tasksRoute]);
    try {
      actingUserId = w.deactivated.id;
      const snap = await snapshotRows({
        comment: () => prisma.comment.findUniqueOrThrow({ where: { id: w.victims[0]! } }),
      });
      const res = await app.inject({
        method: "PATCH",
        url: `/tasks/${w.taskId}/comments/${w.victims[0]}`,
        payload: { body: { text: "hijacked" } },
      });
      expectRefused(res);
      expectNoLeak(res, w.world.secret, [w.taskId]);
      await expectUnchanged(snap);
    } finally {
      await app.close();
    }
  });

  it("deactivated author DELETE own comment → 404, comment unchanged", async () => {
    const w = await seedCommentWorld();
    const app = await buildApp([tasksRoute]);
    try {
      actingUserId = w.deactivated.id;
      const snap = await snapshotRows({
        comment: () => prisma.comment.findUniqueOrThrow({ where: { id: w.victims[0]! } }),
      });
      const res = await app.inject({ method: "DELETE", url: `/tasks/${w.taskId}/comments/${w.victims[0]}` });
      expectRefused(res);
      await expectUnchanged(snap);
    } finally {
      await app.close();
    }
  });

  it("a stranger (never a member) probing the comment → 404, no existence oracle", async () => {
    const w = await seedCommentWorld();
    const app = await buildApp([tasksRoute]);
    try {
      actingUserId = w.world.b.owner.id;
      const res = await app.inject({
        method: "PATCH",
        url: `/tasks/${w.taskId}/comments/${w.victims[1]}`,
        payload: { body: { text: "outsider" } },
      });
      expectRefused(res);
    } finally {
      await app.close();
    }
  });

  it("CONTROLS: an active author still edits and deletes their own comment; a non-author still gets 403", async () => {
    const w = await seedCommentWorld();
    const app = await buildApp([tasksRoute]);
    try {
      // A's active member edits + deletes their own comment.
      actingUserId = w.world.a.member.id;
      const patch = await app.inject({
        method: "PATCH",
        url: `/tasks/${w.taskId}/comments/${w.own}`,
        payload: { body: { text: "edited" } },
      });
      expect(patch.statusCode, patch.body.slice(0, 160)).toBe(200);
      const del = await app.inject({ method: "DELETE", url: `/tasks/${w.taskId}/comments/${w.own}` });
      expect(del.statusCode, del.body.slice(0, 160)).toBe(200);
      // The same member, editing someone else's comment, still gets 403 — no over-restriction.
      const forbidden = await app.inject({
        method: "PATCH",
        url: `/tasks/${w.taskId}/comments/${w.victims[1]}`,
        payload: { body: { text: "not mine" } },
      });
      expect(forbidden.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });
});

// ─── F2b: attachment DELETE — the uploader shortcut needs membership ─────────

describe("F2b — attachment delete: a deactivated uploader is refused like a missing row", () => {
  async function seedAttachmentWorld() {
    const world = await seedTwoWorkspaces();
    const deactivated = await addDeactivatedMember(world.a.workspace.id);
    const mk = (uploadedById: string, marker: string) =>
      prisma.attachment.create({
        data: {
          workspaceId: world.a.workspace.id,
          name: `${marker}.png`,
          url: `https://x/${marker}`,
          mimeType: "image/png",
          sizeBytes: 1,
          storageKey: null, // no object store round-trip in this test
          uploadedBy: uploadedById,
        },
      });
    const victim = await mk(deactivated.id, world.secret);
    const control = await mk(world.a.member.id, "control");
    return { world, deactivated, victimId: victim.id, controlId: control.id };
  }

  it("deactivated uploader DELETE own attachment → 404, row unchanged", async () => {
    const w = await seedAttachmentWorld();
    const app = await buildApp([attachmentsRoute]);
    try {
      actingUserId = w.deactivated.id;
      const snap = await snapshotRows({
        attachment: () => prisma.attachment.findUniqueOrThrow({ where: { id: w.victimId } }),
      });
      const res = await app.inject({ method: "DELETE", url: `/attachments/${w.victimId}` });
      expectRefused(res);
      expectNoLeak(res, w.world.secret);
      await expectUnchanged(snap);
    } finally {
      await app.close();
    }
  });

  it("CONTROL: an active uploader still deletes their own attachment", async () => {
    const w = await seedAttachmentWorld();
    const app = await buildApp([attachmentsRoute]);
    try {
      actingUserId = w.world.a.member.id;
      const res = await app.inject({ method: "DELETE", url: `/attachments/${w.controlId}` });
      expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
      expect(await prisma.attachment.count({ where: { id: w.controlId } })).toBe(0);
    } finally {
      await app.close();
    }
  });
});

// ─── F2c: GET /dashboard/tasks?workspaceId= — a query id outside the caller's
//     ACTIVE workspaces must be ignored, not override the list ────────────────

describe("F2c — dashboard task list: a query workspaceId must belong to the caller", () => {
  it("a deactivated member passing their old workspace id sees none of its tasks; an active member sees theirs", async () => {
    const world = await seedTwoWorkspaces();
    const deactivated = await addDeactivatedMember(world.a.workspace.id);
    const project = await seedProject(world, "dash");
    const secretTask = await seedTask({
      projectId: project.id,
      workspaceId: world.a.workspace.id,
      creatorId: world.a.owner.id,
      title: `${world.secret} assigned`,
      assigneeId: deactivated.id,
      dueToday: true,
    });
    const controlTask = await seedTask({
      projectId: project.id,
      workspaceId: world.a.workspace.id,
      creatorId: world.a.owner.id,
      title: `control-${sfx()} assigned`,
      assigneeId: world.a.member.id,
      dueToday: true,
    });
    const app = await buildApp([dashboardRoute]);
    try {
      actingUserId = deactivated.id;
      const res = await app.inject({
        method: "GET",
        url: `/dashboard/tasks?workspaceId=${world.a.workspace.id}`,
      });
      expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
      expectNoLeak(res, world.secret, [secretTask.id]);

      await runControls("dashboard tasks", world, async (actor) => {
        const asMember = actor.id === world.a.member.id;
        const r = await app.inject({
          method: "GET",
          url: `/dashboard/tasks?workspaceId=${world.a.workspace.id}`,
        });
        if (asMember) {
          expect(r.body, "CONTROL FAILED — A's member must still see their own assigned task").toContain(
            controlTask.title,
          );
        }
        return r;
      });
    } finally {
      await app.close();
    }
  });
});

// ─── F2d: GET /deleted-items — only rows from still-active memberships ───────

describe("F2d — personal deleted-items list: rows from inactive memberships are hidden", () => {
  async function seedDeleted(world: TwoWorkspaceWorld, deletedById: string, title: string) {
    const project = await seedProject(world, "delitems");
    return prisma.task.create({
      data: {
        projectId: project.id,
        workspaceId: world.a.workspace.id,
        title,
        status: "todo",
        creatorId: world.a.owner.id,
        deletedAt: new Date(),
        deletedById,
      },
    });
  }

  it("a deactivated member's previously deleted items are not listed", async () => {
    const world = await seedTwoWorkspaces();
    const deactivated = await addDeactivatedMember(world.a.workspace.id);
    const victimTask = await seedDeleted(world, deactivated.id, `${world.secret}-deleted`);
    const controlTask = await seedDeleted(world, world.a.member.id, `control-${sfx()}-deleted`);
    const app = await buildApp([deletedItemsRoute]);
    try {
      actingUserId = deactivated.id;
      const res = await app.inject({ method: "GET", url: "/deleted-items" });
      expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
      expectNoLeak(res, world.secret, [victimTask.id]);

      actingUserId = world.a.member.id;
      const ok = await app.inject({ method: "GET", url: "/deleted-items" });
      expect(ok.statusCode, `CONTROL FAILED — active member keeps their list, got ${ok.statusCode}`).toBe(200);
      expect(ok.body, "CONTROL FAILED — active member's deleted item must still be listed").toContain(
        controlTask.title,
      );
    } finally {
      await app.close();
    }
  });
});

// ─── F3: the permission helpers themselves ───────────────────────────────────

describe("F3a — checkPageAccess owner shortcut requires active membership", () => {
  it("a deactivated page owner holds no access (was: full access); an active owner keeps it", async () => {
    const world = await seedTwoWorkspaces();
    const deactivated = await addDeactivatedMember(world.a.workspace.id);
    const victimPage = await prisma.page.create({
      data: { workspaceId: world.a.workspace.id, title: "Deactivated owner page", ownerId: deactivated.id, status: "draft" },
    });
    const controlPage = await prisma.page.create({
      data: { workspaceId: world.a.workspace.id, title: "Active owner page", ownerId: world.a.member.id, status: "draft" },
    });

    expect(
      await checkPageAccess(prisma, victimPage.id, deactivated.id, "view"),
      "deactivated owner must hold no page access",
    ).toBe(false);
    expect(
      await checkPageAccess(prisma, victimPage.id, deactivated.id, "edit"),
      "deactivated owner must hold no page access",
    ).toBe(false);
    expect(
      await checkPageAccess(prisma, controlPage.id, world.a.member.id, "edit"),
      "CONTROL FAILED — active page owner must keep access",
    ).toBe(true);
    // A's OWNER reaches the active-owner page through the workspace-admin bypass.
    expect(await checkPageAccess(prisma, controlPage.id, world.a.owner.id, "edit")).toBe(true);
  });

  it("the owner of a soft-deleted workspace holds no access; live workspace keeps it", async () => {
    const world = await seedTwoWorkspaces();
    const page = await prisma.page.create({
      data: { workspaceId: world.a.workspace.id, title: "Owner page", ownerId: world.a.owner.id, status: "draft" },
    });
    expect(await checkPageAccess(prisma, page.id, world.a.owner.id, "view")).toBe(true);
    await prisma.workspace.update({
      where: { id: world.a.workspace.id },
      data: { deletedAt: new Date(), deletedById: world.a.owner.id },
    });
    expect(
      await checkPageAccess(prisma, page.id, world.a.owner.id, "view"),
      "owner of a deleted workspace must hold no page access",
    ).toBe(false);
  });
});

describe("F3b — isTeamMember / canEditProcessTemplate require an active membership", () => {
  it("a deactivated team member holds no team rights; an active team member keeps them", async () => {
    const world = await seedTwoWorkspaces();
    const deactivated = await addDeactivatedMember(world.a.workspace.id);
    const team = await prisma.team.create({
      data: { workspaceId: world.a.workspace.id, name: `Team ${sfx()}` },
    });
    await prisma.teamMember.createMany({
      data: [
        { teamId: team.id, userId: deactivated.id },
        { teamId: team.id, userId: world.a.member.id },
      ],
    });
    const project = await seedProject(world, "ptemplate");
    const template = await prisma.processTemplate.create({
      data: {
        workspaceId: world.a.workspace.id,
        projectId: project.id,
        ownerTeamId: team.id,
        responsibleUserId: world.a.owner.id,
      },
    });

    expect(
      await isTeamMember(prisma, team.id, deactivated.id),
      "deactivated team member must not count as a team member",
    ).toBe(false);
    expect(
      await canEditProcessTemplate(prisma, template.id, deactivated.id),
      "deactivated team member must not be able to edit the template",
    ).toBe(false);
    expect(
      await isTeamMember(prisma, team.id, world.a.member.id),
      "CONTROL FAILED — active team member keeps team membership",
    ).toBe(true);
    expect(
      await canEditProcessTemplate(prisma, template.id, world.a.member.id),
      "CONTROL FAILED — active team member keeps template edit",
    ).toBe(true);
    expect(await canEditProcessTemplate(prisma, template.id, world.b.owner.id)).toBe(false);
  });
});

describe("F3c — the company-grant layer grants nothing on a soft-deleted workspace", () => {
  it("hasCapability: agency grant works while the workspace is live, dies with it", async () => {
    const world = await seedTwoWorkspaces();
    // An agency-side user: member of ANOTHER company (not A's owner company),
    // never a member of A, holding a WorkspaceRole row that the grant maps in.
    const s = sfx();
    const agencyUser = await prisma.user.create({
      data: { clerkId: `ag_${s}`, email: `agency-${s}@local`, name: "Agency User" },
    });
    const agencyCompany = await prisma.company.create({ data: { name: `Agency ${s}`, slug: `agency-${s}` } });
    await prisma.companyMember.create({
      data: { companyId: agencyCompany.id, userId: agencyUser.id, role: "MEMBER", isActive: true },
    });
    const mappedRole = await prisma.workspaceRole.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `Agency-mapped ${s}`,
        isBuiltIn: false,
        capabilities: { view_projects: "team" },
      },
    });
    await prisma.workspaceRoleMember.create({
      data: { workspaceId: world.a.workspace.id, roleId: mappedRole.id, userId: agencyUser.id },
    });
    await prisma.companyAccessGrant.create({
      data: {
        clientCompanyId: world.a.company.id,
        agencyCompanyId: agencyCompany.id,
        workspaceId: world.a.workspace.id,
        roleMappings: { [mappedRole.id]: mappedRole.id },
      },
    });

    expect(
      await hasCapability(prisma, agencyUser.id, world.a.workspace.id, "view_projects"),
      "CONTROL FAILED — a live-workspace agency grant must keep working",
    ).toBe(true);

    await prisma.workspace.update({
      where: { id: world.a.workspace.id },
      data: { deletedAt: new Date(), deletedById: world.a.owner.id },
    });
    expect(
      await hasCapability(prisma, agencyUser.id, world.a.workspace.id, "view_projects"),
      "the company-grant layer must not grant capabilities on a deleted workspace",
    ).toBe(false);
  });
});

describe("F3d — assertWorkspaceMcpEnabled requires a live workspace", () => {
  it("a soft-deleted workspace answers like a disabled one; a live one passes", async () => {
    const world = await seedTwoWorkspaces();
    await prisma.workspace.update({ where: { id: world.a.workspace.id }, data: { mcpEnabled: true } });
    await expect(assertWorkspaceMcpEnabled(prisma, world.a.workspace.id)).resolves.toBeUndefined();

    await prisma.workspace.update({
      where: { id: world.a.workspace.id },
      data: { deletedAt: new Date(), deletedById: world.a.owner.id },
    });
    await expect(assertWorkspaceMcpEnabled(prisma, world.a.workspace.id)).rejects.toBeInstanceOf(
      WorkspaceMcpDisabledError,
    );
  });
});

// ─── F4a: page-block parentBlockId must be a block of the SAME page ──────────

describe("F4a — page blocks: a foreign parentBlockId is answered like a missing block", () => {
  type BW = {
    world: TwoWorkspaceWorld;
    pageA: string;
    siblingA: string;
    blockA: string;
    foreignSameWs: string;
    foreignOtherWs: string;
  };

  async function seedBlocks(): Promise<BW> {
    const world = await seedTwoWorkspaces();
    const s = sfx();
    const pageA = await prisma.page.create({
      data: { workspaceId: world.a.workspace.id, title: `A page ${s}`, ownerId: world.a.member.id, status: "draft" },
    });
    const pageB = await prisma.page.create({
      data: { workspaceId: world.a.workspace.id, title: `A page2 ${s}`, ownerId: world.a.member.id, status: "draft" },
    });
    const pageBk = await prisma.page.create({
      data: { workspaceId: world.b.workspace.id, title: "B page", ownerId: world.b.owner.id, status: "draft" },
    });
    const mkBlock = (pageId: string, marker: string) =>
      prisma.pageBlock.create({
        data: { pageId, type: "paragraph", content: { text: marker }, position: 1, createdById: world.a.member.id },
      });
    const blockA = await mkBlock(pageA.id, world.secret);
    const siblingA = await mkBlock(pageA.id, "sibling");
    const foreignSameWs = await mkBlock(pageB.id, "same-ws-foreign");
    const foreignOtherWs = await mkBlock(pageBk.id, "other-ws-foreign");
    return { world, pageA: pageA.id, blockA: blockA.id, siblingA: siblingA.id, foreignSameWs: foreignSameWs.id, foreignOtherWs: foreignOtherWs.id };
  }

  it("insert with a same-workspace OTHER-page parent → 404 (was: 201, link stored)", async () => {
    const w = await seedBlocks();
    const app = await buildApp([pagesRoute]);
    try {
      actingUserId = w.world.a.member.id;
      const snap = await snapshotRows({
        block: () => prisma.pageBlock.findUniqueOrThrow({ where: { id: w.foreignSameWs } }),
      });
      const res = await app.inject({
        method: "POST",
        url: `/pages/${w.pageA}/blocks`,
        payload: { type: "paragraph", content: { text: "x" }, position: 9, parentBlockId: w.foreignSameWs },
      });
      expectRefused(res);
      expectNoLeak(res, w.world.secret, [w.foreignSameWs]);
      const count = await prisma.pageBlock.count({ where: { pageId: w.pageA } });
      expect(count, "attack must not insert a block").toBe(2);
      await expectUnchanged(snap);
    } finally {
      await app.close();
    }
  });

  it("insert with a foreign-WORKSPACE parent → 404 (was: a database error)", async () => {
    const w = await seedBlocks();
    const app = await buildApp([pagesRoute]);
    try {
      actingUserId = w.world.a.member.id;
      const res = await app.inject({
        method: "POST",
        url: `/pages/${w.pageA}/blocks`,
        payload: { type: "paragraph", content: { text: "x" }, position: 9, parentBlockId: w.foreignOtherWs },
      });
      expectRefused(res);
      expectNoLeak(res, w.world.secret, [w.foreignOtherWs]);
      expect(await prisma.pageBlock.count({ where: { pageId: w.pageA } })).toBe(2);
    } finally {
      await app.close();
    }
  });

  it("insert with a MISSING parent id → 404, same answer", async () => {
    const w = await seedBlocks();
    const app = await buildApp([pagesRoute]);
    try {
      actingUserId = w.world.a.member.id;
      const res = await app.inject({
        method: "POST",
        url: `/pages/${w.pageA}/blocks`,
        payload: { type: "paragraph", content: { text: "x" }, position: 9, parentBlockId: "cmissingblockid000000000" },
      });
      expectRefused(res);
      expect(await prisma.pageBlock.count({ where: { pageId: w.pageA } })).toBe(2);
    } finally {
      await app.close();
    }
  });

  it("update/reorder/batch with a foreign parent → 404, victim rows unchanged", async () => {
    const w = await seedBlocks();
    const app = await buildApp([pagesRoute]);
    try {
      actingUserId = w.world.a.member.id;
      const snap = await snapshotRows({
        blockA: () => prisma.pageBlock.findUniqueOrThrow({ where: { id: w.blockA } }),
        foreign: () => prisma.pageBlock.findUniqueOrThrow({ where: { id: w.foreignSameWs } }),
      });

      const upd = await app.inject({
        method: "PATCH",
        url: `/pages/${w.pageA}/blocks/${w.blockA}`,
        payload: { parentBlockId: w.foreignSameWs },
      });
      expectRefused(upd);

      const reorder = await app.inject({
        method: "POST",
        url: `/pages/${w.pageA}/blocks/reorder`,
        payload: { blocks: [{ id: w.blockA, position: 5, parentBlockId: w.foreignSameWs }] },
      });
      expectRefused(reorder);

      const batch = await app.inject({
        method: "POST",
        url: `/pages/${w.pageA}/blocks/batch`,
        payload: {
          operations: [
            { op: "insert", data: { type: "paragraph", content: { text: "y" }, position: 7, parentBlockId: w.foreignSameWs } },
          ],
        },
      });
      expectRefused(batch);

      await expectUnchanged(snap);
    } finally {
      await app.close();
    }
  });

  it("CONTROLS: parents on the SAME page keep working through insert/update/reorder/batch", async () => {
    const w = await seedBlocks();
    const app = await buildApp([pagesRoute]);
    try {
      actingUserId = w.world.a.member.id;
      const insert = await app.inject({
        method: "POST",
        url: `/pages/${w.pageA}/blocks`,
        payload: { type: "paragraph", content: { text: "child" }, position: 9, parentBlockId: w.siblingA },
      });
      expect(insert.statusCode, `CONTROL FAILED — insert, got ${insert.body.slice(0, 160)}`).toBe(201);
      // Accepted (the parent is a block of this page), but no writer stores a parent any more (spec 079 R-B10).
      expect((insert.json() as { data: { parentBlockId: string | null } }).data.parentBlockId).toBeNull();

      const upd = await app.inject({
        method: "PATCH",
        url: `/pages/${w.pageA}/blocks/${w.blockA}`,
        payload: { parentBlockId: w.siblingA },
      });
      expect(upd.statusCode, `CONTROL FAILED — update, got ${upd.body.slice(0, 160)}`).toBe(200);

      const reorder = await app.inject({
        method: "POST",
        url: `/pages/${w.pageA}/blocks/reorder`,
        payload: { blocks: [{ id: w.blockA, position: 6, parentBlockId: w.siblingA }] },
      });
      expect(reorder.statusCode, `CONTROL FAILED — reorder, got ${reorder.body.slice(0, 160)}`).toBe(200);

      const batch = await app.inject({
        method: "POST",
        url: `/pages/${w.pageA}/blocks/batch`,
        payload: {
          operations: [
            { op: "insert", data: { type: "paragraph", content: { text: "z" }, position: 8, parentBlockId: w.siblingA } },
          ],
        },
      });
      expect(batch.statusCode, `CONTROL FAILED — batch, got ${batch.body.slice(0, 160)}`).toBe(200);
    } finally {
      await app.close();
    }
  });
});

// ─── F4b: the bucket "effective" route must not read a foreign task's tags ───

describe("F4b — buckets/effective/TASK/:id reads tags only for accessible tasks", () => {
  async function seedBucketWorld() {
    const world = await seedTwoWorkspaces();
    const tagWord = `tag-${sfx()}`;

    const projectA = await seedProject(world, "buckets");
    const taskA = await seedTask({ projectId: projectA.id, workspaceId: world.a.workspace.id, creatorId: world.a.owner.id, title: "A task" });
    const tagA = await prisma.tag.create({ data: { workspaceId: world.a.workspace.id, name: tagWord, color: "#000000" } });
    await prisma.taskTag.create({ data: { taskId: taskA.id, tagId: tagA.id } });

    const projectB = await prisma.project.create({
      data: { workspaceId: world.b.workspace.id, name: "B Project", slug: `b-proj-${sfx()}` },
    });
    const taskB = await seedTask({ projectId: projectB.id, workspaceId: world.b.workspace.id, creatorId: world.b.owner.id, title: "B task" });
    const tagB = await prisma.tag.create({ data: { workspaceId: world.b.workspace.id, name: tagWord, color: "#000000" } });
    await prisma.taskTag.create({ data: { taskId: taskB.id, tagId: tagB.id } });

    // The attacker's own TAG rule: fires whenever a queried task carries the tag.
    const bucketB = await prisma.bucket.create({ data: { userId: world.b.owner.id, name: `B bucket ${sfx()}`, color: "#123456" } });
    await prisma.bucketMappingRule.create({
      data: { userId: world.b.owner.id, bucketId: bucketB.id, conditionType: "TAG", conditionValue: tagWord, sortOrder: 0 },
    });
    // A's member has the same rule for their own task — the control.
    const bucketM = await prisma.bucket.create({ data: { userId: world.a.member.id, name: `M bucket ${sfx()}`, color: "#654321" } });
    await prisma.bucketMappingRule.create({
      data: { userId: world.a.member.id, bucketId: bucketM.id, conditionType: "TAG", conditionValue: tagWord, sortOrder: 0 },
    });

    return { world, taskA: taskA.id, taskB: taskB.id, tagWord };
  }

  it("the attacker's TAG rule must not fire on a task they cannot see (was: source=rule)", async () => {
    const w = await seedBucketWorld();
    const app = await buildApp([bucketsRoute]);
    try {
      actingUserId = w.world.b.owner.id;
      const res = await app.inject({ method: "GET", url: `/buckets/effective/TASK/${w.taskA}` });
      expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
      const body = res.json() as { data: { source: string; bucketId: string | null; bucketName: string | null } };
      expect(
        body.data.source,
        `a task the caller cannot see must answer like a task with no tags, got ${res.body.slice(0, 200)}`,
      ).toBe("none");
      expect(body.data.bucketId).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("CONTROLS: the same rule still fires on the caller's own accessible task", async () => {
    const w = await seedBucketWorld();
    const app = await buildApp([bucketsRoute]);
    try {
      actingUserId = w.world.b.owner.id;
      const own = await app.inject({ method: "GET", url: `/buckets/effective/TASK/${w.taskB}` });
      expect(own.statusCode, `CONTROL FAILED — attacker's own task, got ${own.body.slice(0, 160)}`).toBe(200);
      expect((own.json() as { data: { source: string } }).data.source).toBe("rule");

      actingUserId = w.world.a.member.id;
      const member = await app.inject({ method: "GET", url: `/buckets/effective/TASK/${w.taskA}` });
      expect(member.statusCode, `CONTROL FAILED — A's member on their task, got ${member.body.slice(0, 160)}`).toBe(200);
      expect((member.json() as { data: { source: string } }).data.source).toBe("rule");
    } finally {
      await app.close();
    }
  });
});
