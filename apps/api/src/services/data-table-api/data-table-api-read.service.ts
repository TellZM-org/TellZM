// User-Managed Data Table APIs — the exposed read path (feature 069, US2/T016).
//
// This is the security-critical unit: the guarantee is that no caller input
// (match filter, `return=[…]`, `details=true`, paging, malformed query) can
// ever cause a field or record outside the endpoint's server-stored
// allowlist/queryable/rowFilter scope to be read or filtered on (VR-4,
// SC-006/SC-009).
//
// The record query itself is NOT reimplemented here — it reuses the existing
// base-record query engine (`services/base/base-record.service.ts`'s
// `listRecords`, which every other base-record consumer — the
// `/base-tables/:tableId/records` route and the `query_base_records` MCP
// tool — already goes through) so JSONB filter compilation, cursor paging,
// and the JSONB-array raw-SQL fallback stay in exactly one place.

import type { PrismaClient } from "@prisma/client";
import type { BaseField, FilterLeaf, FilterTree, ParsedDataApiQuery } from "@axon/shared-types";
import { withComputedFormulas } from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";
import * as recordService from "../base/base-record.service.js";
import { compileFilterForCustom } from "../base/filter.js";
import { fieldFromDb } from "../base/field-types.js";
import { canAccessTable } from "./data-table-api.service.js";
import { withAbsoluteFileUrls } from "../../lib/stored-file-address.js";

// T033 (research.md D6): "enforce a hard max `limit` per page (default e.g.
// 50, cap e.g. 200)". These already match D6's stated defaults — kept as-is,
// not changed arbitrarily. `maxPageSize` (a creator-set per-endpoint cap, if
// any) is always further clamped to this global ceiling in `listExposedRecords`
// below, so a caller's `limit=` can never exceed 200 regardless of endpoint config.
const GLOBAL_MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;

export type ResolvedEndpoint = {
  id: string;
  tableId: string;
  accessMode: "public" | "authenticated";
  exposedFieldIds: string[];
  queryableFieldIds: string[];
  rowFilter: unknown;
  maxPageSize: number | null;
  allowlistIps: unknown;
  /** Read-cache config + invalidation inputs (folded into the cache key). */
  cacheTtlSeconds: number;
  cachePurgedAt: Date | null;
  /** CDN edge cache TTL for public reads only; null/0 = off. */
  edgeCacheSeconds: number | null;
  /** The backing table's updatedAt — bumped on any record write, so it acts as
   *  the table's data-version for cache invalidation. */
  tableUpdatedAt: Date;
};

async function loadLiveFields(prisma: PrismaClient, tableId: string): Promise<BaseField[]> {
  const rows = await prisma.baseField.findMany({ where: { tableId, deletedAt: null } });
  return rows.map(fieldFromDb);
}

/**
 * Resolve `token` to a servable endpoint, enforcing the reachability rule
 * (data-model.md): not soft-deleted, `status === "active"`, and — for public
 * endpoints — acknowledged, and the backing table must still exist. Any
 * other state resolves to `null`, which the route turns into a bare 404 (no
 * distinction between disabled/revoked/deleted/table-gone, to avoid an info
 * leak about which state applies).
 */
export async function resolveEndpoint(
  prisma: PrismaClient,
  token: string,
): Promise<ResolvedEndpoint | null> {
  const row = await prisma.dataTableApi.findFirst({ where: { token, deletedAt: null } });
  if (!row) return null;
  if (row.status !== "active") return null;
  if (row.accessMode === "public" && row.publicAcknowledgedAt == null) return null;

  const table = await prisma.baseTable.findFirst({
    where: { id: row.tableId, deletedAt: null },
    select: { id: true, updatedAt: true },
  });
  if (!table) return null;

  const creatorHasAccess = await canAccessTable(prisma, row.createdById, row.tableId);
  if (!creatorHasAccess) return null;

  return {
    id: row.id,
    tableId: row.tableId,
    accessMode: row.accessMode === "public" ? "public" : "authenticated",
    exposedFieldIds: row.exposedFieldIds,
    queryableFieldIds: row.queryableFieldIds,
    rowFilter: row.rowFilter,
    maxPageSize: row.maxPageSize,
    allowlistIps: row.allowlistIps,
    cacheTtlSeconds: row.cacheTtlSeconds,
    cachePurgedAt: row.cachePurgedAt,
    edgeCacheSeconds: row.edgeCacheSeconds,
    tableUpdatedAt: table.updatedAt,
  };
}

