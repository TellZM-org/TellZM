/**
 * The plain signing secret of a webhook endpoint lets its holder forge signed
 * inbound requests. GET /workspaces/:workspaceId/webhook-endpoints used to
 * return it to any member who held INTEGRATION VIEW, which is every plain
 * Member. The list now returns it only to a caller who may edit endpoints:
 * a workspace OWNER or ADMIN, or the manage_integrations capability (the check
 * PATCH uses). Everyone else gets secret: null and secretHidden: true.
 *
 * Cases:
 *   S1 — a plain Member (INTEGRATION VIEW, no manage_integrations) sees the
 *        endpoint, but secret is null, secretHidden is true, and the marker
 *        never appears in the body.
 *   S2 — the workspace OWNER sees the secret, secretHidden false.
 *   S3 — a Member granted manage_integrations sees the secret, secretHidden false.
 *
 * Harness: the shared authz harness, with the REAL permission plugin, so the
 * INTEGRATION VIEW preHandler runs for real.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import integrationsRoute from "../integrations.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  grantCapability,
  expectNoLeak,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld, HarnessResponse } from "./authz-harness.js";

// integrations.route.ts decorates its preHandlers with fastify.requirePermission
// (permission.plugin.ts) — register the plugin beside the route in the test app.
const integrationsWithPermissions: FastifyPluginAsync = async (fastify) => {
  await fastify.register(permissionPlugin);
  await fastify.register(integrationsRoute);
};

type ListBody = {
  success: boolean;
  data: Array<{ id: string; name: string; secret: string | null; secretHidden: boolean }>;
};

function parseList(res: HarnessResponse): ListBody {
  return res.json() as ListBody;
}

let app: FastifyInstance;
let world: TwoWorkspaceWorld;

beforeAll(async () => {
  app = await buildAuthzApp([integrationsWithPermissions]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  // The victim's endpoint carries the world's secret marker as its plain secret,
  // so any leak of that column shows up in the response body.
  await prisma.webhookEndpoint.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: "Victim receiver",
      secret: world.secret,
      events: ["invoice.paid"],
      isInbound: true,
      isActive: true,
      requireSignature: true,
    },
  });
});

function listFor(workspaceId: string) {
  return app.inject({ method: "GET", url: `/workspaces/${workspaceId}/webhook-endpoints` });
}

describe("GET /workspaces/:workspaceId/webhook-endpoints — the signing secret is for editors only", () => {
  it("S1: a plain Member (INTEGRATION VIEW only) sees the endpoint without its secret", async () => {
    setActingUser(world.a.member);

    const res = await listFor(world.a.workspace.id);

    expect(res.statusCode).toBe(200);
    const body = parseList(res);
    expect(body.data).toHaveLength(1);
    expect(body.data[0]!.name).toBe("Victim receiver");
    expect(body.data[0]!.secret).toBeNull();
    expect(body.data[0]!.secretHidden).toBe(true);
    expectNoLeak(res, world.secret);
  });

  it("S2: the workspace OWNER sees the secret", async () => {
    setActingUser(world.a.owner);

    const res = await listFor(world.a.workspace.id);

    expect(res.statusCode).toBe(200);
    const body = parseList(res);
    expect(body.data).toHaveLength(1);
    expect(body.data[0]!.secret).toBe(world.secret);
    expect(body.data[0]!.secretHidden).toBe(false);
  });

  it("S3: a Member granted manage_integrations sees the secret", async () => {
    await grantCapability(world.a.workspace.id, world.a.member.id, "manage_integrations");
    setActingUser(world.a.member);

    const res = await listFor(world.a.workspace.id);

    expect(res.statusCode).toBe(200);
    const body = parseList(res);
    expect(body.data).toHaveLength(1);
    expect(body.data[0]!.secret).toBe(world.secret);
    expect(body.data[0]!.secretHidden).toBe(false);
  });
});
