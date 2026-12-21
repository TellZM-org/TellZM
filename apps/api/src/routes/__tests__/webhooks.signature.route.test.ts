/**
 * Pins inbound webhook signature enforcement on POST /webhooks/inbound/:endpointId
 * (spec 078, T064/T065).
 *
 * Contract:
 *   - An endpoint with requireSignature=true MUST refuse a request that sends
 *     no signature header (401 SIGNATURE_REQUIRED) and MUST NOT store a
 *     WebhookDelivery row.
 *   - A signature that is sent is ALWAYS verified (strict or legacy alike) —
 *     a wrong signature is 401 UNAUTHORIZED, no delivery stored.
 *   - A valid HMAC-SHA256 (hex, `sha256=` prefix optional) over the exact raw
 *     request bytes is accepted and one delivery row is stored.
 *   - Endpoints created before the feature (requireSignature=false, seeded by
 *     the migration's data step) keep accepting unsigned requests.
 *   - When secretEnc is set it is the authoritative secret: a signature made
 *     with the decrypted secretEnc value is accepted even if the plain
 *     `secret` column holds a stale value, and a signature made with the
 *     stale plain value is refused.
 *
 * Harness: bare Fastify with the REAL webhooks route plugin (so the
 * plugin-scoped raw-body content-type parser is exercised), the real prisma
 * from setup.ts. The shared beforeEach in __tests__/setup.ts truncates the
 * DB between tests (Workspace CASCADE clears WebhookEndpoint/
 * WebhookDelivery); the beforeEach below seeds the workspace scaffold and
 * three endpoints.
 */
import { createHmac } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { encryptString } from "../../lib/crypto.js";
import webhooksRoute from "../webhooks.route.js";

// ENCRYPTION_KEY is normally set by the runtime container. For the tests we
// pin a fixed 32-byte hex key (same pattern as internal-token.test.ts).
if (!process.env["ENCRYPTION_KEY"]) {
  process.env["ENCRYPTION_KEY"] = "0".repeat(64);
}
const KEY = process.env["ENCRYPTION_KEY"]!;

const STRICT_SECRET = "whsig_strict_secret_0123456789abcdef";
const LEGACY_SECRET = "whsig_legacy_secret_fedcba9876543210";
const REAL_SECRET = "whsig_real_secret_bebadc0ffee00000";
const STALE_PLAIN_SECRET = "whsig_stale_plain_value_not_real";

let strictEndpointId: string;
let legacyEndpointId: string;
let encEndpointId: string;

beforeEach(async () => {
  // The global truncate list does not name the webhook tables explicitly —
  // clear them so leftovers from other files can never leak in.
  await prisma.webhookDelivery.deleteMany({});
  await prisma.webhookEndpoint.deleteMany({});

  const ws = await prisma.workspace.create({
    data: {
      name: "Webhook Sig WS",
      slug: "webhook-sig-ws",
      company: { create: { name: "Webhook Sig Co", slug: "webhook-sig-co" } },
    },
  });

  const strict = await prisma.webhookEndpoint.create({
    data: {
      workspaceId: ws.id,
      name: "strict",
      secret: STRICT_SECRET,
      events: ["inbound"],
      isInbound: true,
      isActive: true,
      requireSignature: true,
    },
  });
  const legacy = await prisma.webhookEndpoint.create({
    data: {
      workspaceId: ws.id,
      name: "legacy",
      secret: LEGACY_SECRET,
      events: ["inbound"],
      isInbound: true,
      isActive: true,
      requireSignature: false,
    },
  });
  const enc = await prisma.webhookEndpoint.create({
    data: {
      workspaceId: ws.id,
      name: "encrypted",
      secret: STALE_PLAIN_SECRET,
      secretEnc: encryptString(REAL_SECRET, KEY),
      events: ["inbound"],
      isInbound: true,
      isActive: true,
      requireSignature: true,
    },
  });

  strictEndpointId = strict.id;
  legacyEndpointId = legacy.id;
  encEndpointId = enc.id;
});

/** HMAC-SHA256 hex over the exact bytes, with the sha256= prefix. */
function signatureFor(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(Buffer.from(body, "utf8")).digest("hex")}`;
}

async function postInbound(
  endpointId: string,
  body: string,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: "POST",
    url: `/webhooks/inbound/${endpointId}`,
    headers: { "content-type": "application/json", ...headers },
    payload: body,
  });
}

const deliveryCount = (endpointId: string) =>
  prisma.webhookDelivery.count({ where: { endpointId } });

function errorCode(res: { json(): unknown }): string | undefined {
  return (res.json() as { error?: { code?: string } }).error?.code;
}

const BODY = JSON.stringify({ event: "ping", n: 1 });

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(webhooksRoute);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe("POST /webhooks/inbound/:endpointId signature enforcement", () => {
  it("W1: requireSignature endpoint, no signature header → 401 SIGNATURE_REQUIRED, no delivery", async () => {
    const res = await postInbound(strictEndpointId, BODY);

    expect(res.statusCode).toBe(401);
    expect(errorCode(res)).toBe("SIGNATURE_REQUIRED");
    expect(await deliveryCount(strictEndpointId)).toBe(0);
  });

  it("W2: requireSignature endpoint, wrong signature → 401 UNAUTHORIZED, no delivery", async () => {
    const res = await postInbound(strictEndpointId, BODY, {
      "x-axon-signature": signatureFor("wrong_secret_entirely", BODY),
    });

    expect(res.statusCode).toBe(401);
    expect(errorCode(res)).toBe("UNAUTHORIZED");
    expect(await deliveryCount(strictEndpointId)).toBe(0);
  });

  it("W3 (control): requireSignature endpoint, valid signature over raw bytes → 200, one delivery", async () => {
    const res = await postInbound(strictEndpointId, BODY, {
      "x-axon-signature": signatureFor(STRICT_SECRET, BODY),
    });

    expect(res.statusCode).toBe(200);
    expect(await deliveryCount(strictEndpointId)).toBe(1);
  });

  it("W4 (control): legacy endpoint, no signature header → 200 (existing integrations keep working)", async () => {
    const res = await postInbound(legacyEndpointId, BODY);

    expect(res.statusCode).toBe(200);
    expect(await deliveryCount(legacyEndpointId)).toBe(1);
  });

  it("W5: legacy endpoint, wrong signature → 401 (a sent signature is always checked)", async () => {
    const res = await postInbound(legacyEndpointId, BODY, {
      "x-axon-signature": signatureFor("wrong_secret_entirely", BODY),
    });

    expect(res.statusCode).toBe(401);
    expect(await deliveryCount(legacyEndpointId)).toBe(0);
  });

  it("W6a: secretEnc endpoint, signature made with the real (encrypted) secret → 200", async () => {
    const res = await postInbound(encEndpointId, BODY, {
      "x-axon-signature": signatureFor(REAL_SECRET, BODY),
    });

    expect(res.statusCode).toBe(200);
    expect(await deliveryCount(encEndpointId)).toBe(1);
  });

  it("W6b: secretEnc endpoint, signature made with the stale plain value → 401", async () => {
    const res = await postInbound(encEndpointId, BODY, {
      "x-axon-signature": signatureFor(STALE_PLAIN_SECRET, BODY),
    });

    expect(res.statusCode).toBe(401);
    expect(await deliveryCount(encEndpointId)).toBe(0);
  });
});
