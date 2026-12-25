import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { openTableIds } from "../services/base/table-access.js";
import * as recordService from "../services/base/base-record.service.js";
import * as queryEngine from "../services/base/query-engine.js";
import { emitEvent } from "../services/outbound-events/event-bus.js";
import type { FieldValue, FilterTree, SortSpec, SystemTableKey } from "@axon/shared-types";
import { requireRecordAccess } from "../lib/require-record-access.js";

const CreateRecordSchema = z.object({
  values: z.record(z.string(), z.unknown()),
});

const PatchRecordSchema = z.object({
  values: z.record(z.string(), z.unknown()),
});

const BulkSchema = z.object({
  sourceKind: z.literal("custom"),
  sourceId: z.string().min(1),
  meta: z.object({ autoCreateSelectOptions: z.boolean().optional() }).optional(),
  operations: z
    .array(
      z.discriminatedUnion("op", [
        z.object({ op: z.literal("create"), values: z.record(z.string(), z.unknown()) }),
        z.object({
          op: z.literal("update"),
          id: z.string().min(1),
          values: z.record(z.string(), z.unknown()),
        }),
        z.object({ op: z.literal("delete"), id: z.string().min(1) }),
      ]),
    )
    .min(1)
    .max(500),
});

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "UNKNOWN_FIELD") return 400;
  if (code === "TYPE_MISMATCH") return 400;
  if (code === "FIELD_NOT_IN_CONTENT_TYPE") return 400;
  // Validation, not a server fault — an unmapped code would fall through to 500.
  if (code === "REQUIRED_FIELD_MISSING") return 400;
  if (code === "CONTENT_TYPE_NOT_IN_SPACE") return 400;
  if (code === "PAYLOAD_TOO_LARGE") return 400;
  if (code === "UNKNOWN_SOURCE") return 404;
  if (code === "EXPIRED") return 410;
  return 400;
}

function parseJsonQuery<T>(raw: string | undefined): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(decodeURIComponent(raw)) as T;
  } catch {
    return undefined;
  }
}