// ─── Query-string parsing ──────────────────────────────────────────────
//
// Deliberately NOT parsed via Fastify's default querystring parser: the
// contract's `get[name=adam,city=cairo]` and `return=[age,score,club]` shapes
// put structural characters (`[`, `]`, `,`, a second `=`) inside a single
// query key, which the default `&`/`=`-splitting parser mangles. Parsed
// directly off the raw query string instead.

export type ParseQueryResult = { ok: true; query: ParsedDataApiQuery } | { ok: false };

export function parseDataApiQuery(rawQueryString: string): ParseQueryResult {
  const qs = rawQueryString.startsWith("?") ? rawQueryString.slice(1) : rawQueryString;
  const match: Record<string, string> = {};
  let returnFields: string[] | undefined;
  let details: boolean | undefined;
  let limit: number | undefined;
  let cursor: string | undefined;
  let keyFields: string[] | undefined;

  if (qs.length === 0) return { ok: true, query: { match } };

  const segments = qs.split("&").filter((s) => s.length > 0);
  for (const raw of segments) {
    let seg: string;
    try {
      seg = decodeURIComponent(raw.replace(/\+/g, " "));
    } catch {
      return { ok: false };
    }

    const getMatch = /^get\[(.*)\]$/s.exec(seg);
    if (getMatch) {
      const content = getMatch[1] ?? "";
      if (content.length === 0) continue;
      for (const pair of content.split(",")) {
        const eqIdx = pair.indexOf("=");
        if (eqIdx <= 0) return { ok: false };
        const key = pair.slice(0, eqIdx).trim();
        const value = pair.slice(eqIdx + 1).trim();
        if (!key) return { ok: false };
        match[key] = value;
      }
      continue;
    }
    // Starts like a get[...] but never closed, or bare "get=" — malformed.
    if (seg.startsWith("get[") || seg === "get" || seg.startsWith("get=")) {
      return { ok: false };
    }

    const returnMatch = /^return=\[(.*)\]$/s.exec(seg);
    if (returnMatch) {
      const content = returnMatch[1] ?? "";
      returnFields =
        content.length === 0
          ? []
          : content
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s.length > 0);
      continue;
    }
    if (seg.startsWith("return=") || seg.startsWith("return[")) {
      // return=a (unbracketed) or an unclosed return[... — the contract's
      // only supported shape is the bracketed return=[...] form.
      return { ok: false };
    }

    // key=[fieldName] or key=[f1,f2,…] — index the result object by field
    // value(s). One field → flat index; several (comma-separated, in order) →
    // nested index, one level per field. Mirrors the bracketed return=[…] form.
    const keyMatch = /^key=\[(.*)\]$/s.exec(seg);
    if (keyMatch) {
      const content = keyMatch[1] ?? "";
      const fields = content
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (fields.length === 0) return { ok: false };
      keyFields = fields;
      continue;
    }
    if (seg.startsWith("key=") || seg.startsWith("key[")) {
      // key=a (unbracketed) or an unclosed key[… — only key=[…] is supported.
      return { ok: false };
    }

    if (seg.startsWith("details=")) {
      details = seg.slice("details=".length).toLowerCase() === "true";
      continue;
    }

    if (seg.startsWith("limit=")) {
      const n = Number.parseInt(seg.slice("limit=".length), 10);
      if (!Number.isFinite(n) || n <= 0) return { ok: false };
      limit = n;
      continue;
    }

    if (seg.startsWith("cursor=")) {
      cursor = seg.slice("cursor=".length);
      continue;
    }

    // Flat form: `?<field>=<value>` — a plain top-level field match.
    const eqIdx = seg.indexOf("=");
    if (eqIdx <= 0) continue; // ignore bare flags with no '=' rather than 400
    const key = seg.slice(0, eqIdx).trim();
    const value = seg.slice(eqIdx + 1).trim();
    if (key) match[key] = value;
  }

  const query: ParsedDataApiQuery = { match };
  if (returnFields !== undefined) query.returnFields = returnFields;
  if (details !== undefined) query.details = details;
  if (limit !== undefined) query.limit = limit;
  if (cursor !== undefined) query.cursor = cursor;
  if (keyFields !== undefined) query.keyFields = keyFields;
  return { ok: true, query };
}

