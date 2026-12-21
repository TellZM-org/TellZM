import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { prisma, resetDb } from "../../__tests__/setup.js";
import inviteLocalRoute from "../invite-local.route.js";
import * as workspaceService from "../../services/workspace.service.js";
import * as passwords from "../../services/auth/password.service.js";
import { createSession } from "../../services/auth/session.service.js";
import { INVITE_SIGNED_IN_AS_OTHER } from "@axon/shared-types";

const ORIGIN = "https://app.example.test";
const COOKIE = "__Host-tellzm_session";

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", null as never);
  await app.register(inviteLocalRoute);
});
afterAll(() => app.close());

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("APP_URL", ORIGIN);
  vi.stubEnv("AUTH_SECRET", "test-auth-secret-at-least-32-characters-long");
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
});

async function seed() {
  const owner = await prisma.user.create({
    data: { clerkId: `owner_${Date.now()}`, email: `owner-${Date.now()}@example.test`, name: "Owner" },
  });
  const company = await prisma.company.create({
    data: {
      name: "Co",
      slug: `co-${Math.random().toString(36).slice(2, 8)}`,
      effectivePlanKey: "FREE",
      effectivePlanSource: "FREE",
      billingState: "OK",
    },
  });
  const slug = `ws-${Math.random().toString(36).slice(2, 8)}`;
  const workspace = await prisma.workspace.create({
    data: { name: "Ws", slug, companyId: company.id },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: owner.id, role: "OWNER", isActive: true },
  });
  return { owner, workspaceId: workspace.id, slug };
}

describe("POST /invites/:token/accept-with-password", () => {
  it("sets a session cookie and returns inviteType and slug", async () => {
    const { owner, workspaceId, slug } = await seed();
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "new@example.test", role: "MEMBER" },
      owner.id,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const res = await app.inject({
      method: "POST",
      url: `/invites/${invited.data.token}/accept-with-password`,
      headers: { origin: ORIGIN, "content-type": "application/json" },
      payload: { name: "Neo", password: "helix-bridge-55" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: { signedIn: boolean; inviteType: string; slug: string } }>();
    expect(body.data).toEqual({ signedIn: true, inviteType: "workspace", slug });
    expect(res.headers["set-cookie"]).toMatch(/__Host-tellzm_session=[\w-]{43}/);
  });

  it("returns 409 when a session names another person", async () => {
    const { owner, workspaceId } = await seed();
    const other = await prisma.user.create({
      data: { clerkId: `local_${Date.now()}`, email: `other-${Date.now()}@example.test`, name: "Other" },
    });
    const { token: sessionToken } = await createSession(prisma, {
      userId: other.id,
      secondFactorAt: null,
      userAgent: null,
      ipAddress: "10.0.0.8",
    });
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "fresh@example.test", role: "MEMBER" },
      owner.id,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const res = await app.inject({
      method: "POST",
      url: `/invites/${invited.data.token}/accept-with-password`,
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        cookie: `${COOKIE}=${sessionToken}`,
      },
      payload: { name: "Neo", password: "helix-bridge-55" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe(INVITE_SIGNED_IN_AS_OTHER);
  });
});
