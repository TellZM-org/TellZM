// User-Managed Data Table APIs — service (feature 069).
//
// This module owns the DataTableApi / DataTableApiKey / DataTableApiAccessLog
// domain: CRUD for the API endpoint configs, credential lifecycle, and the
// exposed-route read path. US1 (this unit) ships create + get, gated on the
// same base-table access rule the record routes already enforce (VR-1), plus
// server-side field validation (VR-2) and the public-acknowledgement rule
// (VR-3).

import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import type {
  CreateDataTableApiInput,
  UpdateDataTableApiInput,
  DataTableApiDTO,
  DataTableApiSummary,
  DataTableApiUsage,
  RowFilter,
} from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";
import { generateToken } from "./keygen.js";
import { isAdministrator } from "../administrators.js";
import { normalizeAllowlistIps } from "./data-table-api-access.helper.js";
import { invalidateEndpointRateConfig } from "./data-table-api-rate-config-cache.js";
import { assertCapability } from "../../edition/entitlements.js";
import { apiPublicUrl } from "../../lib/public-urls.js";
import { tableOpens } from "../base/table-access.js";
import { GUEST_REFUSED, mayChangeWorkspace } from "../../lib/workspace-guard.js";
import { stoppedMakers, type Stopped } from "../space/maker-right.service.js";
import { spaceWriteRefusal } from "../space/space-permissions.service.js";

/**
 * Reference field types that must never appear in `writableFieldIds`.
 * Writing them via the public API would allow cross-table side-writes
 * (relation inverse sync) or unvalidated reference ids (attachment / user).
 * `exposedFieldIds` (read) are unrestricted — this is writable-only.
 */
const BLOCKED_WRITABLE_FIELD_TYPES = new Set(["relation", "attachment", "user"]);

type FieldIdNameType = { id: string; name: string; type: string };

function rejectBlockedWritableFields(
  writableFieldIds: string[],
  fields: FieldIdNameType[],
): ServiceResult<never> | null {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const blocked = writableFieldIds
    .map((id) => byId.get(id))
    .filter((f): f is FieldIdNameType => f != null && BLOCKED_WRITABLE_FIELD_TYPES.has(f.type));
  if (blocked.length === 0) return null;
  const detail = blocked
    .map((f) => `field '${f.name}' (type: ${f.type}) cannot be made writable via the API`)
    .join("; ");
  return { error: "VALIDATION_ERROR", message: detail };
}

// The exposed read route this endpoint resolves to — kept in one place so the
// management API's `endpointUrl` and the actual route
// (data-table-api-public.route.ts) can never drift apart.
const READ_PATH_PREFIX = "/data-apis";

function apiPublicBaseUrl(): string {
  return apiPublicUrl();
}

function endpointUrlFor(token: string): string {
  return `${apiPublicBaseUrl()}${READ_PATH_PREFIX}/${token}/records`;
}

/**
 * Whether `userId` may access `tableId`: the one rule for data tables
 * (`services/base/table-access.ts`), as on the record routes.
 */
export async function canAccessTable(
  prisma: PrismaClient,
  userId: string,
  tableId: string,
): Promise<boolean> {
  return tableOpens(prisma, userId, tableId);
}

/**
 * VR-6 (governance): only the endpoint's creator, while they are a member and
 * no guest (spec 086 FR-015), or an administrator of the workspace may
 * edit/disable/delete it or manage its keys.
 */
export async function canManageDataTableApi(
  prisma: PrismaClient,
  userId: string,
  row: { createdById: string; workspaceId: string },
): Promise<boolean> {
  if (row.createdById === userId && (await mayChangeWorkspace(prisma, row.workspaceId, userId))) return true;
  return isAdministrator(prisma, { workspaceId: row.workspaceId, userId });
}

/**
 * Minor-2 (review): validate that every `rowFilter` leaf's `fieldId` belongs
 * to `validFieldIds` at write time, mirroring the `exposedFieldIds` check
 * just above it. Without this, a creator's typo in a `rowFilter` fieldId
 * fails silently at read time — `extractRowFilterLeaves` in the read service
 * treats an unrecognised leaf as simply not matching anything (fails closed,
 * per its own doc comment), which is safe but surfaces as "this endpoint
 * returns nothing" with no indication why. Surfacing it here instead lets
 * the creator fix the mistake immediately.
 *
 * `rowFilter` is already `RowFilter | undefined` by the time it reaches a
 * service function — `RowFilterSchema` (shared-types) parses the request
 * body first, so there's no untyped/malformed shape to guard against here;
 * an absent filter is simply skipped.
 */
