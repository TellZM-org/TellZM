/**
 * Spec 078 T225 — reading an endpoint's deliveries refused guests but did not
 * ask for the INTEGRATION VIEW permission the endpoint list asks for
 * (GET /workspaces/:workspaceId/webhook-endpoints runs
 * requirePermission("INTEGRATION", "VIEW")). Deliveries hold the event
 * payloads sent and the bodies the target answered with, so the same
 * permission is now enforced in getWebhookDeliveries. checkPermission treats
 * role defaults as a floor and explicit grants as raisers, so the observable
 * difference from the old role==="GUEST" refusal is exactly the list's
 * behaviour: a guest holding an explicit INTEGRATION VIEW grant reads the
 * deliveries; without the grant they are refused.
 *
 * Harness: bare Fastify with the REAL integrations route plugin and a stubbed
 * fastify.requirePermission (the noop lets every caller through), so the
 * assertions below exercise the SERVICE's permission check — the stub cannot
 * mask it.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import integrationsRoute from "../integrations.route.js";

let app: FastifyInstance;
let actingUserId: string | null = null;
let workspaceId: string;
let ownerId: string;
let memberId: string;
let guestId: string;
let endpointId: string;

async function seedWorld() {
  const s = Math.random().toString(36).slice(2, 9);
  const owner = await prisma.user.create({
    data: { clerkId: `c_del_o_${s}`, email: `del-o-${s}@local`, name: "Owner" },
  });
  const member = await prisma.user.create({
    data: { clerkId: `c_del_m_${s}`, email: `del-m-${s}@local`, name: "Member" },
  });
  const guest = await prisma.user.create({
    data: { clerkId: `c_del_g_${s}`, email: `del-g-${s}@local`, name: "Guest" },
  });
  const ws = await prisma.workspace.create({
    data: {
      name: `WS del ${s}`,
      slug: `ws-del-${s}`,
      company: { create: { name: `Co del ${s}`, slug: `co-del-${s}` } },
      members: {
        createMany: {
          data: [
            { userId: owner.id, role: "OWNER" as const, isActive: true },
            { userId: member.id, role: "MEMBER" as const, isActive: true },
            { userId: guest.id, role: "GUEST" as const, isActive: true },
          ],
        },
      },
    },
  });
  workspaceId = ws.id;
  ownerId = owner.id;
  memberId = member.id;
  guestId = guest.id;

  const ep = await prisma.webhookEndpoint.create({
    data: {
      workspaceId,
      name: "ep",
      secret: "sec_x",
      url: "https://hooks.example.net/in",
      events: ["invoice.paid"],
      isInbound: true,
      isActive: true,
    },
  });
  endpointId = ep.id;
  await prisma.webhookDelivery.create({
    data: {
      endpointId: ep.id,
      event: "invoice.paid",
      payload: { marked: "secret-payload" } as Prisma.InputJsonValue,
      statusCode: 200,
      response: "{}",
      attempt: 1,
      deliveredAt: new Date(),
    },
  });
}

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request) => {
    request.user = actingUserId ? await prisma.user.findUnique({ where: { id: actingUserId } }) : null;
  });
  app.decorate("requirePermission", () => async () => {});
  await app.register(integrationsRoute);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe("GET /webhook-endpoints/:endpointId/deliveries asks for INTEGRATION VIEW (T225)", () => {
  beforeEach(seedWorld);

  it("a guest holding an explicit INTEGRATION VIEW grant reads the deliveries — the permission decides, like on the list", async () => {
    await prisma.permission.create({
      data: {
        workspaceId,
        subjectType: "USER",
        subjectId: guestId,
        resourceType: "INTEGRATION",
        resourceId: null,
        level: "VIEW",
        grantedBy: ownerId,
      },
    });
    actingUserId = guestId;

    const res = await app.inject({ method: "GET", url: `/webhook-endpoints/${endpointId}/deliveries` });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("secret-payload");
  });

  it("a guest without a grant is refused 403", async () => {
    actingUserId = guestId;
    const res = await app.inject({ method: "GET", url: `/webhook-endpoints/${endpointId}/deliveries` });
    expect(res.statusCode).toBe(403);
  });

  it("control: a plain member reads the deliveries", async () => {
    actingUserId = memberId;
    const res = await app.inject({ method: "GET", url: `/webhook-endpoints/${endpointId}/deliveries` });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("secret-payload");
  });

  it("control: the owner reads the deliveries", async () => {
    actingUserId = ownerId;
    const res = await app.inject({ method: "GET", url: `/webhook-endpoints/${endpointId}/deliveries` });
    expect(res.statusCode).toBe(200);
  });
});

describe("switching an endpoint back on after repeated failures (T225 follow-up)", () => {
  beforeEach(async () => {
    await seedWorld();
    await prisma.webhookEndpoint.update({
      where: { id: endpointId },
      data: { failureCount: 50, disabledAt: new Date() },
    });
    actingUserId = ownerId;
  });

  const patch = (payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `/webhook-endpoints/${endpointId}`, payload });
  const row = () => prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: endpointId } });

  it("isActive: true clears the automatic disable and its failure count", async () => {
    const res = await patch({ isActive: true });
    expect(res.statusCode).toBe(200);
    const after = await row();
    expect(after.disabledAt).toBeNull();
    expect(after.failureCount).toBe(0);
  });

  it("control: renaming a disabled endpoint leaves it disabled", async () => {
    const res = await patch({ name: "renamed" });
    expect(res.statusCode).toBe(200);
    const after = await row();
    expect(after.disabledAt).not.toBeNull();
    expect(after.failureCount).toBe(50);
  });
});
