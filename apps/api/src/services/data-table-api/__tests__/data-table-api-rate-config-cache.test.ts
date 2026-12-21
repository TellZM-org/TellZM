import { describe, it, expect, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  clearEndpointRateConfigCache,
  getEndpointRateConfig,
  invalidateEndpointRateConfig,
  RATE_CONFIG_NOT_FOUND_TTL_MS,
} from "../data-table-api-rate-config-cache.js";
import { updateDataTableApi } from "../data-table-api.service.js";
import { prisma } from "../../../__tests__/setup.js";
import { generateToken } from "../keygen.js";

describe("getEndpointRateConfig", () => {
  beforeEach(() => {
    clearEndpointRateConfigCache();
  });

  it("queries once within TTL, then serves from cache", async () => {
    const findFirst = vi.fn().mockResolvedValue({
      accessMode: "public",
      rateLimitPerMin: 120,
    });
    const mock = { dataTableApi: { findFirst } } as unknown as PrismaClient;

    const first = await getEndpointRateConfig(mock, "tok-a");
    const second = await getEndpointRateConfig(mock, "tok-a");

    expect(first).toEqual({ accessMode: "public", rateLimitPerMin: 120 });
    expect(second).toEqual(first);
    expect(findFirst).toHaveBeenCalledTimes(1);
  });

  it("re-queries after invalidateEndpointRateConfig", async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({ accessMode: "public", rateLimitPerMin: null })
      .mockResolvedValueOnce({ accessMode: "authenticated", rateLimitPerMin: null });
    const mock = { dataTableApi: { findFirst } } as unknown as PrismaClient;

    await getEndpointRateConfig(mock, "tok-b");
    invalidateEndpointRateConfig("tok-b");
    const after = await getEndpointRateConfig(mock, "tok-b");

    expect(after?.accessMode).toBe("authenticated");
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it("negative-caches unknown tokens for the short TTL", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const mock = { dataTableApi: { findFirst } } as unknown as PrismaClient;

    expect(await getEndpointRateConfig(mock, "bad-token")).toBeNull();
    expect(await getEndpointRateConfig(mock, "bad-token")).toBeNull();
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(RATE_CONFIG_NOT_FOUND_TTL_MS).toBe(5000);
  });
});

describe("updateDataTableApi invalidates rate config cache", () => {
  let ownerId: string;
  let wsId: string;
  let tableId: string;
  let fieldId: string;
  let apiId: string;
  let token: string;

  beforeEach(async () => {
    clearEndpointRateConfigCache();
    await prisma.dataTableApiAccessLog.deleteMany({});
    await prisma.dataTableApi.deleteMany({});
    await prisma.baseField.deleteMany({});
    await prisma.baseTable.deleteMany({});
    await prisma.workspaceMember.deleteMany({});
    await prisma.workspace.deleteMany({});
    await prisma.company.deleteMany({});
    await prisma.user.deleteMany({});

    ownerId = (
      await prisma.user.create({
        data: { clerkId: `owner-${Date.now()}`, email: "owner-cache@test.com", name: "Owner" },
      })
    ).id;
    const company = await prisma.company.create({
      data: { name: "Cache Co", slug: `cache-co-${Date.now()}` },
    });
    const ws = await prisma.workspace.create({
      data: { name: "WS", slug: `ws-cache-${Date.now()}`, companyId: company.id },
    });
    wsId = ws.id;
    await prisma.workspaceMember.create({
      data: { workspaceId: wsId, userId: ownerId, role: "MEMBER", isActive: true },
    });
    const table = await prisma.baseTable.create({
      data: { workspaceId: wsId, name: "T", createdById: ownerId },
    });
    tableId = table.id;
    fieldId = (
      await prisma.baseField.create({
        data: { tableId, name: "Name", type: "text", position: 0, config: {} },
      })
    ).id;
    token = generateToken();
    const row = await prisma.dataTableApi.create({
      data: {
        workspaceId: wsId,
        tableId,
        name: "API",
        token,
        accessMode: "public",
        exposedFieldIds: [fieldId],
        queryableFieldIds: [],
        status: "active",
        publicAcknowledgedAt: new Date(),
        createdById: ownerId,
        rateLimitPerMin: 90,
      },
    });
    apiId = row.id;
  });

  it("causes getEndpointRateConfig to see new rateLimitPerMin after update", async () => {
    const findFirst = vi.spyOn(prisma.dataTableApi, "findFirst");

    const before = await getEndpointRateConfig(prisma, token);
    expect(before?.rateLimitPerMin).toBe(90);
    const callsAfterWarm = findFirst.mock.calls.length;

    const updated = await updateDataTableApi(prisma, ownerId, apiId, { rateLimitPerMin: 200 });
    expect("data" in updated && updated.data.rateLimitPerMin).toBe(200);

    const after = await getEndpointRateConfig(prisma, token);
    expect(after?.rateLimitPerMin).toBe(200);
    expect(findFirst.mock.calls.length).toBeGreaterThan(callsAfterWarm);

    findFirst.mockRestore();
  });
});
