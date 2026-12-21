/**
 * Final-fixes review, Fix 4 — POST /workspaces/:id/invite looked up the
 * invited email with a plain `findUnique({ where: { email } })`, no
 * `deletedAt` filter. If that email belonged to an archived user, the route
 * created a fresh WorkspaceMember row defaulting to `isActive: true` —
 * half-restoring them as a listed member while auth.plugin.ts still 401s
 * them on login. Refuse the invite outright instead.
 *
 * Boots the real route against the real DB, using workspace.service.ts's
 * `createWorkspace` to seed the inviting admin with a genuine Owner role +
 * capabilities so `requireCapability("invite_members")` resolves for real
 * rather than via a prisma stub — this is the same machinery
 * `hasCapability` checks in production.
 */
import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { prisma } from "../../__tests__/setup.js";
import workspacesRoute from "../workspaces.route.js";
import { createWorkspace } from "../../services/workspace.service.js";
import { isServiceError } from "../../lib/service-result.js";

let admin: string, archivedEmail: string, wsId: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request) => {
    const header = request.headers["x-test-user"];
    if (typeof header === "string" && header) {
      const u = await prisma.user.findUnique({ where: { id: header } });
      (request as unknown as { user: typeof u }).user = u;
    }
  });
  await app.register(workspacesRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspaceRole.deleteMany({});
  await prisma.team.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  admin = (
    await prisma.user.create({
      data: { clerkId: "user_inv_admin", email: "invadmin@example.com", name: "Admin" },
    })
  ).id;

  const { id: companyId } = await prisma.company.create({
    data: { name: "Alpha Co", slug: "alpha-inv-arch-co", members: { create: { userId: admin, role: "OWNER" } } },
  });
  const result = await createWorkspace(prisma, admin, { name: "Alpha", slug: "alpha-inv-arch", companyId });
  if (isServiceError(result)) throw new Error(`setup failed: ${result.error}`);
  wsId = result.data.id;

  archivedEmail = "invgone@example.com";
  await prisma.user.create({
    data: { clerkId: "user_inv_gone", email: archivedEmail, name: "Gone", deletedAt: new Date() },
  });
});

describe("POST /workspaces/:id/invite refuses an archived target", () => {
  it("returns an error and creates no membership for an archived user's email", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${wsId}/invite`,
      headers: { "x-test-user": admin },
      payload: { email: archivedEmail },
    });
    expect(res.statusCode).toBe(403);

    const archivedUser = await prisma.user.findUnique({ where: { email: archivedEmail } });
    expect(archivedUser).not.toBeNull();
    // The row survives — this route must not resurrect it into membership.
    const membership = await prisma.workspaceMember.findFirst({
      where: { workspaceId: wsId, userId: archivedUser?.id },
    });
    expect(membership).toBeNull();
  });

  it("still invites a normal (non-archived) email", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${wsId}/invite`,
      headers: { "x-test-user": admin },
      payload: { email: "newbie@example.com" },
    });
    expect(res.statusCode).toBe(201);
    const invited = await prisma.user.findUnique({ where: { email: "newbie@example.com" } });
    expect(invited).not.toBeNull();
    const membership = await prisma.workspaceMember.findFirst({
      where: { workspaceId: wsId, userId: invited?.id },
    });
    expect(membership).not.toBeNull();
  });
});
