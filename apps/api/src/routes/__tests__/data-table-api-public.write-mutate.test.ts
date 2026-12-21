import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import { generateToken, generateApiKey, hashKey } from "../../services/data-table-api/keygen.js";

/**
 * Feature 071, US3 — exposed update/delete (write-api.md contract tests 5–6).
 *
 * Security-critical (VR-6): out-of-scope / non-existent recordIds are
 * indistinguishable 404s. Writable-field scope (VR-4) still binds updates.
 */

let wsId: string, tableId: string, userId: string;
let fStatus: string, fNote: string, fSecret: string;
let inScopeId: string, outOfScopeId: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

async function createEndpoint(opts: {
  accessMode?: "public" | "authenticated";
  writeOperations?: string[];
  writableFieldIds?: string[];
  requiredWritableFieldIds?: string[];
  anonymousWriteAcknowledgedAt?: Date | null;
  publicAcknowledgedAt?: Date | null;
  rowFilter?: unknown;
}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Write mutate endpoint",
      token,
      accessMode: opts.accessMode ?? "public",
      exposedFieldIds: [fStatus, fNote],
      queryableFieldIds: [fStatus],
      rowFilter:
        opts.rowFilter === undefined
          ? { op: "and", children: [{ fieldId: fStatus, op: "equals", value: "open" }] }
          : (opts.rowFilter as object),
      status: "active",
      publicAcknowledgedAt:
        opts.publicAcknowledgedAt === undefined
          ? opts.accessMode === "authenticated"
            ? null
            : new Date()
          : opts.publicAcknowledgedAt,
      writeOperations: opts.writeOperations ?? ["update", "delete"],
      writableFieldIds: opts.writableFieldIds ?? [fStatus],
      requiredWritableFieldIds: opts.requiredWritableFieldIds ?? [],
      anonymousWriteAcknowledgedAt:
        opts.anonymousWriteAcknowledgedAt === undefined
          ? opts.accessMode === "authenticated"
            ? null
            : new Date()
          : opts.anonymousWriteAcknowledgedAt,
      createdById: userId,
    },
  });
  return { id: row.id, token: row.token };
}

async function createKey(apiId: string): Promise<{ secret: string }> {
  const { secret, prefix } = generateApiKey();
  await prisma.dataTableApiKey.create({
    data: { apiId, keyHash: hashKey(secret), keyPrefix: prefix, createdById: userId },
  });
  return { secret };
}

beforeEach(async () => {
  await prisma.dataTableApiAccessLog.deleteMany({});
  await prisma.dataTableApiKey.deleteMany({});
  await prisma.dataTableApi.deleteMany({});
  await prisma.baseRecord.deleteMany({});
  await prisma.baseField.deleteMany({});
  await prisma.baseTable.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  userId = (
    await prisma.user.create({ data: { clerkId: "u1", email: "u1@example.com", name: "U1" } })
  ).id;
  const company = await prisma.company.create({ data: { name: "Acme", slug: `acme-${Date.now()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Date.now()}-${Math.random()}`, companyId: company.id },
  });
  wsId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId, role: "OWNER", isActive: true } });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "Tickets", createdById: userId },
  });
  tableId = table.id;

  fStatus = (
    await prisma.baseField.create({ data: { tableId, name: "status", type: "text", position: 0, config: {} } })
  ).id;
  fNote = (
    await prisma.baseField.create({ data: { tableId, name: "note", type: "text", position: 1, config: {} } })
  ).id;
  fSecret = (
    await prisma.baseField.create({
      data: { tableId, name: "internalCost", type: "number", position: 2, config: {} },
    })
  ).id;

  inScopeId = (
    await prisma.baseRecord.create({
      data: {
        tableId,
        values: { [fStatus]: "open", [fNote]: "keep-me", [fSecret]: 42 },
        createdById: userId,
      },
    })
  ).id;

  outOfScopeId = (
    await prisma.baseRecord.create({
      data: {
        tableId,
        values: { [fStatus]: "closed", [fNote]: "out", [fSecret]: 99 },
        createdById: userId,
      },
    })
  ).id;
});

