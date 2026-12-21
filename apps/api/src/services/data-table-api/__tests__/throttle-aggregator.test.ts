import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { generateToken } from "../keygen.js";
import {
  clearPendingThrottles,
  flushThrottles,
  pendingThrottleKeyCount,
  recordThrottle,
  _resetMaxKeysForTests,
  _setMaxKeysForTests,
} from "../data-table-api-throttle-aggregator.js";

let wsId: string;
let tableId: string;
let userId: string;

beforeEach(async () => {
  clearPendingThrottles();
  await prisma.dataTableApiAccessLog.deleteMany({});
  await prisma.dataTableApi.deleteMany({});
  await prisma.baseTable.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  userId = (
    await prisma.user.create({ data: { clerkId: "agg-u", email: "agg@example.com", name: "Agg" } })
  ).id;
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${Date.now()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Date.now()}`, companyId: company.id },
  });
  wsId = ws.id;
  const table = await prisma.baseTable.create({ data: { workspaceId: wsId, name: "T", createdById: userId } });
  tableId = table.id;
});

async function createApi(token: string): Promise<string> {
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "API",
      token,
      accessMode: "public",
      exposedFieldIds: [],
      queryableFieldIds: [],
      status: "active",
      publicAcknowledgedAt: new Date(),
      createdById: userId,
    },
  });
  return row.id;
}

describe("data-table-api-throttle-aggregator", () => {
  it("aggregates same token+ip into one row with count=N on flush", async () => {
    const token = generateToken();
    const apiId = await createApi(token);
    const ip = "10.0.0.1";

    for (let i = 0; i < 7; i++) {
      recordThrottle(token, ip, "Bot/1");
    }
    await flushThrottles(prisma);

    const rows = await prisma.dataTableApiAccessLog.findMany({ where: { apiId, outcome: "throttled" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBe(7);
    expect(rows[0]!.ip).toBe(ip);
    expect(rows[0]!.userAgent).toBe("Bot/1");
  });

  it("writes two rows for two distinct IPs", async () => {
    const token = generateToken();
    const apiId = await createApi(token);
    recordThrottle(token, "1.1.1.1", null);
    recordThrottle(token, "2.2.2.2", null);
    await flushThrottles(prisma);

    const rows = await prisma.dataTableApiAccessLog.findMany({
      where: { apiId, outcome: "throttled" },
      orderBy: { ip: "asc" },
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.ip)).toEqual(["1.1.1.1", "2.2.2.2"]);
  });

  it("skips unknown tokens and clears the map after flush", async () => {
    recordThrottle("bogus-token", "9.9.9.9", null);
    await flushThrottles(prisma);
    const any = await prisma.dataTableApiAccessLog.count();
    expect(any).toBe(0);

    const token = generateToken();
    await createApi(token);
    recordThrottle(token, "9.9.9.9", null);
    await flushThrottles(prisma);
    const after = await prisma.dataTableApiAccessLog.count({ where: { outcome: "throttled" } });
    expect(after).toBe(1);

    recordThrottle(token, "9.9.9.9", null);
    await flushThrottles(prisma);
    const second = await prisma.dataTableApiAccessLog.count({ where: { outcome: "throttled" } });
    expect(second).toBe(2);
  });

  it("drops new keys when at MAX_KEYS", async () => {
    _setMaxKeysForTests(5);
    try {
      const token = generateToken();
      await createApi(token);

      for (let i = 0; i < 5; i++) {
        recordThrottle(token, `10.0.0.${i}`, null);
      }
      expect(pendingThrottleKeyCount()).toBe(5);
      recordThrottle(token, "10.0.0.99", null);
      expect(pendingThrottleKeyCount()).toBe(5);

      await flushThrottles(prisma);
      expect(pendingThrottleKeyCount()).toBe(0);
      const rows = await prisma.dataTableApiAccessLog.count({ where: { outcome: "throttled" } });
      expect(rows).toBe(5);
    } finally {
      _resetMaxKeysForTests();
    }
  });
});
