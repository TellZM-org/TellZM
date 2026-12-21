/**
 * Spec 078 follow-up — the encrypted signing secret never leaves the server,
 * and the endpoints list carries the signature cut-over date in meta.
 *
 * Contract:
 *   - create / update / list of webhook endpoints return rows WITHOUT the
 *     `secretEnc` key (the encrypted column is server-internal; the plain
 *     `secret` stays in responses so the web panel can show it), and WITH
 *     `requireSignature` present;
 *   - the create path still writes secretEnc to the database (strip is
 *     response-only);
 *   - GET /workspaces/:workspaceId/webhook-endpoints gains
 *     meta.signatureCutoverDate from WEBHOOK_SIGNATURE_CUTOVER_DATE — an
 *     invalid value is treated as unset, and an unset value yields null.
 *
 * Harness: bare Fastify with the REAL integrations route plugin, following
 * the plan-enforcement.parity.test.ts precedent of stubbing
 * fastify.requirePermission; requireCapability runs its real logic against
 * the seeded built-in OWNER role (manage_integrations: true).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import integrationsRoute from "../integrations.route.js";

// The create path encrypts the secret — the key is normally set by the
// runtime container (same pattern as internal-token.test.ts).
if (!process.env["ENCRYPTION_KEY"]) {
  process.env["ENCRYPTION_KEY"] = "0".repeat(64);
}

const CUTOVER_ENV = "WEBHOOK_SIGNATURE_CUTOVER_DATE";
let savedCutoverEnv: string | undefined;

afterEach(() => {
  if (savedCutoverEnv === undefined) {
    delete process.env[CUTOVER_ENV];
  } else {
    process.env[CUTOVER_ENV] = savedCutoverEnv;
  }
});

function json(v: unknown): Prisma.InputJsonValue {
  return v as Prisma.InputJsonValue;
}

let app: FastifyInstance;
let actingUserId: string | null = null;
let workspaceId: string;
let userId: string;

async function seedWorld() {
  const user = await prisma.user.create({
    data: { clerkId: "ep_meta_owner", email: "ep-meta@example.com", name: "Ep Meta Owner" },
  });
  userId = user.id;
  const ws = await prisma.workspace.create({
    data: {
      name: "Ep Meta WS",
      slug: "ep-meta-ws",
      company: { create: { name: "Ep Meta Co", slug: "ep-meta-co" } },
    },
  });
  workspaceId = ws.id;
  const ownerRole = await prisma.workspaceRole.create({
    data: {
      workspaceId: ws.id,
      name: BUILT_IN_ROLE_DEFAULTS.OWNER.name,
      description: BUILT_IN_ROLE_DEFAULTS.OWNER.description,
      isBuiltIn: true,
      capabilities: BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities as Prisma.InputJsonValue,
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: ws.id, userId: user.id, role: "OWNER", roleId: ownerRole.id, isActive: true },
  });
}

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request) => {
    request.user = actingUserId ? await prisma.user.findUnique({ where: { id: actingUserId } }) : null;
  });
  // Stub the permission preHandler (real one needs the full auth plugin —
  // plan-enforcement.parity.test.ts precedent); requireCapability on the
  // create route runs for real against the seeded OWNER role.
  app.decorate("requirePermission", () => async () => {});
  await app.register(integrationsRoute);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe("webhook endpoint responses — secretEnc never leaves the server", () => {
  beforeEach(async () => {
    await seedWorld();
    actingUserId = userId;
  });

  it("R1: create response has no secretEnc, has requireSignature and secret; DB row keeps secretEnc", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${workspaceId}/webhook-endpoints`,
      payload: { name: "created", events: ["inbound"] },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body).not.toContain("secretEnc");
    const data = (res.json() as { data: { id: string; requireSignature?: boolean; secret?: string } }).data;
    expect(data.requireSignature).toBe(true);
    expect(typeof data.secret).toBe("string");

    const row = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: data.id } });
    expect(row.secretEnc).toBeTruthy();
    expect(row.secret).toBe(data.secret);
  });

  it("R2: list response items have no secretEnc and carry requireSignature; meta carries the cut-over date", async () => {
    await prisma.webhookEndpoint.create({
      data: { workspaceId, name: "listed", secret: "list_secret", events: ["inbound"], isInbound: true, requireSignature: true },
    });
    savedCutoverEnv = process.env[CUTOVER_ENV];
    process.env[CUTOVER_ENV] = "2027-03-01";

    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceId}/webhook-endpoints`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("secretEnc");
    const body = res.json() as {
      data: Array<{ requireSignature?: boolean }>;
      meta?: { signatureCutoverDate?: string | null };
    };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]!.requireSignature).toBe(true);
    expect(body.meta?.signatureCutoverDate).toBeTruthy();
  });

  it("R3: update response has no secretEnc", async () => {
    const ep = await prisma.webhookEndpoint.create({
      data: { workspaceId, name: "before", secret: "patch_secret", events: ["inbound"], isInbound: true, requireSignature: false },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/webhook-endpoints/${ep.id}`,
      payload: { name: "after" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("secretEnc");
    const data = (res.json() as { data: { name: string; requireSignature?: boolean } }).data;
    expect(data.name).toBe("after");
    expect(data.requireSignature).toBe(false);
  });

  it("R4: unset WEBHOOK_SIGNATURE_CUTOVER_DATE → meta.signatureCutoverDate is null", async () => {
    savedCutoverEnv = process.env[CUTOVER_ENV];
    delete process.env[CUTOVER_ENV];

    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceId}/webhook-endpoints`,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { meta?: { signatureCutoverDate?: string | null } };
    expect(body.meta?.signatureCutoverDate).toBeNull();
  });

  it("R5: invalid WEBHOOK_SIGNATURE_CUTOVER_DATE is treated as unset", async () => {
    savedCutoverEnv = process.env[CUTOVER_ENV];
    process.env[CUTOVER_ENV] = "not-a-date";

    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceId}/webhook-endpoints`,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { meta?: { signatureCutoverDate?: string | null } };
    expect(body.meta?.signatureCutoverDate).toBeNull();
  });
});
