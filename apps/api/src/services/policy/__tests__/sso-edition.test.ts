/**
 * Single sign-on is commercial code (spec 081 T020). Without it, a mode left in
 * the database must not lock anybody out, and nobody can switch it on; switching
 * it off and the two-step rule keep working.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";

const port = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../../../edition/registry.js", async (original) => {
  const real = await original<typeof import("../../../edition/registry.js")>();
  return {
    ...real,
    getPort: (name: Parameters<typeof real.getPort>[0]) =>
      name === "policy" ? port.current : real.getPort(name),
  };
});

import { communityPolicy } from "../../../edition/community/policy.js";
import { upsertPolicy } from "../auth-policy.service.js";
import { __resetPolicyExistsCacheForTests, evaluateRequestPolicy } from "../policy-gate.service.js";

const COMPANY = "co-1";

function fakePrisma(stored: { ssoMode: string; mfaMode: string }) {
  const upsert = vi.fn(async ({ update }: { update: object }) => ({ ...stored, ...update }));
  const prisma = {
    companyMember: {
      findUnique: vi.fn(async () => ({ role: "OWNER", isActive: true })),
      findFirst: vi.fn(async () => ({ role: "OWNER", isActive: true })),
      findMany: vi.fn(async () => [{ companyId: COMPANY }]),
    },
    companyAuthPolicy: {
      upsert,
      findFirst: vi.fn(async () => ({ companyId: COMPANY })),
      findUnique: vi.fn(async () => ({ companyId: COMPANY, ...stored })),
      findMany: vi.fn(async () => [{ companyId: COMPANY, ...stored }]),
      count: vi.fn(async () => 1),
    },
  } as unknown as PrismaClient;
  return { prisma, upsert };
}

beforeEach(() => {
  port.current = communityPolicy;
  __resetPolicyExistsCacheForTests();
});
afterEach(() => __resetPolicyExistsCacheForTests());

describe("without the single sign-on code", () => {
  it.each(["warn", "enforce"] as const)("refuses to set the mode to %s and writes nothing", async (ssoMode) => {
    const { prisma, upsert } = fakePrisma({ ssoMode: "off", mfaMode: "off" });
    const r = await upsertPolicy(prisma, COMPANY, "u-1", { ssoMode });
    expect(r).toMatchObject({ error: "NOT_AVAILABLE" });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("still switches it off and sets the two-step rule", async () => {
    const { prisma } = fakePrisma({ ssoMode: "enforce", mfaMode: "off" });
    const r = await upsertPolicy(prisma, COMPANY, "u-1", { ssoMode: "off", mfaMode: "enforce" });
    expect(r).toEqual({ data: { ssoMode: "off", mfaMode: "enforce" } });
  });
});

describe("a mode left in the database", () => {
  const claims = { sid: "s-1", fva: null } as unknown as Parameters<typeof evaluateRequestPolicy>[2];
  const deps = (prisma: PrismaClient) => ({
    prisma,
    redis: {} as Redis,
    log: { error: vi.fn() },
  });

  it("locks nobody out without the single sign-on code", async () => {
    const { prisma } = fakePrisma({ ssoMode: "enforce", mfaMode: "off" });
    expect(await evaluateRequestPolicy(deps(prisma), "u-1", claims, { companyId: COMPANY })).toBeNull();
  });

  it("blocks when the code is present and the session did not come from it", async () => {
    port.current = {
      effectiveSsoMode: (mode: string) => mode,
      ssoPolicyWritable: () => true,
      checkSso: async () => false,
    };
    const { prisma } = fakePrisma({ ssoMode: "enforce", mfaMode: "off" });
    const decision = await evaluateRequestPolicy(deps(prisma), "u-1", claims, { companyId: COMPANY });
    expect(decision?.outcome).toMatchObject({ action: "block" });
  });
});