function invalidRowFilterFieldIds(
  rowFilter: RowFilter | undefined,
  validFieldIds: Set<string>,
): string[] {
  if (!rowFilter) return [];
  const invalid = rowFilter.children
    .map((leaf) => leaf.fieldId)
    .filter((fieldId) => !validFieldIds.has(fieldId));
  return [...new Set(invalid)];
}

const CREATED_BY_SELECT = { select: { id: true, name: true } } as const;

// The exact shape the create/get queries return (row + hydrated creator), so
// toDTO takes the real Prisma payload type — no casts.
type DataTableApiRow = Prisma.DataTableApiGetPayload<{
  include: { createdBy: typeof CREATED_BY_SELECT };
}>;

/** Which of these endpoints write for a maker who may not write into the space any more (spec 088). */
async function stoppedOf(prisma: PrismaClient, rows: readonly DataTableApiRow[]): Promise<(row: DataTableApiRow) => Stopped | null> {
  const writing = rows.filter((row) => row.writeOperations.length > 0);
  const stopped = await stoppedMakers(prisma, writing.map((row) => ({ id: row.id, tableId: row.tableId, makerId: row.createdById })));
  const byId = new Map([...stopped].map(([{ id }, answer]) => [id, answer]));
  return (row) => byId.get(row.id) ?? null;
}

async function dtoOf(prisma: PrismaClient, row: DataTableApiRow): Promise<DataTableApiDTO> {
  return toDTO(row, (await stoppedOf(prisma, [row]))(row));
}

/** An endpoint that writes needs a maker who may write into the space of its table. */
async function writeRefusal(prisma: PrismaClient, userId: string, tableId: string): Promise<ServiceResult<never> | null> {
  const message = await spaceWriteRefusal(prisma, tableId, userId, { kind: "contribute" });
  return message === null ? null : { error: "FORBIDDEN", message };
}

function toDTO(row: DataTableApiRow, stopped: Stopped | null): DataTableApiDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    tableId: row.tableId,
    name: row.name,
    description: row.description,
    token: row.token,
    endpointUrl: endpointUrlFor(row.token),
    accessMode: row.accessMode as DataTableApiDTO["accessMode"],
    exposedFieldIds: row.exposedFieldIds,
    queryableFieldIds: row.queryableFieldIds,
    rowFilter: row.rowFilter ?? undefined,
    status: row.status as DataTableApiDTO["status"],
    disabledReason: row.disabledReason,
    publicAcknowledged: row.publicAcknowledgedAt != null,
    maxPageSize: row.maxPageSize,
    requestCount: row.requestCount,
    lastAccessedAt: row.lastAccessedAt?.toISOString() ?? null,
    writeOperations: row.writeOperations,
    writableFieldIds: row.writableFieldIds,
    requiredWritableFieldIds: row.requiredWritableFieldIds,
    anonymousWriteAcknowledged: row.anonymousWriteAcknowledgedAt != null,
    dailyWriteQuota: row.dailyWriteQuota,
    writeCount: row.writeCount,
    lastWriteAt: row.lastWriteAt?.toISOString() ?? null,
    cacheTtlSeconds: row.cacheTtlSeconds,
    cachePurgedAt: row.cachePurgedAt?.toISOString() ?? null,
    rateLimitPerMin: row.rateLimitPerMin,
    edgeCacheSeconds: row.edgeCacheSeconds,
    allowlistIps: normalizeAllowlistIps(row.allowlistIps),
    createdBy: { id: row.createdBy?.id ?? row.createdById, name: row.createdBy?.name ?? "" },
    createdAt: row.createdAt.toISOString(),
    stopped,
  };
}

