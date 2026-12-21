/**
 * Task 3 — proves un-archiving genuinely restores authentication, not just
 * that `unarchiveUser` clears `deletedAt` in the database. Mirrors the
 * harness in `auth-archived-user.test.ts` (real `authPlugin` booted via
 * `app.register` + `app.inject`, real `mintInternalToken`), because a
 * service-level test asserting the DB row alone would pass even if
 * auth.plugin.ts never re-checked anything.
 *
 * Two things this file proves that a service test cannot:
 *  1. The full arc — an archived user is refused (401), and after
 *     `unarchiveUser` runs, the *same* token for the *same* user is admitted
 *     (200). The 401 half is exercised deliberately (not skipped) so the test
 *     is actually proving the arc, not just that an unknown/malformed token
 *     is refused.
 *  2. The cached-Clerk-session path: `unarchiveUser` deletes the
 *     `user:${clerkId}` Redis key so a restored user isn't served a stale
 *     cached row (still carrying the old `deletedAt`) for up to the
 *     remaining 300s of that cache entry's TTL.
 *
 * Redis handle: obtained the same way `auth-archived-user.test.ts` does —
 * `new Redis(process.env["REDIS_URL"])`, pointed at the testcontainers Redis
 * that `global-setup.ts` starts for the whole suite. That's a real handle
 * against a real Redis, not a stub, so `redis.get` after `unarchiveUser`
 * proves the key is actually gone.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import authPlugin from "../auth.plugin.js";
import { mintInternalToken } from "../../lib/internal-token.js";
import { archiveUser, unarchiveUser } from "../../services/admin/user-archival.service.js";
import type { ArchivalAuditActor } from "@axon/shared-types";

const ACTOR: ArchivalAuditActor = { id: "test-actor", email: "actor@example.com", name: "Actor" };

// Same stub as auth-archived-user.test.ts: the cached-Clerk-session path
// verifies a real Clerk token, which a unit test cannot mint. Only the
// verification is stubbed — everything the cache test asserts lives
// downstream of it.

process.env["CLERK_SECRET_KEY"] ??= "sk_test_auth_unarchived_user_suite";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

let userId: string;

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
  userId = (
    await prisma.user.create({
      data: { clerkId: "user_unarch", email: "unarch@example.com", name: "Restored" },
    })
  ).id;
  await redis.del(`user:user_unarch`);
});

describe("un-archiving a user restores authentication", () => {
  it("an archived user is refused, and admitted again after un-archiving", async () => {
    const app = await buildApp();

    await archiveUser(prisma, userId, { reassignments: [] }, ACTOR);
    const refused = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: `Bearer ${mintInternalToken(userId, "res_1")}` },
    });
    expect(refused.statusCode).toBe(401);

    await unarchiveUser(prisma, userId, ACTOR);
    const admitted = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: `Bearer ${mintInternalToken(userId, "res_1")}` },
    });
    expect(admitted.statusCode).toBe(200);
    expect(admitted.json().id).toBe(userId);
  });
});

/**
 * Cached Clerk path. archiveUser's own best-effort `redis.del` already
 * invalidates this key on the way in — seeded here to reproduce the state a
 * genuinely archived, cache-warm user would be in — so this test is purely
 * about unarchiveUser's own invalidation on the way out.
 */
describe("un-archiving a user restores authentication — cached Clerk session", () => {
  it("a restored user is admitted on the cached Clerk path", async () => {
    const app = await buildApp();
    await archiveUser(prisma, userId, { reassignments: [] }, ACTOR, undefined, redis);

    // Seed the cache the way the plugin does, with the archived row.
    const archived = await prisma.user.findUnique({ where: { id: userId } });
    await redis.set(`user:${archived!.clerkId}`, JSON.stringify(archived), "EX", 300);

    await unarchiveUser(prisma, userId, ACTOR, redis);

    // The key must be gone — otherwise the next request is served an archived
    // copy and 401s while the admin UI shows the user as active.
    expect(await redis.get(`user:${archived!.clerkId}`)).toBeNull();

    // End-to-end confirmation on the actual HTTP path: a fresh Clerk
    // verification (cache miss, since the key is gone) for this user is
    // admitted, not refused.
        const admitted = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer user_unarch" },
    });
    expect(admitted.statusCode).toBe(200);
    expect(admitted.json().id).toBe(userId);
  });
});