// ─── Field-scope helpers (VR-4) ────────────────────────────────────────

function buildEqualityLeaf(field: BaseField, rawValue: string): FilterLeaf {
  switch (field.type) {
    case "number":
      return { fieldId: field.id, op: "eq", value: Number(rawValue) };
    case "date":
    case "datetime":
      return { fieldId: field.id, op: "on", value: rawValue };
    case "select":
    case "user":
      return { fieldId: field.id, op: "is", value: rawValue };
    case "multi_select":
      return { fieldId: field.id, op: "contains_any", value: [rawValue] };
    case "checkbox":
      return { fieldId: field.id, op: rawValue.toLowerCase() === "true" ? "is_true" : "is_false", value: null };
    default:
      // text / long_text / anything else — plain equality; for field types
      // the compiler doesn't recognise for "equals" this safely matches
      // nothing rather than throwing (fails closed, never open).
      return { fieldId: field.id, op: "equals", value: rawValue };
  }
}

function isFilterLeaf(value: unknown): value is FilterLeaf {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { fieldId?: unknown }).fieldId === "string" &&
    typeof (value as { op?: unknown }).op === "string"
  );
}

/** The creator's `rowFilter` is stored as the same shape as a `FilterTree`. */
function extractRowFilterLeaves(rowFilter: unknown): FilterLeaf[] {
  if (!rowFilter || typeof rowFilter !== "object") return [];
  const obj = rowFilter as { op?: unknown; children?: unknown };
  if (obj.op !== "and" || !Array.isArray(obj.children)) return [];
  return obj.children.filter(isFilterLeaf);
}

function projectValues(
  id: string,
  values: Record<string, unknown>,
  projectIds: string[],
  byId: Map<string, BaseField>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { id };
  for (const fieldId of projectIds) {
    const field = byId.get(fieldId);
    if (!field) continue;
    out[field.name] = values[fieldId] ?? null;
  }
  return withAbsoluteFileUrls(out);
}

// ─── List / match / project ────────────────────────────────────────────

export type ListExposedResult = {
  // An array by default; an object keyed by field value(s) when `key=[…]` is
  // used — flat for one key field, nested (one level per field) for several.
  data: Record<string, unknown>[] | Record<string, unknown>;
  nextCursor: string | null;
  count: number;
};

