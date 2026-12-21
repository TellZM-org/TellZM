/**
 * Spec 078 T205 — an admin rename of a member clears the cached user the way
 * PATCH /users/me does.
 *
 * The auth plugin caches the user row under `user:<clerkId>` for a few
 * minutes. PATCH /users/me invalidates the entry after writing; the admin
 * path (PATCH /workspaces/:ws/members/:userId/profile) wrote through Clerk +
 * the local DB and left the stale name in the cache, so the renamed member
 * kept their old name on every authenticated request until the TTL passed.
 *
 * Clerk is mocked — the service's own Clerk call is not what is under test;
 * the Redis invalidation is.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import {
  installAuthPortSessionStub,
  renameIdentityMock,
  verifySessionTokenMock,
} from "../../__tests__/auth-test-port.js";

// Hoisted above the static imports: member-profile.service.ts reads
// CLERK_SECRET_KEY into a const at module import, so the env var must be in
// place before it loads.
vi.hoisted(() => {
  process.env["CLERK_SECRET_KEY"] ??= "sk_test_member_profile_cache";
});

import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import { updateMemberProfile } from "../member-profile.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

let redis: Redis;
let workspaceId: string;
let adminId: string;
let targetId: string;
let targetClerkId: string;

beforeAll(async () => {
  redis = new Redis(process.env["REDIS_URL"]!, { maxRetriesPerRequest: null, lazyConnect: false });
});

afterAll(async () => {
  await redis.quit();
});

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  renameIdentityMock.mockClear();
  renameIdentityMock.mockImplementation(async () => undefined);
  const s = sfx();
  const admin = await prisma.user.create({
    data: { clerkId: `c_mpc_admin_${s}`, email: `mpc-admin-${s}@local`, name: "Admin" },
  });
  const target = await prisma.user.create({
    data: { clerkId: `c_mpc_target_${s}`, email: `mpc-target-${s}@local`, name: "Old Name" },
  });
  const ws = await prisma.workspace.create({
    data: {
      name: `WS mpc ${s}`,
      slug: `ws-mpc-${s}`,
      company: { create: { name: `Co mpc ${s}`, slug: `co-mpc-${s}` } },
      members: {
        createMany: {
          data: [
            { userId: admin.id, role: "ADMIN" as const, isActive: true },
            { userId: target.id, role: "MEMBER" as const, isActive: true },
          ],
        },
      },
    },
  });
  workspaceId = ws.id;
  adminId = admin.id;
  targetId = target.id;
  targetClerkId = target.clerkId;
});

afterEach(async () => {
  await redis.del(`user:${targetClerkId}`);
});

async function rename() {
  return updateMemberProfile(prisma, {
    workspaceId,
    targetUserId: targetId,
    actorUserId: adminId,
    patch: { name: "New Name" },
    redis,
  });
}

describe("updateMemberProfile clears the user cache on an admin rename (T205)", () => {
  it("the cached user:<clerkId> entry is gone after a successful rename", async () => {
    await redis.set(`user:${targetClerkId}`, JSON.stringify({ name: "Old Name" }));

    const result = await rename();

    expect("error" in result && result.error).toBe(false);
    expect(renameIdentityMock).toHaveBeenCalledTimes(1);
    expect(await redis.get(`user:${targetClerkId}`)).toBeNull();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: targetId } })).name).toBe("New Name");
  });

  it("a failed Clerk rename leaves the cache untouched", async () => {
    await redis.set(`user:${targetClerkId}`, JSON.stringify({ name: "Old Name" }));
    renameIdentityMock.mockRejectedValueOnce(new Error("clerk down"));

    const result = await rename();

    expect("error" in result && result.error).toBe("CLERK_ERROR");
    expect(await redis.get(`user:${targetClerkId}`)).not.toBeNull();
  });
});
