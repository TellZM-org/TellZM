// User-Managed Data Table APIs — the exposed write path (feature 071).
//
// Security-critical unit: no caller input (payload keys, field names, or
// fabricated ids) can ever write a field outside the endpoint's server-stored
// `writableFieldIds` allowlist (VR-4 / FR-017). Callers send field **names**;
// this service maps them to ids. Operation gating (VR-2) and write auth
// (VR-3) live here / are consulted by the public route before mutation.
//
// Actual persistence reuses base-record `createRecord` / `patchRecord` /
// `deleteRecord` so field-type validation stays in one place (research D1).
// Record scope for update/delete (VR-6) reuses the read path's
// `getExposedRecord` → `compileFilterForCustom` so write reachability matches
// read reachability exactly.

import type { PrismaClient } from "@prisma/client";
import type { BaseField, FieldValue, WriteOperation } from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";
import { fieldFromDb } from "../base/field-types.js";
import * as recordService from "../base/base-record.service.js";
import { makerRefusal } from "../space/maker-right.service.js";
import type { SpaceWrite } from "../space/space-permissions.service.js";
import { verifyBearer } from "./data-table-api-key.service.js";
import {
  getExposedRecord,
  resolveEndpoint,
  type ResolvedEndpoint as ResolvedReadEndpoint,
} from "./data-table-api-read.service.js";
import {
  consumeDailyWriteQuota,
  releaseDailyWriteQuota,
  type QuotaLogger,
  type QuotaRedis,
} from "./daily-write-quota.js";

export type ResolvedWriteEndpoint = ResolvedReadEndpoint & {
  name: string;
  createdById: string;
  writeOperations: string[];
  writableFieldIds: string[];
  requiredWritableFieldIds: string[];
  anonymousWriteAcknowledgedAt: Date | null;
  /** Null = unlimited daily CREATE quota. */
  dailyWriteQuota: number | null;
};

async function loadLiveFields(prisma: PrismaClient, tableId: string): Promise<BaseField[]> {
  const rows = await prisma.baseField.findMany({ where: { tableId, deletedAt: null } });
  return rows.map(fieldFromDb);
}

/**
 * Resolve `token` for a write of `op`. Reuses 069 reachability
 * (`resolveEndpoint`), then requires `op ∈ writeOperations` (VR-2).
 * Returns null when the endpoint is unreachable or the operation is off —
 * the route turns that into a bare 404 (no info leak).
 */
export async function resolveWriteEndpoint(
  prisma: PrismaClient,
  token: string,
  op: WriteOperation,
): Promise<ResolvedWriteEndpoint | null> {
  const reachable = await resolveEndpoint(prisma, token);
  if (!reachable) return null;

  const row = await prisma.dataTableApi.findFirst({
    where: { id: reachable.id, deletedAt: null },
    select: {
      name: true,
      createdById: true,
      writeOperations: true,
      writableFieldIds: true,
      requiredWritableFieldIds: true,
      anonymousWriteAcknowledgedAt: true,
      dailyWriteQuota: true,
    },
  });
  if (!row) return null;
  if (!row.writeOperations.includes(op)) return null;

  return {
    ...reachable,
    name: row.name,
    createdById: row.createdById,
    writeOperations: row.writeOperations,
    writableFieldIds: row.writableFieldIds,
    requiredWritableFieldIds: row.requiredWritableFieldIds,
    anonymousWriteAcknowledgedAt: row.anonymousWriteAcknowledgedAt,
    dailyWriteQuota: row.dailyWriteQuota,
  };
}

/**
 * Map caller field **names** → field ids using live BaseFields. Any body key
 * that is not the name of a field in `writableFieldIds` ⇒ VALIDATION_ERROR
 * for the whole request (VR-4 / FR-017). Callers never send field ids.
 */