function toSummary(row: DataTableApiRow, stopped: Stopped | null): DataTableApiSummary {
  return {
    id: row.id,
    name: row.name,
    accessMode: row.accessMode as DataTableApiSummary["accessMode"],
    status: row.status as DataTableApiSummary["status"],
    publicAcknowledged: row.publicAcknowledgedAt != null,
    writeOperations: row.writeOperations,
    writableFieldIds: row.writableFieldIds,
    requiredWritableFieldIds: row.requiredWritableFieldIds,
    anonymousWriteAcknowledged: row.anonymousWriteAcknowledgedAt != null,
    dailyWriteQuota: row.dailyWriteQuota,
    writeCount: row.writeCount,
    lastWriteAt: row.lastWriteAt?.toISOString() ?? null,
    createdBy: { id: row.createdBy?.id ?? row.createdById, name: row.createdBy?.name ?? "" },
    createdAt: row.createdAt.toISOString(),
    requestCount: row.requestCount,
    lastAccessedAt: row.lastAccessedAt?.toISOString() ?? null,
    stopped,
  };
}

/**
 * Create a new DataTableApi exposing `tableId`.
 *
 * VR-1: refuses (FORBIDDEN) unless the caller can access the table.
 * VR-2: `exposedFieldIds` must be non-empty and every id must belong to the
 * table's fields; `queryableFieldIds` must be a subset of `exposedFieldIds`
 * (also enforced client-side by the Zod schema, but re-checked here — the
 * schema can't know which fields actually belong to this table).
 * VR-3: `accessMode==="public"` only becomes reachable once
 * `publicAcknowledged:true` is sent — otherwise it's created but
 * `publicAcknowledgedAt` stays null.
 */
export async function createDataTableApi(
  prisma: PrismaClient,
  userId: string,
  tableId: string,
  input: CreateDataTableApiInput,
): Promise<ServiceResult<DataTableApiDTO>> {
  const table = await prisma.baseTable.findFirst({
    where: { id: tableId, deletedAt: null },
    select: { id: true, workspaceId: true },
  });
  if (!table) return { error: "NOT_FOUND", message: "Table not found" };

  const hasAccess = await canAccessTable(prisma, userId, tableId);
  if (!hasAccess) {
    return { error: "FORBIDDEN", message: "You do not have access to this table" };
  }
  if (!(await mayChangeWorkspace(prisma, table.workspaceId, userId))) return GUEST_REFUSED;

  // Spec 078 T165: the data-table public API is the dataApis plan capability.
  // The gate covers CREATING an endpoint; existing endpoints and their reads
  // are untouched.
  const capGate = await assertCapability(
    prisma,
    { workspaceId: table.workspaceId },
    "dataApis",
    { actorUserId: userId },
  );
  if (!capGate.ok) return capGate.error;

  // Only LIVE fields count as valid config targets — a soft-deleted field id
  // must not be accepted into an allowlist (config hygiene; the read/write
  // paths already exclude deleted fields at runtime via loadLiveFields).
  const fields = await prisma.baseField.findMany({
    where: { tableId, deletedAt: null },
    select: { id: true, name: true, type: true },
  });
  const validFieldIds = new Set(fields.map((f) => f.id));

  const invalidExposed = input.exposedFieldIds.filter((id) => !validFieldIds.has(id));
  if (invalidExposed.length > 0) {
    return {
      error: "VALIDATION_ERROR",
      message: `exposedFieldIds contains ids that don't belong to this table: ${invalidExposed.join(", ")}`,
    };
  }

  // Belt-and-suspenders on the subset rule — the Zod schema already refines
  // this, but a caller could bypass validation via a differently-shaped
  // request; re-derive from what actually got persisted.
  const exposedSet = new Set(input.exposedFieldIds);
  const invalidQueryable = input.queryableFieldIds.filter((id) => !exposedSet.has(id));
  if (invalidQueryable.length > 0) {
    return {
      error: "VALIDATION_ERROR",
      message: "queryableFieldIds must be a subset of exposedFieldIds",
    };
  }

  const invalidRowFilter = invalidRowFilterFieldIds(input.rowFilter, validFieldIds);
  if (invalidRowFilter.length > 0) {
    return {
      error: "VALIDATION_ERROR",
      message: `rowFilter references fields that don't belong to this table: ${invalidRowFilter.join(", ")}`,
    };
  }

  // Feature 071 US2 (VR-1): writable allowlist must belong to the table;
  // requiredWritableFieldIds ⊆ writableFieldIds.
  const writeOperations = input.writeOperations ?? [];
  if (writeOperations.length > 0) {
    const refusal = await writeRefusal(prisma, userId, tableId);
    if (refusal) return refusal;
  }
  const writableFieldIds = input.writableFieldIds ?? [];
  const requiredWritableFieldIds = input.requiredWritableFieldIds ?? [];

  const invalidWritable = writableFieldIds.filter((id) => !validFieldIds.has(id));
  if (invalidWritable.length > 0) {
    return {
      error: "VALIDATION_ERROR",
      message: `writableFieldIds contains ids that don't belong to this table: ${invalidWritable.join(", ")}`,
    };
  }

  const blockedWritable = rejectBlockedWritableFields(writableFieldIds, fields);
  if (blockedWritable) return blockedWritable;

  const writableSet = new Set(writableFieldIds);
  const invalidRequired = requiredWritableFieldIds.filter((id) => !writableSet.has(id));
  if (invalidRequired.length > 0) {
    return {
      error: "VALIDATION_ERROR",
      message: "requiredWritableFieldIds must be a subset of writableFieldIds",
    };
  }

  const publicAcknowledgedAt =
    input.accessMode === "public" && input.publicAcknowledged === true ? new Date() : null;

  // VR-7 / FR-006: anonymous writes on a public endpoint require a separate
  // acknowledgement (distinct from publicAcknowledgedAt for reads).
  const anonymousWriteAcknowledgedAt =
    input.accessMode === "public" && input.anonymousWriteAcknowledged === true
      ? new Date()
      : null;

  // Optional daily CREATE quota (null/omit = unlimited). Zod already requires
  // a positive int when present; re-check here for non-HTTP callers.
  if (
    input.dailyWriteQuota !== undefined &&
    input.dailyWriteQuota !== null &&
    (!Number.isInteger(input.dailyWriteQuota) || input.dailyWriteQuota < 1)
  ) {
    return {
      error: "VALIDATION_ERROR",
      message: "dailyWriteQuota must be a positive integer or null",
    };
  }

  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: table.workspaceId,
      tableId,
      name: input.name,
      description: input.description ?? null,
      token: generateToken(),
      accessMode: input.accessMode,
      exposedFieldIds: input.exposedFieldIds,
      queryableFieldIds: input.queryableFieldIds,
      rowFilter: input.rowFilter === undefined ? undefined : (input.rowFilter as object),
      status: "active",
      publicAcknowledgedAt,
      maxPageSize: input.maxPageSize ?? null,
      writeOperations,
      writableFieldIds,
      requiredWritableFieldIds,
      anonymousWriteAcknowledgedAt,
      dailyWriteQuota: input.dailyWriteQuota ?? null,
      ...(input.cacheTtlSeconds !== undefined ? { cacheTtlSeconds: input.cacheTtlSeconds } : {}),
      createdById: userId,
    },
    include: { createdBy: CREATED_BY_SELECT },
  });

  return { data: await dtoOf(prisma, row) };
}

