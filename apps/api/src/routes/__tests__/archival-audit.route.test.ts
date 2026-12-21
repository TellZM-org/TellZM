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
  // archiveUser/unarchiveUser require an actor, snapshotted from
  // request.user by the route, so the harness has to populate it the way
  // the real admin-auth plugin would.
  app.decorate("requireAdmin", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: admin } });
  });
  await app.register(adminUserArchivalRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  await prisma.userArchivalAudit.deleteMany({});
  await prisma.task.deleteMany({});
  await prisma.project.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.companyMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  admin = (
    await prisma.user.create({
      data: { clerkId: "user_aaud1", email: "aaud@example.com", name: "Admin", isSystemAdmin: true },
    })
  ).id;
  sara = (
    await prisma.user.create({
      data: { clerkId: "user_aaud2", email: "aaud-sara@example.com", name: "Sara" },
    })
  ).id;
  ali = (
    await prisma.user.create({
      data: { clerkId: "user_aaud3", email: "aaud-ali@example.com", name: "Ali" },
    })
  ).id;
  wsA = (
    await prisma.workspace.create({
      data: { name: "Alpha", slug: "ws-aaud", company: { create: { name: "Co", slug: "co-aaud" } } },
    })
  ).id;
  projA = (await prisma.project.create({ data: { workspaceId: wsA, name: "PA", slug: "p-aaud" } })).id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: sara, isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: ali, isActive: true } });

  // Seed one ARCHIVE row and one UNARCHIVE row via the real write path
  // (archive then unarchive Sara), rather than hand-inserting rows.
  const app = await buildApp();
  await app.inject({ method: "POST", url: `/admin/users/${sara}/archive`, payload: {} });
  await app.inject({ method: "POST", url: `/admin/users/${sara}/unarchive` });
});

describe("GET /admin/audit/user-archival", () => {
  it("returns entries newest first with a total", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/admin/audit/user-archival" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.entries).toHaveLength(2);
    expect(body.data.entries[0].action).toBe("UNARCHIVE"); // newest
    expect(body.data.meta.total).toBe(2);
  });

  it("filters by action", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/admin/audit/user-archival?action=ARCHIVE" });
    expect(res.json().data.entries).toHaveLength(1);
    expect(res.json().data.meta.total).toBe(1); // total reflects the FILTER, not the table
  });

  it("combines two filters with AND", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/admin/audit/user-archival?action=ARCHIVE&targetUserId=${sara}`,
    });
    expect(res.json().data.entries).toHaveLength(1);
  });

  it("paginates", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/admin/audit/user-archival?limit=1&offset=1" });
    expect(res.json().data.entries).toHaveLength(1);
    expect(res.json().data.meta.total).toBe(2); // total is the full filtered count, not the page
  });

  it("rejects an unknown action with 400", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/admin/audit/user-archival?action=NOPE" });
    expect(res.statusCode).toBe(400);
  });
});