export function parseWritablePayload(
  endpoint: Pick<ResolvedWriteEndpoint, "writableFieldIds">,
  fields: BaseField[],
  body: unknown,
): ServiceResult<Record<string, FieldValue>> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { error: "VALIDATION_ERROR", message: "Body must be a JSON object of field values" };
  }

  const raw = body as Record<string, unknown>;
  const keys = Object.keys(raw);
  if (keys.length === 0) {
    return { error: "VALIDATION_ERROR", message: "Body must include at least one writable field" };
  }

  const writableIds = new Set(endpoint.writableFieldIds);
  const writableByName = new Map<string, BaseField>();
  for (const field of fields) {
    if (writableIds.has(field.id)) {
      writableByName.set(field.name, field);
    }
  }

  const values: Record<string, FieldValue> = {};
  for (const key of keys) {
    const field = writableByName.get(key);
    if (!field) {
      return {
        error: "VALIDATION_ERROR",
        message: `Field "${key}" is not writable on this endpoint`,
      };
    }
    values[field.id] = raw[key] as FieldValue;
  }

  return { data: values };
}

export type WriteAuthResult =
  | { ok: true; keyId: string | null }
  | { ok: false; status: 401; code: string; message: string };

/**
 * Write auth (VR-3 / D4):
 * - authenticated ⇒ require a valid Bearer via verifyBearer
 * - public ⇒ refuse unless anonymousWriteAcknowledgedAt is set; else allow anonymous
 */
export async function verifyWriteAuth(
  prisma: PrismaClient,
  endpoint: Pick<ResolvedWriteEndpoint, "id" | "accessMode" | "anonymousWriteAcknowledgedAt">,
  request: { headers: Record<string, string | string[] | undefined> },
): Promise<WriteAuthResult> {
  if (endpoint.accessMode === "authenticated") {
    const authHeader = request.headers["authorization"];
    const headerValue = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    const presented = headerValue?.startsWith("Bearer ")
      ? headerValue.slice("Bearer ".length).trim()
      : "";
    if (!presented) {
      return { ok: false, status: 401, code: "UNAUTHORIZED", message: "Missing bearer API key" };
    }
    const verified = await verifyBearer(prisma, endpoint.id, presented);
    if (!verified) {
      return {
        ok: false,
        status: 401,
        code: "UNAUTHORIZED",
        message: "Invalid or revoked API key",
      };
    }
    return { ok: true, keyId: verified.keyId };
  }

  if (endpoint.anonymousWriteAcknowledgedAt == null) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      message: "Anonymous writes are not enabled on this endpoint",
    };
  }

  return { ok: true, keyId: null };
}

/**
 * A table of a space is written with the present role of the endpoint's maker (spec 088). The caller outside learns
 * neither the space nor the person; the maker and the admins see the reason as `stopped`.
 */
async function writeRefused(prisma: PrismaClient, endpoint: ResolvedWriteEndpoint, write: SpaceWrite): Promise<ServiceResult<never> | null> {
  const refusal = await makerRefusal(prisma, { tableId: endpoint.tableId, makerId: endpoint.createdById, write });
  return refusal && { error: "FORBIDDEN", message: "This API is not allowed to make this change." };
}

/**
 * Create a record via an exposed write endpoint (US1).
 * parseWritablePayload (VR-4) → required fields (VR-5) → base-record createRecord
 * with data_api origin marker (D5).
 */
/**
 * Best-effort write usage recording (US4 / T020): bumps `writeCount` /
 * `lastWriteAt` and appends a `DataTableApiAccessLog` row. Mirrors 070
 * `recordUsage` — two independent try/catch blocks so a telemetry failure
 * never turns a successful write into an error.
 */
export type WriteUsageContext = {
  apiId: string;
  operation: WriteOperation;
  outcome: "ok" | "denied" | "not_found";
  keyId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  recordId?: string | null;
};

export async function recordWriteUsage(
  prisma: PrismaClient,
  ctx: WriteUsageContext,
): Promise<void> {
  try {
    await prisma.dataTableApi.update({
      where: { id: ctx.apiId },
      data: { writeCount: { increment: 1 }, lastWriteAt: new Date() },
    });
  } catch {
    // best-effort — never break the write path
  }

  try {
    await prisma.dataTableApiAccessLog.create({
      data: {
        apiId: ctx.apiId,
        outcome: ctx.outcome,
        operation: ctx.operation,
        keyId: ctx.keyId ?? null,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        recordId: ctx.recordId ?? null,
      },
    });
  } catch {
    // best-effort — never break the write path
  }
}