describe("PATCH /data-apis/:token/records/:recordId — record scope + field scope", () => {
  it("update in-scope writable field → 200 {data:{id}}; only that field changes", async () => {
    const { token } = await createEndpoint({ writableFieldIds: [fStatus] });
    const app = await buildApp();

    const res = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${inScopeId}`,
      payload: { status: "open-updated" },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { id: string } };
    expect(body.data.id).toBe(inScopeId);

    const row = await prisma.baseRecord.findUnique({ where: { id: inScopeId } });
    expect(row).not.toBeNull();
    const values = (row?.values ?? {}) as Record<string, unknown>;
    expect(values[fStatus]).toBe("open-updated");
    expect(values[fNote]).toBe("keep-me");
    expect(values[fSecret]).toBe(42);
    await app.close();
  });

  it("update including non-writable field (internalCost) → 400, record unchanged", async () => {
    const { token } = await createEndpoint({ writableFieldIds: [fStatus] });
    const app = await buildApp();

    const before = await prisma.baseRecord.findUnique({ where: { id: inScopeId } });
    const beforeValues = JSON.stringify(before?.values);

    const res = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${inScopeId}`,
      payload: { status: "open", internalCost: 9999 },
    });

    expect(res.statusCode).toBe(400);
    const after = await prisma.baseRecord.findUnique({ where: { id: inScopeId } });
    expect(JSON.stringify(after?.values)).toBe(beforeValues);
    await app.close();
  });

  it("PATCH a record outside the rowFilter → 404, unchanged", async () => {
    const { token } = await createEndpoint({ writableFieldIds: [fStatus] });
    const app = await buildApp();

    const before = await prisma.baseRecord.findUnique({ where: { id: outOfScopeId } });
    const beforeValues = JSON.stringify(before?.values);

    const res = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${outOfScopeId}`,
      payload: { status: "hacked" },
    });

    expect(res.statusCode).toBe(404);
    const after = await prisma.baseRecord.findUnique({ where: { id: outOfScopeId } });
    expect(JSON.stringify(after?.values)).toBe(beforeValues);
    expect(after?.deletedAt).toBeNull();
    await app.close();
  });

  it("PATCH a non-existent recordId → 404", async () => {
    const { token } = await createEndpoint({ writableFieldIds: [fStatus] });
    const app = await buildApp();

    const res = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/does-not-exist`,
      payload: { status: "open" },
    });

    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe("DELETE /data-apis/:token/records/:recordId — soft delete + scope", () => {
  it("DELETE an in-scope record → 200 {data:{id,deleted:true}}; soft-deleted", async () => {
    const { token } = await createEndpoint({ writeOperations: ["update", "delete"] });
    const app = await buildApp();

    const res = await app.inject({
      method: "DELETE",
      url: `/data-apis/${token}/records/${inScopeId}`,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { id: string; deleted: boolean } };
    expect(body.data.id).toBe(inScopeId);
    expect(body.data.deleted).toBe(true);

    const row = await prisma.baseRecord.findUnique({ where: { id: inScopeId } });
    expect(row?.deletedAt).not.toBeNull();

    // Gone from exposed reads.
    const read = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records/${inScopeId}`,
    });
    expect(read.statusCode).toBe(404);

    // Restorable via base soft-delete window (deletedAt set, row still present).
    expect(row).not.toBeNull();
    await app.close();
  });

  it("re-DELETE an already-deleted record → 404 idempotent", async () => {
    const { token } = await createEndpoint({ writeOperations: ["delete"] });
    const app = await buildApp();

    const first = await app.inject({
      method: "DELETE",
      url: `/data-apis/${token}/records/${inScopeId}`,
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: "DELETE",
      url: `/data-apis/${token}/records/${inScopeId}`,
    });
    expect(second.statusCode).toBe(404);
    await app.close();
  });

  it("DELETE a record outside the rowFilter → 404, unchanged", async () => {
    const { token } = await createEndpoint({ writeOperations: ["delete"] });
    const app = await buildApp();

    const res = await app.inject({
      method: "DELETE",
      url: `/data-apis/${token}/records/${outOfScopeId}`,
    });

    expect(res.statusCode).toBe(404);
    const row = await prisma.baseRecord.findUnique({ where: { id: outOfScopeId } });
    expect(row?.deletedAt).toBeNull();
    await app.close();
  });
});

describe("PATCH/DELETE — operation gating + write auth", () => {
  it("update on a create-only endpoint → 404", async () => {
    const { token } = await createEndpoint({
      writeOperations: ["create"],
      writableFieldIds: [fStatus],
    });
    const app = await buildApp();

    const res = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${inScopeId}`,
      payload: { status: "open-updated" },
    });

    expect(res.statusCode).toBe(404);
    const row = await prisma.baseRecord.findUnique({ where: { id: inScopeId } });
    const values = (row?.values ?? {}) as Record<string, unknown>;
    expect(values[fStatus]).toBe("open");
    await app.close();
  });

  it("authenticated endpoint, PATCH with no Bearer → 401", async () => {
    const { token } = await createEndpoint({
      accessMode: "authenticated",
      writeOperations: ["update", "delete"],
      writableFieldIds: [fStatus],
    });
    const app = await buildApp();

    const res = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${inScopeId}`,
      payload: { status: "open-updated" },
    });

    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("authenticated endpoint, DELETE with no Bearer → 401", async () => {
    const { token } = await createEndpoint({
      accessMode: "authenticated",
      writeOperations: ["update", "delete"],
    });
    const app = await buildApp();

    const res = await app.inject({
      method: "DELETE",
      url: `/data-apis/${token}/records/${inScopeId}`,
    });

    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("authenticated endpoint, valid key → PATCH 200", async () => {
    const { id, token } = await createEndpoint({
      accessMode: "authenticated",
      writeOperations: ["update"],
      writableFieldIds: [fStatus],
    });
    const { secret } = await createKey(id);
    const app = await buildApp();

    const res = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${inScopeId}`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { status: "open-updated" },
    });

    expect(res.statusCode).toBe(200);
    await app.close();
  });
});