/**
 * Fetch a single endpoint's config, gated on the caller having access to its
 * backing table (same rule as create — VR-1). A non-accessor gets NOT_FOUND
 * rather than FORBIDDEN, matching the "never reveal existence" convention
 * used elsewhere in the base-record routes.
 */
export async function getDataTableApi(
  prisma: PrismaClient,
  userId: string,
  id: string,
): Promise<ServiceResult<DataTableApiDTO>> {
  const row = await prisma.dataTableApi.findFirst({
    where: { id, deletedAt: null },
    include: { createdBy: CREATED_BY_SELECT },
  });
  if (!row) return { error: "NOT_FOUND", message: "Data API not found" };

  const hasAccess = await canAccessTable(prisma, userId, row.tableId);
  if (!hasAccess) return { error: "NOT_FOUND", message: "Data API not found" };

  return { data: await dtoOf(prisma, row) };
}

/**
 * List every (non-deleted) endpoint exposing `tableId`, regardless of who
 * created it — the discovery contract (US3, FR-008): everyone who can
 * access a table sees ALL endpoints exposing it, not just their own.
 *
 * Gated on the same table-access rule as create/get (VR-1). Unlike
 * `getDataTableApi`, a non-accessor here is refused with FORBIDDEN (403),
 * per the `management-api.md` contract for this specific route — the
 * "existence" being protected is the table's list of endpoints, and the
 * table itself is a known/addressable resource to the caller (they supplied
 * its id), so there's no NOT_FOUND ambiguity to preserve.
 */