export async function listExposedRecords(
  prisma: PrismaClient,
  endpoint: ResolvedEndpoint,
  query: ParsedDataApiQuery,
): Promise<ServiceResult<ListExposedResult>> {
  const fieldRows = await loadLiveFields(prisma, endpoint.tableId);
  const byId = new Map(fieldRows.map((f) => [f.id, f]));
  const byName = new Map(fieldRows.map((f) => [f.name, f]));
  const exposedSet = new Set(endpoint.exposedFieldIds);
  const queryableSet = new Set(endpoint.queryableFieldIds);

  // VR-4 / D4: match only on fields the creator released for filtering. A field the caller can
  // see but not filter on is refused, as ignoring it would answer with all rows. A hidden field
  // counts as an unknown name and is ignored, so that nobody can find out which fields exist.
  const matchLeaves: FilterLeaf[] = [];
  for (const [name, value] of Object.entries(query.match)) {
    const field = byName.get(name);
    if (!field) continue;
    if (!queryableSet.has(field.id)) {
      if (!exposedSet.has(field.id)) continue;
      return {
        error: "NON_QUERYABLE_FILTER_FIELD",
        message: `Field "${name}" is not enabled for filtering on this endpoint`,
      };
    }
    matchLeaves.push(buildEqualityLeaf(field, value));
  }

  const rowFilterLeaves = extractRowFilterLeaves(endpoint.rowFilter);
  const filter: FilterTree = { op: "and", children: [...rowFilterLeaves, ...matchLeaves] };

  const cap = Math.min(endpoint.maxPageSize ?? GLOBAL_MAX_PAGE_SIZE, GLOBAL_MAX_PAGE_SIZE);
  const limit = Math.min(query.limit ?? DEFAULT_PAGE_SIZE, cap);

  const result = await recordService.listRecords(
    prisma,
    { kind: "custom", id: endpoint.tableId },
    { filter, cursor: query.cursor, limit },
  );
  if ("error" in result) return result;

  // VR-4: "all" always means all *allowlisted* columns — `details=true`
  // ignores `return`; a caller-supplied `return=[…]` is intersected with the
  // allowlist (unlisted entries silently dropped); the default (neither
  // given) is also the full allowlist. There is no code path here that can
  // ever produce a field id outside `exposedFieldIds`.
  let projectIds: string[];
  if (query.details) {
    projectIds = endpoint.exposedFieldIds;
  } else if (query.returnFields && query.returnFields.length > 0) {
    projectIds = query.returnFields
      .map((name) => byName.get(name)?.id)
      .filter((id): id is string => !!id && exposedSet.has(id));
  } else {
    projectIds = endpoint.exposedFieldIds;
  }

  // If keying by one or more fields, ensure each is exposed and that its value
  // is present in each projected record (add any to the projection if
  // `return`/details left them out — we key off the projected record so the
  // key fields must be there). A single unknown/non-exposed field is a
  // VALIDATION_ERROR naming only that field (no leak of what else exists).
  let keyFieldNames: string[] | undefined;
  if (query.keyFields !== undefined && query.keyFields.length > 0) {
    const names: string[] = [];
    for (const keyName of query.keyFields) {
      const keyF = byName.get(keyName);
      if (!keyF || !exposedSet.has(keyF.id)) {
        return { error: "VALIDATION_ERROR", message: `Unknown or non-exposed key field: ${keyName}` };
      }
      names.push(keyF.name);
      if (!projectIds.includes(keyF.id)) projectIds = [...projectIds, keyF.id];
    }
    keyFieldNames = names;
  }

  const rows = withComputedFormulas(result.data.items, fieldRows).map((item) => projectValues(item.id, item.values, projectIds, byId));

  if (keyFieldNames !== undefined) {
    // Object index, one nesting level per key field in order:
    //   one field  → { "<v>": record, … }
    //   several     → { "<v1>": { "<v2>": record } }
    // Duplicate key paths → last record wins. A record missing any key value
    // (null/undefined/blank after trim) is skipped — it can't be indexed.
    // No prototype: the keys are values of rows, and `__proto__` on an ordinary object is the prototype of every
    // object in this process.
    const emptyIndex = (): Record<string, unknown> => Object.create(null) as Record<string, unknown>;
    const keyed = emptyIndex();
    for (const rec of rows) {
      // Trim each index key so stray whitespace in the source (e.g. a trailing
      // tab) doesn't produce an unusable object key. The record's own field
      // values are left as stored (faithful to the data).
      const path: string[] = [];
      let indexable = true;
      for (const name of keyFieldNames) {
        const kv = rec[name];
        if (kv === null || kv === undefined) { indexable = false; break; }
        const k = String(kv).trim();
        if (k.length === 0) { indexable = false; break; }
        path.push(k);
      }
      if (!indexable) continue;

      let node = keyed;
      for (let i = 0; i < path.length - 1; i++) {
        const seg = path[i]!;
        const existing = node[seg];
        if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
          node[seg] = emptyIndex();
        }
        node = node[seg] as Record<string, unknown>;
      }
      node[path[path.length - 1]!] = rec;
    }
    return { data: { data: keyed, nextCursor: result.data.nextCursor, count: rows.length } };
  }

  return { data: { data: rows, nextCursor: result.data.nextCursor, count: rows.length } };
}

