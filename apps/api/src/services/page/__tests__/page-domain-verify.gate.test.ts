/**
 * Review round (spec 078 T168, item 7) — custom-domain verification:
 *   (a) the in-flight resolver query is cancelled when the timeout fires and
 *       the resolver's own retries stay inside the 5s budget;
 *   (b) TXT record CHUNKS are joined before comparing the token;
 *   (c) addDomain checks the customDomains capability BEFORE the uniqueness
 *       lookup, so a refused plan cannot learn whether a domain is registered;
 *   (d) the domain is validated by the shared PublicDomainNameSchema;
 *   (e) POST /domains/:domainId/verify is rate-limited 10/min per address.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify from "fastify";
import type { PrismaClient } from "@prisma/client";

const assertCapability = vi.hoisted(() => vi.fn());
vi.mock("../../../edition/entitlements.js", async (original) => ({
  ...(await original<typeof import("../../../edition/entitlements.js")>()),
  assertCapability,
}));

import { prisma } from "../../../__tests__/setup.js";
import { addDomain, verifyDomain, type TxtResolver } from "../page-domain.service.js";
import { PublicDomainNameSchema } from "@axon/shared-types";

const REFUSAL = {
  error: "PLAN_CAPABILITY_REQUIRED",
  message: "Your Free plan does not include the customDomains capability. Upgrade to access it.",
  details: { capability: "customDomains", planKey: "FREE", upgradeUrl: "/companies/acme/settings/billing" },
};

const DOMAIN_ROW = {
  id: "dom-1",
  workspaceId: "ws-1",
  domain: "docs.example.test",
  verified: false,
  verificationToken: "axon-verify-abc123",
  tlsCertExpiry: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function prismaMock(row: unknown) {
  const update = vi.fn(async (args: { where: { id: string } }) => ({
    ...DOMAIN_ROW,
    ...(typeof row === "object" ? (row as Record<string, unknown>) : {}),
    verified: true,
  }));
  const stub = {
    publicDomain: {
      findUnique: vi.fn(async () => row),
      update,
    },
  };
  return { prisma: stub as unknown as PrismaClient, update };
}

beforeEach(() => {
  assertCapability.mockReset();
});

describe("verifyDomain (review items 7a, 7b)", () => {
  it("cancels the in-flight resolver query when the timeout fires", async () => {
    const { prisma: stub, update } = prismaMock(DOMAIN_ROW);
    let never!: (value: string[][]) => void;
    const resolver: TxtResolver = {
      resolveTxt: () =>
        new Promise<string[][]>((resolve) => {
          never = resolve;
        }),
      cancel: vi.fn(),
    };
    const result = await verifyDomain(stub, "dom-1", resolver, { timeoutMs: 50 });
    expect(result).toMatchObject({ error: "VERIFICATION_FAILED" });
    expect(resolver.cancel).toHaveBeenCalledTimes(1);
    // The hard bound wins: never resolving stays a refusal, and the row is
    // untouched.
    never([["axon-verify-abc123"]]);
    expect(update).not.toHaveBeenCalled();
  });

  it("joins the chunks of a TXT record before comparing (token split across chunks)", async () => {
    const { prisma: stub, update } = prismaMock(DOMAIN_ROW);
    const resolver: TxtResolver = {
      resolveTxt: async () => [["axon-verify-", "abc", "123"]],
    };
    const result = await verifyDomain(stub, "dom-1", resolver, { timeoutMs: 500 });
    expect("data" in result).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("still refuses when the joined chunks do not match the token", async () => {
    const { prisma: stub, update } = prismaMock(DOMAIN_ROW);
    const resolver: TxtResolver = {
      resolveTxt: async () => [["axon-verify-", "wrong"]],
    };
    const result = await verifyDomain(stub, "dom-1", resolver, { timeoutMs: 500 });
    expect(result).toMatchObject({ error: "VERIFICATION_FAILED" });
    expect(update).not.toHaveBeenCalled();
  });
});

describe("addDomain (review items 7c, 7d)", () => {
  it("checks the capability BEFORE looking the domain up, so a refused plan cannot probe registration", async () => {
    assertCapability.mockResolvedValue({ ok: false, error: REFUSAL });
    const findUnique = vi.fn();
    const stub = {
      publicDomain: { findUnique, create: vi.fn() },
    } as unknown as PrismaClient;
    const result = await addDomain(stub, "ws-1", "docs.example.test");
    expect(result).toMatchObject({ error: "PLAN_CAPABILITY_REQUIRED" });
    expect(assertCapability).toHaveBeenCalledTimes(1);
    // The uniqueness lookup never happened — no registration oracle.
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("validates the domain with the shared schema instead of trusting the body", async () => {
    assertCapability.mockResolvedValue({ ok: true });
    const findUnique = vi.fn(async () => null);
    const create = vi.fn(async () => DOMAIN_ROW);
    const stub = {
      publicDomain: { findUnique, create },
    } as unknown as PrismaClient;
    const result = await addDomain(stub, "ws-1", "*.example.test");
    expect(result).toMatchObject({ error: "VALIDATION_ERROR" });
    expect(assertCapability).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });
});

describe("PublicDomainNameSchema (review item 7d)", () => {
  it("lower-cases and strips a trailing dot", () => {
    expect(PublicDomainNameSchema.parse("Docs.Example.COM.")).toBe("docs.example.com");
  });

  it.each([
    ["single-label", "example"],
    ["IPv4", "192.168.1.10"],
    ["loopback", "localhost"],
    ["localhost subdomain", "app.localhost"],
    [".internal", "service.internal"],
    ["wildcard", "*.example.com"],
    ["over 253 characters", `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.com`],
    ["empty after strip", "."],
  ])("rejects %s", (_name, domain) => {
    expect(PublicDomainNameSchema.safeParse(domain).success).toBe(false);
  });

  it.each([
    ["plain domain", "docs.example.com"],
    ["multi-level", "a.b.example.co.uk"],
    ["hyphenated label", "my-docs.example.com"],
  ])("accepts %s", (_name, domain) => {
    expect(PublicDomainNameSchema.safeParse(domain).success).toBe(true);
  });
});

describe("POST /domains/:domainId/verify is rate-limited (review item 7e)", () => {
  it("registers a per-route rate limit of 10 a minute", async () => {
    const publishingRoute = (await import("../../../routes/publishing.route.js")).default;
    const app = Fastify();
    app.decorate("prisma", prisma);
    const routes: Array<{ url: string; method: string; config?: { rateLimit?: { max?: number; timeWindow?: string } } }> = [];
    app.addHook("onRoute", (opts) => {
      routes.push({
        url: opts.url,
        method: String(opts.method),
        config: opts.config as { rateLimit?: { max?: number; timeWindow?: string } } | undefined,
      });
    });
    await app.register(publishingRoute);
    await app.ready();
    await app.close();

    const verify = routes.find((r) => r.url === "/domains/:domainId/verify" && r.method.includes("POST"));
    expect(verify).toBeTruthy();
    expect(verify?.config?.rateLimit).toBeTruthy();
    expect(verify?.config?.rateLimit?.max).toBe(10);
    expect(String(verify?.config?.rateLimit?.timeWindow)).toContain("minute");
  });
});