export async function listDataTableApisForTable(
  prisma: PrismaClient,
  userId: string,
  tableId: string,
): Promise<ServiceResult<DataTableApiSummary[]>> {
  const hasAccess = await canAccessTable(prisma, userId, tableId);
  if (!hasAccess) {
    return { error: "FORBIDDEN", message: "You do not have access to this table" };
  }

  const rows = await prisma.dataTableApi.findMany({
    where: { tableId, deletedAt: null },
    include: { createdBy: CREATED_BY_SELECT },
    orderBy: { createdAt: "desc" },
  });

  const stopped = await stoppedOf(prisma, rows);
  return { data: rows.map((row) => toSummary(row, stopped(row))) };
}

/**
 * Edit an endpoint's config, access mode, or status (US4, FR-010/011).
 * Owner-or-admin gated (VR-6) — a plain table-accessor gets FORBIDDEN.
 *
 * Re-validates exposedFieldIds/queryableFieldIds the same way create does
 * (VR-2), merging any patched fields with what's already stored so a partial
 * update (e.g. only `queryableFieldIds`) is checked against the *resulting*
 * `exposedFieldIds`, not just the ones in this request.
 *
 * VR-3/FR-014: switching `accessMode` to `"public"` re-requires a fresh
 * `publicAcknowledged:true` in the SAME request — it does not carry over a
 * previous acknowledgement, and does not "grandfather in" past ones. Setting
 * `accessMode` to `"authenticated"` clears any stale `publicAcknowledgedAt`
 * (harmless, since it's irrelevant while not public, but keeps the row from
 * silently regaining public reachability from a bare `accessMode` flip back
 * to `"public"` with no `publicAcknowledged` this time). Leaving `accessMode`
 * out of the patch never touches `publicAcknowledgedAt`.
 */
