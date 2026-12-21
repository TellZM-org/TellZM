/**
 * Route tests for POST /companies/:companyId/members (spec 078 T238 + T229).
 *
 *   M1 — adding an existing account by user id creates a PENDING invite: the
 *        response is `{ member, pending: true }`, the row is inactive with a
 *        token, and the response body never carries the token.
 *   M2 — the invite email is enqueued to the person's address with the
 *        `${APP_URL}/invite/<token>` link (the token travels only in the
 *        email).
 *   M3 — adding an already-active member answers 409 CONFLICT.
 *   M4 — SEAT_CHARGE_CONFIRMATION_REQUIRED passes through as 409 with the
 *        cost details (T229: the add path shares the invite charge gate).
 *
 * Harness: bare Fastify + the REAL auth plugin (verifyToken stubbed) + the
 * companies route module against the real test database; the email queue is
 * mocked so no mail is sent.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import authPlugin from "../../plugins/auth.plugin.js";
import companiesRoute from "../companies.route.js";
import { SEAT_CHARGE_CONFIRMATION_REQUIRED } from "@axon/shared-types";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";

process.env["CLERK_SECRET_KEY"] ??= "sk_test_companies_members_route";


const emailsQueueAdd = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../lib/queues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/queues.js")>();
  return {
    ...actual,
    emailsQueue: { ...actual.emailsQueue, add: emailsQueueAdd },
  };
});

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

let app: FastifyInstance;

const sfx = (): string => Math.random().toString(36).slice(2, 10);

async function seedCompanyWithOwner(): Promise<{ companyId: string; ownerId: string }> {
  const s = sfx();
  const owner = await prisma.user.create({
    data: { clerkId: `cm_owner_${s}`, email: `cm-owner-${s}@route.test`, name: "Owner" },
  });
  const company = await prisma.company.create({
    data: {
      name: "Members Co",
      slug: `cm-co-${s}`,
      effectivePlanKey: "FREE",
      effectivePlanSource: "FREE",
      billingState: "OK",
      members: { create: { userId: owner.id, role: "OWNER", isActive: true } },
    },
  });
  return { companyId: company.id, ownerId: owner.id };
}

function authHeaders(clerkId: string): Record<string, string> {
  return { authorization: `Bearer ${clerkId}` };
}

beforeAll(async () => {
  if (!process.env["ENCRYPTION_KEY"]) {
    process.env["ENCRYPTION_KEY"] = "0".repeat(64);
  }
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(authPlugin);
  await app.register(companiesRoute);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await redis.quit().catch(() => undefined);
});

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

    emailsQueueAdd.mockClear();
  await redis.flushdb();
});

afterEach(() => {
  delete process.env["APP_URL"];
});

describe("POST /companies/:companyId/members is an invite (T238)", () => {
  it("M1: returns { member, pending: true }, stores an inactive tokened row, never leaks the token", async () => {
    const { companyId, ownerId } = await seedCompanyWithOwner();
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
    const invitee = await prisma.user.create({
      data: { clerkId: `cm_invitee_${sfx()}`, email: `cm-invitee-${sfx()}@route.test`, name: "Invitee" },
    });

    const res = await app.inject({
      method: "POST",
      url: `/companies/${companyId}/members`,
      headers: authHeaders(owner.clerkId),
      payload: { userId: invitee.id, role: "MEMBER" },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      success: boolean;
      data: { member: { userId: string; isActive: boolean; pending: boolean }; pending: boolean };
    };
    expect(body.data.pending).toBe(true);
    expect(body.data.member.userId).toBe(invitee.id);
    expect(body.data.member.pending).toBe(true);
    expect(res.body).not.toMatch(/inviteTokenHash/);

    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: invitee.id } },
    });
    expect(row?.isActive).toBe(false);
    expect(row?.inviteTokenHash).not.toBeNull();
  });

  it("M2: enqueues the invite email with the join link; the token is not in the API body", async () => {
    const { companyId, ownerId } = await seedCompanyWithOwner();
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
    const invitee = await prisma.user.create({
      data: { clerkId: `cm_invitee_${sfx()}`, email: `cm-invitee-${sfx()}@route.test`, name: "Invitee" },
    });
    process.env["APP_URL"] = "https://app.example.com";

    const res = await app.inject({
      method: "POST",
      url: `/companies/${companyId}/members`,
      headers: authHeaders(owner.clerkId),
      payload: { userId: invitee.id, role: "MEMBER" },
    });

    expect(res.statusCode).toBe(201);
    expect(emailsQueueAdd).toHaveBeenCalledTimes(1);
    const job = emailsQueueAdd.mock.calls[0]?.[1] as {
      type: string;
      to: string;
      joinUrl: string;
    };
    expect(job.type).toBe("company_invite");
    expect(job.to).toBe(invitee.email);
    expect(job.joinUrl).toContain("https://app.example.com/invite/");
    // The token is in the email link only.
    expect(res.body).not.toBe(job.joinUrl);
    expect(res.body).not.toContain("/invite/");
  });

  it("M3: 409 CONFLICT for an already-active member", async () => {
    const { companyId, ownerId } = await seedCompanyWithOwner();
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
    const member = await prisma.user.create({
      data: { clerkId: `cm_member_${sfx()}`, email: `cm-member-${sfx()}@route.test`, name: "Member" },
    });
    await prisma.companyMember.create({
      data: { companyId, userId: member.id, role: "MEMBER", isActive: true },
    });

    const res = await app.inject({
      method: "POST",
      url: `/companies/${companyId}/members`,
      headers: authHeaders(owner.clerkId),
      payload: { userId: member.id, role: "MEMBER" },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("CONFLICT");
  });

  it.skipIf(!HAS_CLOUD_TREE)("M4: SEAT_CHARGE_CONFIRMATION_REQUIRED answers 409 with the cost details (T229)", async () => {
    const { companyId, ownerId } = await seedCompanyWithOwner();
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
    const invitee = await prisma.user.create({
      data: { clerkId: `cm_invitee_${sfx()}`, email: `cm-invitee-${sfx()}@route.test`, name: "Invitee" },
    });
    await prisma.subscription.create({
      data: {
        companyId,
        planKey: "PRO",
        stripeCustomerId: "cus_test",
        stripeSubscriptionId: `sub_${sfx()}`,
        stripeSubscriptionItemId: `si_${sfx()}`,
        stripePriceId: "price_test",
        quantity: 2,
        interval: "MONTH",
        currency: "USD",
        unitAmount: 5000,
        status: "ACTIVE",
        currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });

    const res = await app.inject({
      method: "POST",
      url: `/companies/${companyId}/members`,
      headers: authHeaders(owner.clerkId),
      payload: { userId: invitee.id, role: "MEMBER" },
    });

    expect(res.statusCode).toBe(409);
    const err = res.json().error as { code: string; details: { seatsAdded: number; unitAmount: number } };
    expect(err.code).toBe(SEAT_CHARGE_CONFIRMATION_REQUIRED);
    expect(err.details.seatsAdded).toBe(1);
    expect(err.details.unitAmount).toBe(5000);
  });
});
