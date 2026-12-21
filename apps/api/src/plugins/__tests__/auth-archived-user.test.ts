/**
 * Task 5 — closes the access-revocation hole: setting `User.deletedAt`
 * (archival) must actually revoke authentication. Before the fix, all three
 * user lookups in auth.plugin.ts (internal-token, `ax_` connection, Clerk)
 * used `findUnique` on the id/clerkId alone and never checked `deletedAt`,
 * so an archived user kept authenticating normally.
 *
 * This suite boots the real plugin and asserts the HTTP response. Asserting
 * a Prisma query shape instead would pass whether or not auth.plugin.ts was
 * ever fixed — the whole point of this task is the plugin's behaviour, so
 * the test has to go through it.
 *
 * Covers the internal-token path (the brief's required path). The `ax_` and
 * Clerk paths get the identical `findUnique` -> `findFirst` treatment in the
 * same commit; this file focuses on the one path that's fully exercisable
 * without a live Clerk session or an OAuth connection fixture.
 *
 * Note: the brief's sketch names a helper `signInternalToken` from
 * `../../lib/internal-token.js`. Reading that module shows no such export —
 * the real helper is `mintInternalToken(userId, resourceId)`, and it already
 * returns the full `internal:<payload>.<sig>` string (the `internal:` prefix
 * is baked in, not something the caller prepends). This test uses the real
 * function.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import authPlugin from "../auth.plugin.js";
import { mintInternalToken } from "../../lib/internal-token.js";

// The cached-Clerk-session path (auth.plugin.ts's Redis branch) verifies a
// real Clerk token, which a unit test cannot mint. Stub only the
// verification — everything the cache tests below assert lives downstream
// of it. Same pattern as routes/__tests__/saml.route.test.ts.

process.env["CLERK_SECRET_KEY"] ??= "sk_test_auth_archived_user_suite";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

let archived: string, active: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(authPlugin);
  app.get("/whoami", async (request) => ({
    id: (request as unknown as { user: { id: string } }).user.id,
  }));
  await app.ready();
  return app;
}

beforeAll(() => {
  // internal-token.ts signs with ENCRYPTION_KEY; the runtime container
  // injects it, but the test process needs a stable stand-in.
  if (!process.env["ENCRYPTION_KEY"]) {
    process.env["ENCRYPTION_KEY"] = "0".repeat(64); // 32 bytes hex
  }
});

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  await prisma.user.deleteMany({});
  archived = (await prisma.user.create({
    data: { clerkId: "user_arch", email: "arch@example.com", name: "Gone", deletedAt: new Date() },
  })).id;
  active = (await prisma.user.create({
    data: { clerkId: "user_live", email: "live@example.com", name: "Here" },
  })).id;
});

describe("archived users cannot authenticate", () => {
  it("refuses an internal token belonging to an archived user", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: `Bearer ${mintInternalToken(archived, "res_1")}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it("still admits an active user on the same path", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: `Bearer ${mintInternalToken(active, "res_1")}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(active);
  });
});

/**
 * Fix round 1: the Clerk-session path caches `request.user` in Redis for 5
 * minutes (key `user:${clerkId}`), and until now nothing checked `deletedAt`
 * on a cache hit — so an archived user with a warm cache entry (near-certain,
 * since archiving targets someone who was active moments ago) kept full
 * session access for up to 5 more minutes, no DB round-trip involved. This
 * is independent of archiveUser's best-effort `redis.del` on the same key
 * (services/admin/user-archival.service.ts): even if that delete hasn't run
 * yet, hasn't landed, or failed (Redis outage), this guard must still refuse
 * a cache entry whose `deletedAt` is set.
 */
describe("archived users cannot authenticate — cached Clerk session", () => {
  beforeEach(async () => {
        await redis.del("user:user_arch", "user:user_live");
  });

  it("refuses a cached session for a user who is now archived", async () => {
        await redis.set(
      "user:user_arch",
      JSON.stringify({ id: archived, clerkId: "user_arch", deletedAt: new Date().toISOString() }),
      "EX",
      300,
    );

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer user_arch" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("still admits a cached session for an active user", async () => {
        await redis.set(
      "user:user_live",
      JSON.stringify({ id: active, clerkId: "user_live", deletedAt: null }),
      "EX",
      300,
    );

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer user_live" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(active);
  });
});