export async function updateDataTableApi(
  prisma: PrismaClient,
  userId: string,
  id: string,
  input: UpdateDataTableApiInput,
): Promise<ServiceResult<DataTableApiDTO>> {
  const row = await prisma.dataTableApi.findFirst({ where: { id, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Data API not found" };

  const allowed = await canManageDataTableApi(prisma, userId, row);
  if (!allowed) {
    // Minor-3 (review): close the 403-vs-404 existence oracle for a caller
    // who isn't even a table-accessor. A plain table-accessor who isn't
    // owner/admin already sees this endpoint via discovery (`GET
    // /base-tables/:id/data-table-apis`), so FORBIDDEN for them leaks
    // nothing new — keep that behavior. But someone with no access to the
    // table at all can't see the endpoint any other way, so NOT_FOUND avoids
    // confirming it exists.
    const hasTableAccess = await canAccessTable(prisma, userId, row.tableId);
    if (!hasTableAccess) return { error: "NOT_FOUND", message: "Data API not found" };
    return {
      error: "FORBIDDEN",
      message: "Only the endpoint's owner or a workspace admin can edit this endpoint",
    };
  }

  // Computed once, up front, whenever exposedFieldIds, rowFilter, or writable
  // field ids are patched — all need the full valid-fieldId set for this table.
  // Name+type are needed when writableFieldIds are patched so we can refuse
  // reference types (relation / attachment / user) from the writable allowlist.
  let validFieldIds: Set<string> | undefined;
  let tableFields: FieldIdNameType[] | undefined;
  if (
    input.exposedFieldIds ||
    input.rowFilter !== undefined ||
    input.writableFieldIds !== undefined
  ) {
    tableFields = await prisma.baseField.findMany({
      where: { tableId: row.tableId, deletedAt: null },
      select: { id: true, name: true, type: true },
    });
    validFieldIds = new Set(tableFields.map((f) => f.id));
  }

  if (input.exposedFieldIds && validFieldIds) {
    const invalidExposed = input.exposedFieldIds.filter((fid) => !validFieldIds!.has(fid));
    if (invalidExposed.length > 0) {
      return {
        error: "VALIDATION_ERROR",
        message: `exposedFieldIds contains ids that don't belong to this table: ${invalidExposed.join(", ")}`,
      };
    }
  }

  const nextExposed = input.exposedFieldIds ?? row.exposedFieldIds;
  const nextQueryable = input.queryableFieldIds ?? row.queryableFieldIds;
  const exposedSet = new Set(nextExposed);
  const invalidQueryable = nextQueryable.filter((fid) => !exposedSet.has(fid));
  if (invalidQueryable.length > 0) {
    return {
      error: "VALIDATION_ERROR",
      message: "queryableFieldIds must be a subset of exposedFieldIds",
    };
  }

  if (input.rowFilter !== undefined && validFieldIds) {
    const invalidRowFilter = invalidRowFilterFieldIds(input.rowFilter, validFieldIds);
    if (invalidRowFilter.length > 0) {
      return {
        error: "VALIDATION_ERROR",
        message: `rowFilter references fields that don't belong to this table: ${invalidRowFilter.join(", ")}`,
      };
    }
  }

  // Feature 071 US2 (VR-1): validate write config against the *effective*
  // writable set after the patch (mirror nextExposed / nextQueryable).
  const nextWritable = input.writableFieldIds ?? row.writableFieldIds;
  const nextRequired = input.requiredWritableFieldIds ?? row.requiredWritableFieldIds;
  const nextWriteOps = input.writeOperations ?? row.writeOperations;
  // Whoever saves an endpoint that writes afterwards needs the role; switching it or its writing off needs none.
  if (nextWriteOps.length > 0 && (input.status ?? row.status) === "active") {
    const refusal = await writeRefusal(prisma, userId, row.tableId);
    if (refusal) return refusal;
  }

  if (input.writableFieldIds !== undefined && validFieldIds) {
    const invalidWritable = input.writableFieldIds.filter((fid) => !validFieldIds!.has(fid));
    if (invalidWritable.length > 0) {
      return {
        error: "VALIDATION_ERROR",
        message: `writableFieldIds contains ids that don't belong to this table: ${invalidWritable.join(", ")}`,
      };
    }
    // Effective writable set after the patch — refuse reference field types.
    if (tableFields) {
      const blockedWritable = rejectBlockedWritableFields(nextWritable, tableFields);
      if (blockedWritable) return blockedWritable;
    }
  }

  // Re-check subset whenever either side of the pair is touched (or both).
  if (
    input.writableFieldIds !== undefined ||
    input.requiredWritableFieldIds !== undefined
  ) {
    const writableSet = new Set(nextWritable);
    const invalidRequired = nextRequired.filter((fid) => !writableSet.has(fid));
    if (invalidRequired.length > 0) {
      return {
        error: "VALIDATION_ERROR",
        message: "requiredWritableFieldIds must be a subset of writableFieldIds",
      };
    }
  }

  let publicAcknowledgedAt: Date | null | undefined;
  if (input.accessMode === "public") {
    publicAcknowledgedAt = input.publicAcknowledged === true ? new Date() : null;
  } else if (input.accessMode === "authenticated") {
    publicAcknowledgedAt = null;
  }

  // Anonymous-write ack (VR-7): recompute against the *effective* accessMode.
  // Mirrors publicAcknowledgedAt — re-required whenever anonymous writes are
  // (re)enabled on a public endpoint; flipping to authenticated clears it.
  const effectiveAccessMode = input.accessMode ?? row.accessMode;
  let anonymousWriteAcknowledgedAt: Date | null | undefined;
  const writeAckTouched =
    input.accessMode !== undefined ||
    input.anonymousWriteAcknowledged !== undefined ||
    input.writeOperations !== undefined;
  if (writeAckTouched) {
    if (effectiveAccessMode === "public") {
      anonymousWriteAcknowledgedAt =
        input.anonymousWriteAcknowledged === true ? new Date() : null;
    } else {
      anonymousWriteAcknowledgedAt = null;
    }
  }

  if (
    input.dailyWriteQuota !== undefined &&
    input.dailyWriteQuota !== null &&
    (!Number.isInteger(input.dailyWriteQuota) || input.dailyWriteQuota < 1)
  ) {
    return {
      error: "VALIDATION_ERROR",
      message: "dailyWriteQuota must be a positive integer or null",
    };
  }

  const updated = await prisma.dataTableApi.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.accessMode !== undefined ? { accessMode: input.accessMode } : {}),
      ...(input.exposedFieldIds !== undefined ? { exposedFieldIds: input.exposedFieldIds } : {}),
      ...(input.queryableFieldIds !== undefined
        ? { queryableFieldIds: input.queryableFieldIds }
        : {}),
      ...(input.rowFilter !== undefined ? { rowFilter: input.rowFilter as object } : {}),
      ...(input.status !== undefined
        ? { status: input.status, disabledReason: input.status === "active" ? null : "owner" }
        : {}),
      ...(input.maxPageSize !== undefined ? { maxPageSize: input.maxPageSize } : {}),
      ...(publicAcknowledgedAt !== undefined ? { publicAcknowledgedAt } : {}),
      ...(input.writeOperations !== undefined ? { writeOperations: nextWriteOps } : {}),
      ...(input.writableFieldIds !== undefined ? { writableFieldIds: nextWritable } : {}),
      ...(input.requiredWritableFieldIds !== undefined
        ? { requiredWritableFieldIds: nextRequired }
        : {}),
      ...(anonymousWriteAcknowledgedAt !== undefined
        ? { anonymousWriteAcknowledgedAt }
        : {}),
      ...(input.dailyWriteQuota !== undefined ? { dailyWriteQuota: input.dailyWriteQuota } : {}),
      ...(input.cacheTtlSeconds !== undefined ? { cacheTtlSeconds: input.cacheTtlSeconds } : {}),
      ...(input.rateLimitPerMin !== undefined ? { rateLimitPerMin: input.rateLimitPerMin } : {}),
      ...(input.edgeCacheSeconds !== undefined ? { edgeCacheSeconds: input.edgeCacheSeconds } : {}),
      ...(input.allowlistIps !== undefined
        ? {
            allowlistIps:
              input.allowlistIps == null || input.allowlistIps.length === 0
                ? Prisma.DbNull
                : (input.allowlistIps as Prisma.InputJsonValue),
          }
        : {}),
    },
    include: { createdBy: CREATED_BY_SELECT },
  });

  invalidateEndpointRateConfig(row.token);

  return { data: await dtoOf(prisma, updated) };
}

