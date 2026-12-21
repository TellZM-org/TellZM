import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import adminUserArchivalRoute from "../admin-user-archival.route.js";

let sara: string, ali: string, admin: string, wsA: string, projA: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  // The real router guards with fastify.requireAdmin; the harness supplies a
  // stand-in that both passes registration through and sets request.user —
  // archiveUser now requires an actor, snapshotted from request.user by the
  // route, so the harness has to populate it the way the real admin-auth
  // plugin would.
  app.decorate("requireAdmin", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: admin } });
  });
  await app.register(adminUserArchivalRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  await prisma.task.deleteMany({});
  await prisma.project.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  admin = (
    await prisma.user.create({
      data: { clerkId: "user_radmin", email: "radmin@example.com", name: "Admin", isSystemAdmin: true },
    })
  ).id;
  sara = (
    await prisma.user.create({
      data: { clerkId: "user_rs", email: "rs@example.com", name: "Sara" },
    })
  ).id;
  ali = (
    await prisma.user.create({
      data: { clerkId: "user_ra", email: "ra@example.com", name: "Ali" },
    })
  ).id;
  wsA = (
    await prisma.workspace.create({
      data: { name: "Alpha", slug: "alpha-r", company: { create: { name: "Co", slug: "co-arch4-route" } } },
    })
  ).id;
  projA = (await prisma.project.create({ data: { workspaceId: wsA, name: "PA", slug: "p-arch4-route" } })).id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: sara, isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: ali, isActive: true } });
});

describe("admin user archival routes", () => {
  it("GET holdings returns a count for every category", async () => {
    await prisma.task.create({
      data: { workspaceId: wsA, projectId: projA, title: "T", assigneeId: sara, creatorId: sara, status: "todo" },
    });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/admin/users/${sara}/holdings` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.tasks).toBe(1);
    expect(body.data.pages).toBe(0);
  });

  it("POST archive reassigns and archives", async () => {
    await prisma.task.create({
      data: { workspaceId: wsA, projectId: projA, title: "T", assigneeId: sara, creatorId: sara, status: "todo" },
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${sara}/archive`,
      payload: { reassignments: [{ category: "tasks", toUserId: ali }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.categories[0].reassigned).toBe(1);
    const task = await prisma.task.findFirst({});
    expect(task?.assigneeId).toBe(ali);
  });

  it("POST archive with an empty body archives and orphans everything", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${sara}/archive`,
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user).not.toBeNull();
    expect(user?.deletedAt).not.toBeNull();
  });

  it("rejects an unknown category with 400", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${sara}/archive`,
      payload: { reassignments: [{ category: "everything", toUserId: ali }] },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when the recipient is the user being archived", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${sara}/archive`,
      payload: { reassignments: [{ category: "tasks", toUserId: sara }] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("INVALID_RECIPIENT");
  });

  // Deferred from Task 3's review: two reassignment entries for the same
  // category — even to different recipients — would each execute today,
  // with the second measuring its "before" count after the first already
  // moved things, and the response would carry two outcomes sharing one
  // category key. Reject at the schema boundary instead.
  // Task: final-fixes review, Fix 2 — ArchiveUserSchema was not `.strict()`,
  // so a mistyped top-level key (e.g. "reassignment" instead of
  // "reassignments") was silently stripped by Zod, the request fell through
  // to `{ reassignments: [] }`, and the user was archived with everything
  // orphaned — a 200 indistinguishable from a deliberate archive-and-orphan.
  it("rejects an unknown top-level key with 400 instead of silently stripping it", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${sara}/archive`,
      // Typo: "reassignment" (singular) instead of "reassignments".
      payload: { reassignment: [{ category: "tasks", toUserId: ali }] },
    });
    expect(res.statusCode).toBe(400);
    // Must not have archived the user — the request should have been
    // rejected before archiveUser ever ran.
    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user?.deletedAt).toBeNull();
  });

  it("rejects duplicate category entries with 400", async () => {
    const leen = (
      await prisma.user.create({
        data: { clerkId: "user_rl", email: "rl@example.com", name: "Leen" },
      })
    ).id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${sara}/archive`,
      payload: {
        reassignments: [
          { category: "tasks", toUserId: ali },
          { category: "tasks", toUserId: leen },
        ],
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("POST unarchive restores a previously archived user", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: `/admin/users/${sara}/archive`, payload: {} });

    const res = await app.inject({ method: "POST", url: `/admin/users/${sara}/unarchive` });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.userId).toBe(sara);

    const user = await prisma.user.findUnique({ where: { id: sara } });
    expect(user?.deletedAt).toBeNull();
  });

  it("POST unarchive returns 404 for an unknown user", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/admin/users/nope/unarchive" });
    expect(res.statusCode).toBe(404);
  });

  it("GET reassignment-candidates returns only shared-workspace users", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/admin/users/${sara}/reassignment-candidates` });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.candidates.map((c: { id: string }) => c.id)).toContain(ali);
  });

  it("GET reassignment-candidates 404s for an unknown user", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/admin/users/nope/reassignment-candidates" });
    expect(res.statusCode).toBe(404);
  });

  it("GET reassignment-candidates rejects an over-large limit", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET", url: `/admin/users/${sara}/reassignment-candidates?limit=500`,
    });
    expect(res.statusCode).toBe(400);
  });
});