/**
 * Counter-safe denial log (071 P1): inserts a DataTableApiAccessLog row for
 * a refused write without touching writeCount / lastWriteAt. Call only when
 * a real `apiId` is known — bogus-token probes have nothing to attach to and
 * must not amplify into log flood. Best-effort; never throws into the response.
 */
export type WriteDenialContext = {
  apiId: string;
  operation: WriteOperation;
  outcome: "denied" | "not_found";
  keyId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  recordId?: string | null;
};

export async function logWriteDenial(
  prisma: PrismaClient,
  ctx: WriteDenialContext,
): Promise<void> {
  try {
    await prisma.dataTableApiAccessLog.create({
      data: {
        apiId: ctx.apiId,
        outcome: ctx.outcome,
        operation: ctx.operation,
        keyId: ctx.keyId ?? null,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        recordId: ctx.recordId ?? null,
      },
    });
  } catch {
    // best-effort — never break the denial response
  }
}

/**
 * Resolve a token to an apiId for denial logging only. Returns null for
 * unknown/bogus tokens so callers can skip logging (rate-cap / anti-flood).
 * Does not apply reachability gates — a disabled endpoint still has an id.
 */
export async function lookupApiIdByToken(
  prisma: PrismaClient,
  token: string,
): Promise<string | null> {
  const row = await prisma.dataTableApi.findFirst({
    where: { token, deletedAt: null },
    select: { id: true },
  });
  return row?.id ?? null;
}

export async function createExposedRecord(
  prisma: PrismaClient,
  endpoint: ResolvedWriteEndpoint,
  body: unknown,
  usage?: Pick<WriteUsageContext, "keyId" | "ip" | "userAgent">,
  redis?: QuotaRedis,
  log?: QuotaLogger,
): Promise<ServiceResult<{ id: string }>> {
  const fields = await loadLiveFields(prisma, endpoint.tableId);
  const parsed = parseWritablePayload(endpoint, fields, body);
  if ("error" in parsed) return parsed;

  const requiredMissing = endpoint.requiredWritableFieldIds.filter(
    (fieldId) => !(fieldId in parsed.data) || parsed.data[fieldId] === undefined || parsed.data[fieldId] === null,
  );
  if (requiredMissing.length > 0) {
    const names = requiredMissing.map((id) => fields.find((f) => f.id === id)?.name ?? id);
    return {
      error: "VALIDATION_ERROR",
      message: `Missing required field(s): ${names.join(", ")}`,
    };
  }

  const refused = await writeRefused(prisma, endpoint, { kind: "contribute" });
  if (refused) return refused;

  // CREATE-only daily quota — consume after validation so invalid bodies
  // never burn budget. Fail-open when redis is absent (test harness without
  // a limiter) or when Redis errors inside consumeDailyWriteQuota.
  let quotaConsumed = false;
  if (redis && endpoint.dailyWriteQuota != null) {
    const quota = await consumeDailyWriteQuota(
      redis,
      endpoint.id,
      endpoint.dailyWriteQuota,
      log,
    );
    if ("error" in quota) return quota;
    quotaConsumed = true;
  }

  const created = await recordService.createRecord(prisma, {
    tableId: endpoint.tableId,
    values: parsed.data,
    createdById: endpoint.createdById,
    sourceRef: {
      type: "data_api",
      entityId: endpoint.id,
      entityName: endpoint.name,
    },
  });

  if ("error" in created) {
    if (quotaConsumed && redis) {
      await releaseDailyWriteQuota(redis, endpoint.id, endpoint.dailyWriteQuota);
    }
    // Surface base-record type / unknown-field failures as VALIDATION_ERROR (400).
    const validationCodes = new Set([
      "VALIDATION_ERROR",
      "TYPE_MISMATCH",
      "UNKNOWN_FIELD",
      "FIELD_NOT_IN_CONTENT_TYPE",
      "PAYLOAD_TOO_LARGE",
    ]);
    if (validationCodes.has(created.error)) {
      return { error: "VALIDATION_ERROR", message: created.message };
    }
    return created;
  }

  await recordWriteUsage(prisma, {
    apiId: endpoint.id,
    operation: "create",
    outcome: "ok",
    keyId: usage?.keyId,
    ip: usage?.ip,
    userAgent: usage?.userAgent,
    recordId: created.data.id,
  });

  return { data: { id: created.data.id } };
}