export default async function baseRecordsRoute(fastify: FastifyInstance) {
  // GET /base-records?sourceKind=custom|system&sourceId=...&workspaceId=...&filter=...&sort=...&cursor=...&limit=...
  fastify.get<{
    Querystring: {
      sourceKind?: string;
      sourceId?: string;
      workspaceId?: string;
      filter?: string;
      sort?: string;
      cursor?: string;
      limit?: string;
    };
  }>(
    "/base-records",
    { preHandler: [requireRecordAccess("querySourceId")] },
    async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const { sourceKind, sourceId } = request.query;
    if ((sourceKind !== "custom" && sourceKind !== "system") || !sourceId)
      return reply
        .status(400)
        .send(error("VALIDATION", "sourceKind must be custom or system, sourceId required"));
    if (sourceKind === "system" && !request.query.workspaceId)
      return reply
        .status(400)
        .send(error("VALIDATION", "workspaceId required for system source"));

    const source =
      sourceKind === "custom"
        ? ({ kind: "custom" as const, id: sourceId })
        : ({ kind: "system" as const, id: sourceId as SystemTableKey });

    const filter = parseJsonQuery<FilterTree>(request.query.filter);
    const sort = parseJsonQuery<SortSpec>(request.query.sort);
    const limit = request.query.limit ? Number.parseInt(request.query.limit, 10) : 100;

    const result = await queryEngine.queryRecords(fastify.prisma, source, {
      userId: request.user.id,
      workspaceId: request.query.workspaceId ?? "",
      filter,
      sort,
      cursor: request.query.cursor,
      limit,
    });
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // Shorthand for system sources: GET /system-tables/:systemKey/records
  fastify.get<{
    Params: { systemKey: string };
    Querystring: {
      workspaceId?: string;
      filter?: string;
      sort?: string;
      cursor?: string;
      limit?: string;
    };
  }>("/system-tables/:systemKey/records", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (!request.query.workspaceId)
      return reply.status(400).send(error("VALIDATION", "workspaceId required"));
    const adapter = queryEngine.getSystemAdapter(request.params.systemKey);
    if (!adapter)
      return reply
        .status(404)
        .send(error("UNKNOWN_SOURCE", `Unknown system source: ${request.params.systemKey}`));

    const filter = parseJsonQuery<FilterTree>(request.query.filter);
    const sort = parseJsonQuery<SortSpec>(request.query.sort);
    const limit = request.query.limit ? Number.parseInt(request.query.limit, 10) : 100;

    const result = await queryEngine.queryRecords(
      fastify.prisma,
      { kind: "system", id: request.params.systemKey as SystemTableKey },
      {
        userId: request.user.id,
        workspaceId: request.query.workspaceId,
        filter,
        sort,
        cursor: request.query.cursor,
        limit,
      },
    );
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    // Also surface the adapter's projected schema so the client can render without a second fetch
    return reply.send(
      success({
        ...result.data,
        fields: adapter.getFields(),
      }),
    );
  });

  fastify.get<{
    Params: { tableId: string };
    Querystring: { filter?: string; sort?: string; cursor?: string; limit?: string };
  }>(
    "/base-tables/:tableId/records",
    { preHandler: [requireRecordAccess("tableId")] },
    async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const filter = parseJsonQuery<FilterTree>(request.query.filter);
    const sort = parseJsonQuery<SortSpec>(request.query.sort);
    const limit = request.query.limit ? Number.parseInt(request.query.limit, 10) : 100;
    const result = await recordService.listRecords(
      fastify.prisma,
      { kind: "custom", id: request.params.tableId },
      { filter, sort, cursor: request.query.cursor, limit },
    );
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.get<{ Params: { recordId: string } }>(
    "/base-records/:recordId",
    { preHandler: [requireRecordAccess("recordId")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await recordService.getRecord(fastify.prisma, request.params.recordId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /base-records/:recordId/inverse-links — list records that link TO this one via a relation field on another table
  fastify.get<{
    Params: { recordId: string };
    Querystring: { fromFieldId?: string; limit?: string };
  }>("/base-records/:recordId/inverse-links", { preHandler: [requireRecordAccess("recordId")] }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const record = await fastify.prisma.baseRecord.findFirst({
      where: { id: request.params.recordId, deletedAt: null },
      select: { tableId: true },
    });
    if (!record) return reply.status(404).send(error("NOT_FOUND", "Record not found"));
    const result = await recordService.listInverseLinks(fastify.prisma, {
      targetRecordId: request.params.recordId,
      targetTableId: record.tableId,
      viewerId: request.user.id,
      fromFieldId: request.query.fromFieldId,
      limit: request.query.limit ? Number.parseInt(request.query.limit, 10) : 50,
    });
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // POST /base-records/:recordId/links — create a link
  fastify.post<{ Params: { recordId: string } }>(
    "/base-records/:recordId/links",
    { preHandler: [requireRecordAccess("recordId", { minRole: "MEMBER", write: "contribute" })] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { fieldId: string; targetRecordId: string; metadata?: Record<string, unknown> };
      if (!body?.fieldId || !body?.targetRecordId) return reply.status(400).send(error("BAD_REQUEST", "fieldId and targetRecordId are required"));

      // Verify both records exist AND live in the same workspace. The route guard
      // vetted the SOURCE only; the target (and field) come from the body, and the
      // list endpoint echoes `targetRecord.values` — so an unchecked target would
      // let a caller read any record in any workspace through a link of their own.
      const recordScope = { id: true, table: { select: { workspaceId: true } } } as const;
      const [source, target] = await Promise.all([
        fastify.prisma.baseRecord.findFirst({ where: { id: request.params.recordId, deletedAt: null }, select: recordScope }),
        fastify.prisma.baseRecord.findFirst({ where: { id: body.targetRecordId, deletedAt: null }, select: recordScope }),
      ]);
      const workspaceId = source?.table.workspaceId;
      if (!source || !target || !workspaceId || target.table.workspaceId !== workspaceId) {
        return reply.status(404).send(error("NOT_FOUND", "Record not found"));
      }
      // The field is echoed back by the list endpoint too (its name) — it must be
      // one of this workspace's.
      const field = await fastify.prisma.baseField.findFirst({
        where: { id: body.fieldId, table: { workspaceId } },
        select: { id: true },
      });
      if (!field) return reply.status(404).send(error("NOT_FOUND", "Field not found"));

      const link = await fastify.prisma.baseRecordLink.create({
        data: {
          fieldId: body.fieldId,
          sourceRecordId: request.params.recordId,
          targetRecordId: body.targetRecordId,
          ...(body.metadata ? { metadata: body.metadata as object } : {}),
        },
      });
      return reply.status(201).send(success(link));
    },
  );

  // GET /base-records/:recordId/links — list all links (both directions)
  fastify.get<{ Params: { recordId: string }; Querystring: { fieldId?: string } }>(
    "/base-records/:recordId/links",
    { preHandler: [requireRecordAccess("recordId")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const fieldFilter = request.query.fieldId ? { fieldId: request.query.fieldId } : {};

      const [outgoing, incoming] = await Promise.all([
        fastify.prisma.baseRecordLink.findMany({
          where: { sourceRecordId: request.params.recordId, ...fieldFilter },
          include: { targetRecord: { select: { id: true, values: true, tableId: true } }, field: { select: { id: true, name: true } } },
        }),
        fastify.prisma.baseRecordLink.findMany({
          where: { targetRecordId: request.params.recordId, ...fieldFilter },
          include: { sourceRecord: { select: { id: true, values: true, tableId: true } }, field: { select: { id: true, name: true } } },
        }),
      ]);

      // The other end can stand in a table that is closed to the reader.
      const open = await openTableIds(fastify.prisma, request.user.id, [
        ...outgoing.map((link) => link.targetRecord.tableId),
        ...incoming.map((link) => link.sourceRecord.tableId),
      ]);
      return reply.send(success({
        outgoing: outgoing.filter((link) => open.has(link.targetRecord.tableId)),
        incoming: incoming.filter((link) => open.has(link.sourceRecord.tableId)),
      }));
    },
  );

  // DELETE /base-records/:recordId/links/:linkId — remove a link
  fastify.delete<{ Params: { recordId: string; linkId: string } }>(
    "/base-records/:recordId/links/:linkId",
    { preHandler: [requireRecordAccess("recordId", { minRole: "MEMBER", write: "contribute" })] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const link = await fastify.prisma.baseRecordLink.findUnique({ where: { id: request.params.linkId } });
      if (!link || (link.sourceRecordId !== request.params.recordId && link.targetRecordId !== request.params.recordId)) {
        return reply.status(404).send(error("NOT_FOUND", "Link not found"));
      }
      await fastify.prisma.baseRecordLink.delete({ where: { id: request.params.linkId } });
      return reply.send(success({ deleted: true }));
    },
  );

  fastify.post<{ Params: { tableId: string } }>(
    "/base-tables/:tableId/records",
    { preHandler: [requireRecordAccess("tableId", { minRole: "MEMBER", write: "contribute" })] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateRecordSchema, request.body);
      const result = await recordService.createRecord(fastify.prisma, {
        tableId: request.params.tableId,
        values: data.values as Record<string, FieldValue>,
        createdById: request.user.id,
      });
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      const table = await fastify.prisma.baseTable.findUnique({
        where: { id: request.params.tableId },
        select: { workspaceId: true },
      });
      if (table) {
        fastify.socketService?.emitToWorkspace(table.workspaceId, "base:record_upserted", {
          workspaceId: table.workspaceId,
          tableId: request.params.tableId,
          recordId: result.data.id,
        });
        fireAndForget(emitEvent(fastify.prisma, table.workspaceId, "record.upserted", {
          tableId: request.params.tableId,
          recordId: (result.data as { id?: string }).id ?? null,
          action: "created",
          record: result.data,
        }), "base-records:record-upserted-event");
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { recordId: string } }>(
    "/base-records/:recordId",
    { preHandler: [requireRecordAccess("recordId", { minRole: "MEMBER", write: "edit" })] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(PatchRecordSchema, request.body);
      const result = await recordService.patchRecord(
        fastify.prisma,
        request.params.recordId,
        data.values as Record<string, FieldValue>,
        { actorId: request.user.id },
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      const table = await fastify.prisma.baseTable.findUnique({
        where: { id: result.data.sourceRef.kind === "custom" ? result.data.sourceRef.id : "" },
        select: { workspaceId: true },
      });
      if (table) {
        fastify.socketService?.emitToWorkspace(table.workspaceId, "base:record_upserted", {
          workspaceId: table.workspaceId,
          tableId: (result.data.sourceRef as { id: string }).id,
          recordId: result.data.id,
        });
        fireAndForget(emitEvent(fastify.prisma, table.workspaceId, "record.upserted", {
          tableId: (result.data.sourceRef as { id: string }).id,
          recordId: (result.data as { id?: string }).id ?? null,
          action: "updated",
          record: result.data,
        }), "base-records:record-upserted-event");
      }
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { recordId: string } }>(
    "/base-records/:recordId",
    { preHandler: [requireRecordAccess("recordId", { minRole: "MEMBER", write: "delete" })] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await recordService.deleteRecord(fastify.prisma, request.params.recordId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      const table = await fastify.prisma.baseTable.findUnique({
        where: { id: result.data.tableId },
        select: { workspaceId: true },
      });
      if (table) {
        fastify.socketService?.emitToWorkspace(table.workspaceId, "base:record_deleted", {
          workspaceId: table.workspaceId,
          tableId: result.data.tableId,
          recordId: result.data.recordId,
        });
      }
      return reply.status(204).send();
    },
  );

  fastify.post<{ Params: { recordId: string } }>(
    "/base-records/:recordId/restore",
    { preHandler: [requireRecordAccess("recordId", { minRole: "MEMBER", write: "delete" })] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await recordService.restoreRecord(fastify.prisma, request.params.recordId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // 058 US 12 — per-record activity feed.
  fastify.get<{
    Params: { workspaceId: string; recordId: string };
    Querystring: { limit?: string; cursor?: string };
  }>(
    "/workspaces/:workspaceId/base-records/:recordId/activity",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { listActivity } = await import("../services/base/base-record-activity.service.js");
      const result = await listActivity(
        fastify.prisma,
        request.params.recordId,
        request.params.workspaceId,
        request.user.id,
        {
          limit: request.query.limit ? Number(request.query.limit) : undefined,
          cursor: request.query.cursor,
        },
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post(
    "/base-records/bulk",
    { preHandler: [requireRecordAccess("bodyTableId", { minRole: "MEMBER", write: "bulk" })] },
    async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(BulkSchema, request.body);
    // 058 US 9 / FR-024 — defence-in-depth: refuse bulk requests with > 10,000 ops.
    if (data.operations.length > 10_000) {
      return reply.status(400).send(
        error("ROW_LIMIT", `Bulk operation exceeds the 10,000-row limit (got ${data.operations.length}). Split your import.`),
      );
    }
    // 058 US 12 — when the X-Source header marks the call as a CSV import,
    // each created record gets the `record.bulk_imported` verb instead of
    // `record.created` for clarity in the activity feed.
    const sourceHeader = (request.headers["x-source"] as string | undefined) ?? "";
    const source: "csv_import" | "manual" = sourceHeader === "csv_import" ? "csv_import" : "manual";
    const result = await recordService.bulkOperate(
      fastify.prisma,
      data.sourceId,
      request.user.id,
      data.operations as Parameters<typeof recordService.bulkOperate>[3],
      {
        source,
        ...(data.meta?.autoCreateSelectOptions ? { autoCreateSelectOptions: true } : {}),
      },
    );
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // System tables — always 403 SYSTEM_READ_ONLY on write paths (FR-011)
  const systemReadOnly = async (_req: unknown, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) =>
    reply.status(403).send(
      error("SYSTEM_READ_ONLY", "System tables are read-only. Edit via the canonical UI.", {
        canonicalPath: null,
      }),
    );
  fastify.post("/system-tables/:systemKey/records", systemReadOnly);
  fastify.patch("/system-tables/:systemKey/records/:recordId", systemReadOnly);
  fastify.delete("/system-tables/:systemKey/records/:recordId", systemReadOnly);
}
