import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import notificationChannelsRoute from "../notification-channels.route.js";

let adminId: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.decorate("requireAdmin", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: adminId } });
  });
  await app.register(notificationChannelsRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  await prisma.user.deleteMany({});
  adminId = (
    await prisma.user.create({
      data: { clerkId: "nc_admin", email: "nc-admin@example.test", name: "Admin", isSystemAdmin: true },
    })
  ).id;
});

describe("PATCH /admin/communication-channels/:channelKey", () => {
  it("returns 404 for an unknown channel key", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/admin/communication-channels/not-a-real-channel",
      payload: { enabled: true },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ success: false, error: { code: "NOT_FOUND" } });
  });
});
