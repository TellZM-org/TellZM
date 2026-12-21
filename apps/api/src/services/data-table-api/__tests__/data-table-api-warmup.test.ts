import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { warmupDataTableApis } from "../data-table-api-warmup.js";
import * as baseRecordSvc from "../../base/base-record.service.js";
import { generateToken } from "../keygen.js";

describe("warmupDataTableApis", () => {
  let ownerId: string;
  let wsId: string;
  let tableId: string;
  let fieldId: string;
  let listSpy: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    listSpy?.mockRestore();
  });

  beforeEach(async () => {
    await prisma.dataTableApi.deleteMany({});
    await prisma.baseField.deleteMany({});
    await prisma.baseTable.deleteMany({});
    await prisma.workspaceMember.deleteMany({});
    await prisma.workspace.deleteMany({});
    await prisma.company.deleteMany({});
    await prisma.user.deleteMany({});

    ownerId = (
      await prisma.user.create({
        data: { clerkId: `warm-${Date.now()}`, email: "warm@test.com", name: "Warm" },
      })
    ).id;
    const company = await prisma.company.create({
      data: { name: "Warm Co", slug: `warm-${Date.now()}` },
    });
    const ws = await prisma.workspace.create({
      data: { name: "WS", slug: `ws-warm-${Date.now()}`, companyId: company.id },
    });
    wsId = ws.id;
    const table = await prisma.baseTable.create({
      data: { workspaceId: wsId, name: "T", createdById: ownerId },
    });
    tableId = table.id;
    fieldId = (
      await prisma.baseField.create({
        data: { tableId, name: "Name", type: "text", position: 0, config: {} },
      })
    ).id;
  });

  it("runs without throwing and warms active endpoints via listRecords (cap 20)", async () => {
    listSpy = vi.spyOn(baseRecordSvc, "listRecords");

    await prisma.dataTableApi.create({
      data: {
        workspaceId: wsId,
        tableId,
        name: "Active API",
        token: generateToken(),
        accessMode: "public",
        exposedFieldIds: [fieldId],
        queryableFieldIds: [],
        status: "active",
        publicAcknowledgedAt: new Date(),
        createdById: ownerId,
        lastAccessedAt: new Date(),
      },
    });

    await expect(warmupDataTableApis(prisma)).resolves.toBeUndefined();

    expect(listSpy).toHaveBeenCalledTimes(1);
    const [, source, opts] = listSpy.mock.calls[0]!;
    expect(source).toEqual({ kind: "custom", id: tableId });
    expect(opts).toEqual({ limit: 1 });
    expect(listSpy.mock.calls.length).toBeLessThanOrEqual(20);
  });

  it("skips disabled endpoints", async () => {
    listSpy = vi.spyOn(baseRecordSvc, "listRecords");

    await prisma.dataTableApi.create({
      data: {
        workspaceId: wsId,
        tableId,
        name: "Disabled API",
        token: generateToken(),
        accessMode: "public",
        exposedFieldIds: [fieldId],
        queryableFieldIds: [],
        status: "disabled",
        publicAcknowledgedAt: new Date(),
        createdById: ownerId,
      },
    });

    await warmupDataTableApis(prisma);
    expect(listSpy).not.toHaveBeenCalled();
  });
});