// ─── Single record ──────────────────────────────────────────────────────

/**
 * Fetch one record projected to the endpoint's full allowlist, but only if
 * it's within the endpoint's `rowFilter` scope — otherwise `null` (the route
 * turns that into 404, same as "doesn't exist", so an out-of-scope id never
 * distinguishably differs from a missing one).
 */
export async function getExposedRecord(
  prisma: PrismaClient,
  endpoint: ResolvedEndpoint,
  recordId: string,
): Promise<Record<string, unknown> | null> {
  const fieldRows = await loadLiveFields(prisma, endpoint.tableId);
  const byId = new Map(fieldRows.map((f) => [f.id, f]));

  const rowFilterLeaves = extractRowFilterLeaves(endpoint.rowFilter);
  const filterTree: FilterTree = { op: "and", children: rowFilterLeaves };
  const compiled = compileFilterForCustom(filterTree, fieldRows);

  const row = await prisma.baseRecord.findFirst({
    where: { id: recordId, tableId: endpoint.tableId, deletedAt: null, ...compiled.prismaWhere },
    select: { id: true, values: true },
  });
  if (!row) return null;

  const [record] = withComputedFormulas([{ id: row.id, values: (row.values ?? {}) as Record<string, unknown> }], fieldRows);
  return projectValues(row.id, record!.values, endpoint.exposedFieldIds, byId);
}

// ─── Usage recording (US5, T030) ───────────────────────────────────────

export type UsageContext = {
  apiId: string;
  outcome: "ok" | "denied" | "not_found";
  keyId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  recordsReturned?: number;
  /** Raw request query string (filters/projection) — for the insights "by filter" view. */
  queryString?: string | null;
};

/**
 * Best-effort usage recording for a served read: bumps `DataTableApi`'s
 * `requestCount`/`lastAccessedAt` counters and appends a
 * `DataTableApiAccessLog` row (data-model.md).
 *
 * Deliberately swallows any failure — a broken write here must never turn a
 * successful read into a 500 (same "telemetry-adjacent" contract as
 * `verifyBearer`'s `lastUsedAt` update). The two writes aren't wrapped in a
 * `$transaction`: losing the detail-log row while the counter still lands
 * (or vice versa) is an acceptable inconsistency for a prunable audit trail,
 * and it avoids letting a transaction failure undo an otherwise-successful
 * counter bump.
 */
export async function recordUsage(prisma: PrismaClient, ctx: UsageContext): Promise<void> {
  try {
    await prisma.dataTableApi.update({
      where: { id: ctx.apiId },
      data: { requestCount: { increment: 1 }, lastAccessedAt: new Date() },
    });
  } catch {
    // best-effort — never break the read path
  }

  try {
    await prisma.dataTableApiAccessLog.create({
      data: {
        apiId: ctx.apiId,
        outcome: ctx.outcome,
        keyId: ctx.keyId ?? null,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        recordsReturned: ctx.recordsReturned ?? null,
        queryString: ctx.queryString ?? null,
      },
    });
  } catch {
    // best-effort — never break the read path
  }
}