/**
 * An owner or admin takes over an endpoint, also one that stopped because its maker lost the role in the space
 * (spec 088): from now on it writes with their rights. Its address and keys stay.
 */
export async function takeOverDataTableApi(
  prisma: PrismaClient,
  userId: string,
  id: string,
): Promise<ServiceResult<DataTableApiDTO>> {
  const row = await prisma.dataTableApi.findFirst({ where: { id, deletedAt: null } });
  if (!row || !(await canAccessTable(prisma, userId, row.tableId))) return { error: "NOT_FOUND", message: "Data API not found" };
  if (!(await isAdministrator(prisma, { workspaceId: row.workspaceId, userId }))) {
    return { error: "FORBIDDEN", message: "Only a workspace admin can take over this endpoint" };
  }
  const updated = await prisma.dataTableApi.update({
    where: { id },
    data: { createdById: userId },
    include: { createdBy: CREATED_BY_SELECT },
  });
  return { data: await dtoOf(prisma, updated) };
}

/**
 * Manually purge the endpoint's cached read responses (owner-or-admin gated).
 * Bumps `cachePurgedAt`, which is folded into the read cache key — so the next
 * read is a guaranteed miss. Cheap, no Redis key scanning.
 */
export async function purgeDataTableApiCache(
  prisma: PrismaClient,
  userId: string,
  id: string,
): Promise<ServiceResult<DataTableApiDTO>> {
  const row = await prisma.dataTableApi.findFirst({ where: { id, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Data API not found" };
  const allowed = await canManageDataTableApi(prisma, userId, row);
  if (!allowed) return { error: "NOT_FOUND", message: "Data API not found" };

  const updated = await prisma.dataTableApi.update({
    where: { id },
    data: { cachePurgedAt: new Date() },
    include: { createdBy: CREATED_BY_SELECT },
  });
  return { data: await dtoOf(prisma, updated) };
}

/**
 * Soft-delete an endpoint (US4, FR-010). Owner-or-admin gated (VR-6).
 * External calls resolve via `resolveEndpoint`'s `deletedAt: null` filter, so
 * this alone is enough to make the exposed read route 404 immediately
 * (SC-007) — no separate flag needed.
 */
export async function deleteDataTableApi(
  prisma: PrismaClient,
  userId: string,
  id: string,
): Promise<ServiceResult<{ id: string; deletedAt: string }>> {
  const row = await prisma.dataTableApi.findFirst({ where: { id, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Data API not found" };

  const allowed = await canManageDataTableApi(prisma, userId, row);
  if (!allowed) {
    // Minor-3 (review): same existence-oracle fix as updateDataTableApi —
    // NOT_FOUND for a caller with no table access at all, FORBIDDEN only for
    // a table-accessor who isn't owner/admin (who already sees this endpoint
    // via discovery).
    const hasTableAccess = await canAccessTable(prisma, userId, row.tableId);
    if (!hasTableAccess) return { error: "NOT_FOUND", message: "Data API not found" };
    return {
      error: "FORBIDDEN",
      message: "Only the endpoint's owner or a workspace admin can delete this endpoint",
    };
  }

  const now = new Date();
  await prisma.dataTableApi.update({ where: { id }, data: { deletedAt: now } });
  invalidateEndpointRateConfig(row.token);
  return { data: { id, deletedAt: now.toISOString() } };
}

/**
 * Admin-wide listing across a workspace (US4, FR-011) — every (non-deleted)
 * endpoint in the workspace, regardless of table or creator. Gated on
 * workspace-admin, not table access: this is the "manage everything in my
 * workspace" surface, not the per-table discovery one (`listDataTableApisForTable`).
 */
export async function listWorkspaceDataTableApis(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<ServiceResult<DataTableApiSummary[]>> {
  const admin = await isAdministrator(prisma, { workspaceId, userId });
  if (!admin) {
    return { error: "FORBIDDEN", message: "Workspace admin access required" };
  }

  const rows = await prisma.dataTableApi.findMany({
    where: { workspaceId, deletedAt: null },
    include: { createdBy: CREATED_BY_SELECT },
    orderBy: { createdAt: "desc" },
  });

  const stopped = await stoppedOf(prisma, rows);
  return { data: rows.map((row) => toSummary(row, stopped(row))) };
}

const RECENT_ACCESS_LOG_LIMIT = 20;

/**
 * Basic usage (US5, FR-012, `management-api.md`'s `GET
 * /data-table-apis/:id/usage`) — the headline counters plus a bounded slice
 * of the detailed access log. Visible to any table-accessor, not just the
 * endpoint's owner/admin (unlike edit/delete — VR-6 is a governance rule,
 * this is a read), so it reuses the same `canAccessTable` gate as
 * `getDataTableApi` and returns NOT_FOUND (never FORBIDDEN) for a
 * non-accessor, matching that convention.
 */
export async function getUsage(
  prisma: PrismaClient,
  userId: string,
  id: string,
): Promise<ServiceResult<DataTableApiUsage>> {
  const row = await prisma.dataTableApi.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      tableId: true,
      workspaceId: true,
      createdById: true,
      requestCount: true,
      lastAccessedAt: true,
      writeCount: true,
      lastWriteAt: true,
    },
  });
  if (!row) return { error: "NOT_FOUND", message: "Data API not found" };

  const hasAccess = await canAccessTable(prisma, userId, row.tableId);
  if (!hasAccess) return { error: "NOT_FOUND", message: "Data API not found" };

  // Minor-4 (review): the aggregate counters (requestCount/lastAccessedAt
  // and writeCount/lastWriteAt) stay visible to any table-accessor per
  // FR-012 / FR-015, but the per-request log rows carry the external
  // caller's raw `ip` — restrict those to the endpoint's owner or a
  // workspace admin (the same VR-6 governance gate as edit/delete/keys).
  // A non-owner/admin table-accessor still gets a 200 with the counters;
  // they just see an empty `recent` list rather than a 403, since the
  // summary itself is not gated.
  const canSeeLog = await canManageDataTableApi(prisma, userId, row);

  const recentRows = canSeeLog
    ? await prisma.dataTableApiAccessLog.findMany({
        where: { apiId: id },
        orderBy: { at: "desc" },
        take: RECENT_ACCESS_LOG_LIMIT,
      })
    : [];

  return {
    data: {
      requestCount: row.requestCount,
      lastAccessedAt: row.lastAccessedAt?.toISOString() ?? null,
      writeCount: row.writeCount,
      lastWriteAt: row.lastWriteAt?.toISOString() ?? null,
      recent: recentRows.map((log) => ({
        id: log.id,
        at: log.at.toISOString(),
        outcome: log.outcome as DataTableApiUsage["recent"][number]["outcome"],
        keyId: log.keyId,
        ip: log.ip,
        userAgent: log.userAgent,
        recordsReturned: log.recordsReturned,
        operation: log.operation,
        recordId: log.recordId,
      })),
    },
  };
}