/**
 * VR-6: a record is reachable for update/delete only when the read path would
 * also serve it — same table, not soft-deleted, and satisfying `rowFilter`.
 * Reuses `getExposedRecord` (which compiles via `compileFilterForCustom`) so
 * out-of-scope and missing ids are indistinguishable (both → null → 404).
 */
export async function resolveInScopeRecord(
  prisma: PrismaClient,
  endpoint: ResolvedWriteEndpoint,
  recordId: string,
): Promise<{ id: string } | null> {
  const exposed = await getExposedRecord(prisma, endpoint, recordId);
  if (!exposed) return null;
  return { id: recordId };
}

const WRITE_VALIDATION_CODES = new Set([
  "VALIDATION_ERROR",
  "TYPE_MISMATCH",
  "UNKNOWN_FIELD",
  "FIELD_NOT_IN_CONTENT_TYPE",
  "PAYLOAD_TOO_LARGE",
]);

/**
 * Update an in-scope record via an exposed write endpoint (US3).
 * resolveInScopeRecord (VR-6) → parseWritablePayload (VR-4) → patchRecord.
 */
export async function updateExposedRecord(
  prisma: PrismaClient,
  endpoint: ResolvedWriteEndpoint,
  recordId: string,
  body: unknown,
  usage?: Pick<WriteUsageContext, "keyId" | "ip" | "userAgent">,
): Promise<ServiceResult<{ id: string }>> {
  const inScope = await resolveInScopeRecord(prisma, endpoint, recordId);
  if (!inScope) {
    return { error: "NOT_FOUND", message: "Record not found" };
  }
  const refused = await writeRefused(prisma, endpoint, { kind: "edit", entryIds: [recordId] });
  if (refused) return refused;

  const fields = await loadLiveFields(prisma, endpoint.tableId);
  const parsed = parseWritablePayload(endpoint, fields, body);
  if ("error" in parsed) return parsed;

  const patched = await recordService.patchRecord(prisma, recordId, parsed.data);
  if ("error" in patched) {
    if (WRITE_VALIDATION_CODES.has(patched.error)) {
      return { error: "VALIDATION_ERROR", message: patched.message };
    }
    if (patched.error === "NOT_FOUND") {
      return { error: "NOT_FOUND", message: "Record not found" };
    }
    return patched;
  }

  await recordWriteUsage(prisma, {
    apiId: endpoint.id,
    operation: "update",
    outcome: "ok",
    keyId: usage?.keyId,
    ip: usage?.ip,
    userAgent: usage?.userAgent,
    recordId,
  });

  return { data: { id: recordId } };
}

/**
 * Soft-delete an in-scope record via an exposed write endpoint (US3 / VR-8).
 * Already-deleted or out-of-scope ⇒ NOT_FOUND idempotently (resolveInScopeRecord
 * excludes `deletedAt != null`).
 */
export async function deleteExposedRecord(
  prisma: PrismaClient,
  endpoint: ResolvedWriteEndpoint,
  recordId: string,
  usage?: Pick<WriteUsageContext, "keyId" | "ip" | "userAgent">,
): Promise<ServiceResult<{ id: string; deleted: true }>> {
  const inScope = await resolveInScopeRecord(prisma, endpoint, recordId);
  if (!inScope) {
    return { error: "NOT_FOUND", message: "Record not found" };
  }
  const refused = await writeRefused(prisma, endpoint, { kind: "delete", entryIds: [recordId] });
  if (refused) return refused;

  const deleted = await recordService.deleteRecord(prisma, recordId);
  if ("error" in deleted) {
    if (deleted.error === "NOT_FOUND") {
      return { error: "NOT_FOUND", message: "Record not found" };
    }
    return deleted;
  }

  await recordWriteUsage(prisma, {
    apiId: endpoint.id,
    operation: "delete",
    outcome: "ok",
    keyId: usage?.keyId,
    ip: usage?.ip,
    userAgent: usage?.userAgent,
    recordId,
  });

  return { data: { id: recordId, deleted: true } };
}
