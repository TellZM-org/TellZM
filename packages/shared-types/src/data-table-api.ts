// User-Managed Data Table APIs — shared types (feature 069)

import { z } from "zod";

export type AccessMode = "public" | "authenticated";

// ─── rowFilter shape (mirrors base.ts's FilterTree/FilterLeaf) ────────────
//
// The read service's `extractRowFilterLeaves` (data-table-api-read.service.ts)
// only trusts a stored `rowFilter` that is exactly `{ op: "and", children:
// FilterLeaf[] }` — anything else is silently treated as "no row filter".
// Prior to this, `rowFilter` was `z.unknown()` at the write surface (create +
// update), so a malformed value would validate fine and then simply be
// ignored at read time — a silent no-op rather than a rejected request. This
// schema is intentionally permissive about `op`/`value` shapes (it mirrors
// every operator/value union the read service and the base-table filter
// compiler already understand) while still rejecting structurally wrong
// input (e.g. `op: "or"`, a leaf missing `fieldId`, a non-array `children`).

const RowFilterOpSchema = z.enum([
  "equals", "contains", "starts_with", "is_empty",
  "eq", "neq", "lt", "lte", "gt", "gte",
  "on", "before", "after", "in_range",
  "is", "is_not", "is_any_of",
  "contains_any", "contains_all",
  "is_true", "is_false",
]);

const RowFilterValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.object({ from: z.string(), to: z.string() }),
  z.null(),
]);

const RowFilterLeafSchema = z.object({
  fieldId: z.string().min(1),
  op: RowFilterOpSchema,
  value: RowFilterValueSchema,
});

export const RowFilterSchema = z.object({
  op: z.literal("and"),
  children: z.array(RowFilterLeafSchema),
});

export type RowFilter = z.output<typeof RowFilterSchema>;

// ─── Write operations (feature 071) ─────────────────────────

export type WriteOperation = "create" | "update" | "delete";

const WriteOperationSchema = z.enum(["create", "update", "delete"]);

/** Light validation for allowlist entries (IPv4 or common IPv6 shapes). */
export const IpAllowlistEntrySchema = z
  .string()
  .trim()
  .min(1)
  .max(45)
  .regex(
    /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d?\d)$|^([0-9a-fA-F]{0,4}:){1,7}[0-9a-fA-F]{0,4}$|^::1$|^::ffff:(?:(?:25[0-5]|2[0-4]\d|[01]?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d?\d)$/,
    { message: "Invalid IP address" },
  );

export const AllowlistIpsSchema = z.array(IpAllowlistEntrySchema).nullable().optional();

// ─── DTOs ───────────────────────────────────────────────────

export type DataTableApiDTO = {
  id: string;
  workspaceId: string;
  tableId: string;
  name: string;
  description?: string | null;
  token: string;
  /** Ready-to-use absolute URL for the exposed read route (base URL + token). */
  endpointUrl: string;
  accessMode: AccessMode;
  exposedFieldIds: string[];
  queryableFieldIds: string[];
  rowFilter?: unknown;
  status: "active" | "disabled";
  disabledReason?: string | null;
  publicAcknowledged: boolean;
  maxPageSize?: number | null;
  requestCount: number;
  lastAccessedAt?: string | null;
  /** Subset of create|update|delete this endpoint accepts; empty ⇒ writes off. */
  writeOperations: string[];
  /** Field ids an external caller may set on create/update. */
  writableFieldIds: string[];
  /** Subset of writableFieldIds required on create. */
  requiredWritableFieldIds: string[];
  /** True when anonymous writes are acknowledged for a public endpoint. */
  anonymousWriteAcknowledged: boolean;
  /**
   * Optional daily cap on CREATE writes (UTC day). Null = unlimited.
   * Enforced via Redis alongside the per-minute rate limit.
   */
  dailyWriteQuota: number | null;
  writeCount: number;
  lastWriteAt: string | null;
  /** Read-cache TTL in seconds. 0 = caching disabled; else ≥ 300 (5 min). */
  cacheTtlSeconds: number;
  /** Last manual cache purge (ISO), or null if never purged. */
  cachePurgedAt?: string | null;
  /** Per-endpoint READ limit/min; null = accessMode default (60 public / 300 authenticated). */
  rateLimitPerMin: number | null;
  /** CDN edge cache for public reads only (seconds). Null or 0 = off. Max 600. */
  edgeCacheSeconds: number | null;
  /** Exact client IPs allowed to call the endpoint; null = unrestricted. */
  allowlistIps: string[] | null;
  createdBy: { id: string; name: string };
  createdAt: string;
  /** Why its writes are refused now: the maker may not write into the space of the table any more. Null when they are not. */
  stopped: { message: string; makerName: string } | null;
};

/**
 * A single `DataTableApiAccessLog` row (data-model.md) — the detailed,
 * prunable audit trail behind the headline `requestCount`/`lastAccessedAt`
 * counters. `keyId`/`ip`/`recordsReturned` are all optional/nullable per the
 * model (e.g. `keyId` is null for a public-mode read).
 */
export type AccessLogEntry = {
  id: string;
  at: string;
  outcome: "ok" | "denied" | "not_found" | "throttled";
  keyId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  recordsReturned?: number | null;
  /** 071 — `read` | `create` | `update` | `delete`. Null on pre-071 read rows. */
  operation?: string | null;
  /** 071 — affected record id on a successful create/update/delete. */
  recordId?: string | null;
};

/** `GET /data-table-apis/:id/usage` response shape (management-api.md). */
export type DataTableApiUsage = {
  requestCount: number;
  lastAccessedAt: string | null;
  /** 071 — accepted write count (visible to any table-accessor). */
  writeCount: number;
  /** 071 — timestamp of the last accepted write. */
  lastWriteAt: string | null;
  recent: AccessLogEntry[];
};

export type DataTableApiInsightsWindow = "1h" | "24h" | "7d";

export type DataTableApiInsightsTotals = {
  total: number;
  ok: number;
  denied: number;
  throttled: number;
  not_found: number;
};

export type DataTableApiInsightsByIp = {
  ip: string;
  count: number;
  outcomes: { ok: number; denied: number; throttled: number; not_found: number };
};

export type DataTableApiInsightsTimeseriesPoint = {
  t: string;
  ok: number;
  denied: number;
  throttled: number;
};

/** `GET /data-table-apis/:id/insights` response (owner/admin only). */
export type DataTableApiInsights = {
  window: DataTableApiInsightsWindow;
  from: string;
  to: string;
  totals: DataTableApiInsightsTotals;
  byIp: DataTableApiInsightsByIp[];
  byUserAgent: Array<{ userAgent: string; count: number }>;
  /** Top request query strings (filters/projection) on served reads. */
  byQuery: Array<{ query: string; count: number }>;
  timeseries: DataTableApiInsightsTimeseriesPoint[];
  /** True when the scan hit the server-side row cap (most recent rows in window). */
  scanCapped: boolean;
};

export type DataTableApiSummary = {
  id: string;
  name: string;
  accessMode: AccessMode;
  status: "active" | "disabled";
  publicAcknowledged: boolean;
  writeOperations: string[];
  writableFieldIds: string[];
  requiredWritableFieldIds: string[];
  anonymousWriteAcknowledged: boolean;
  /** Optional daily CREATE cap; null = unlimited. */
  dailyWriteQuota: number | null;
  writeCount: number;
  lastWriteAt: string | null;
  createdBy: { id: string; name: string };
  createdAt: string;
  requestCount: number;
  lastAccessedAt?: string | null;
  /** As in `DataTableApiDTO`. */
  stopped: { message: string; makerName: string } | null;
};

/**
 * A single active `DataTableApiKey` as surfaced to the manager UI
 * (`GET /data-table-apis/:id/keys`, feature 070). Metadata only — never a
 * secret or its hash.
 */
export type DataTableApiKeySummary = {
  id: string;
  name: string | null;
  keyPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
};

// ─── Zod schemas (write surface) ───────────────────────────

/**
 * Read-cache TTL in seconds: 0 disables caching; any other value must be at
 * least 300 (5 min floor, a product decision). Omit to keep the default (600).
 */
export const CacheTtlSecondsSchema = z
  .number()
  .int()
  .refine((v) => v === 0 || v >= 300, { message: "cacheTtlSeconds must be 0 (off) or at least 300 (5 min)" });

export const CreateDataTableApiSchema = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().max(2000).optional(),
    accessMode: z.enum(["public", "authenticated"]),
    exposedFieldIds: z.array(z.string()).nonempty(),
    queryableFieldIds: z.array(z.string()),
    rowFilter: RowFilterSchema.optional(),
    maxPageSize: z.number().int().positive().optional(),
    publicAcknowledged: z.boolean().optional(),
    writeOperations: z.array(WriteOperationSchema).optional(),
    writableFieldIds: z.array(z.string()).optional(),
    requiredWritableFieldIds: z.array(z.string()).optional(),
    anonymousWriteAcknowledged: z.boolean().optional(),
    /** Positive int daily CREATE cap; null/omit = unlimited. */
    dailyWriteQuota: z.number().int().positive().nullable().optional(),
    /** Read-cache TTL: 0 (off) or ≥ 300s; omit = default 600. */
    cacheTtlSeconds: CacheTtlSecondsSchema.optional(),
  })
  .refine(
    (data) => data.queryableFieldIds.every((id) => data.exposedFieldIds.includes(id)),
    {
      message: "queryableFieldIds must be a subset of exposedFieldIds",
      path: ["queryableFieldIds"],
    },
  );

export type CreateDataTableApiInput = z.output<typeof CreateDataTableApiSchema>;

export const UpdateDataTableApiSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(2000).optional(),
    accessMode: z.enum(["public", "authenticated"]).optional(),
    exposedFieldIds: z.array(z.string()).nonempty().optional(),
    queryableFieldIds: z.array(z.string()).optional(),
    rowFilter: RowFilterSchema.optional(),
    status: z.enum(["active", "disabled"]).optional(),
    maxPageSize: z.number().int().positive().optional(),
    publicAcknowledged: z.boolean().optional(),
    writeOperations: z.array(WriteOperationSchema).optional(),
    writableFieldIds: z.array(z.string()).optional(),
    requiredWritableFieldIds: z.array(z.string()).optional(),
    anonymousWriteAcknowledged: z.boolean().optional(),
    /** Positive int daily CREATE cap; null clears to unlimited; omit = leave. */
    dailyWriteQuota: z.number().int().positive().nullable().optional(),
    /** Read-cache TTL: 0 (off) or ≥ 300s; omit = leave unchanged. */
    cacheTtlSeconds: CacheTtlSecondsSchema.optional(),
    /** Positive int READ limit/min; null clears to default; omit = leave unchanged. */
    rateLimitPerMin: z.number().int().positive().max(10_000_000).nullable().optional(),
    /** CDN edge cache for public reads (seconds). 0 or null = off; max 600. */
    edgeCacheSeconds: z.number().int().min(0).max(600).nullable().optional(),
    /** Exact client IPs allowed; null or [] clears to unrestricted. */
    allowlistIps: AllowlistIpsSchema,
  })
  .refine(
    (data) =>
      !data.exposedFieldIds ||
      !data.queryableFieldIds ||
      data.queryableFieldIds.every((id) => data.exposedFieldIds!.includes(id)),
    {
      message: "queryableFieldIds must be a subset of exposedFieldIds",
      path: ["queryableFieldIds"],
    },
  );

export type UpdateDataTableApiInput = z.output<typeof UpdateDataTableApiSchema>;

/**
 * Parsed body shape for exposed write create/update (feature 071).
 * Callers send field **names** as keys; the write service maps them to ids.
 */
export type WriteRecordInput = {
  values: Record<string, unknown>;
};

/**
 * Body for `POST /data-table-apis/:id/keys` (feature 070 — additive
 * multi-key issuance). `name` is an optional human label (e.g. "zapier"),
 * trimmed and length-capped; never a secret.
 */
export const IssueKeyInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional(),
});

export type IssueKeyInputType = z.output<typeof IssueKeyInput>;

// ─── Zod schema (read surface — query-string shape) ────────

/**
 * Raw request-time query params for the data-API read endpoints
 * (e.g. `?limit=&cursor=&details=&return=a,b&get[fieldId]=value`).
 */
export const DataApiQuerySchema = z.object({
  limit: z.coerce.number().int().positive().optional(),
  cursor: z.string().optional(),
  details: z.coerce.boolean().optional(),
  return: z.array(z.string()).optional(),
});

export type DataApiQueryInput = z.output<typeof DataApiQuerySchema>;

/**
 * The parsed/normalized shape the read service actually works with, after
 * `get[fieldId]=value` params have been collected into `match` and the
 * allowlist/subset rules (VR-4) have been applied.
 */
export type ParsedDataApiQuery = {
  match: Record<string, string>;
  returnFields?: string[];
  details?: boolean;
  limit?: number;
  cursor?: string;
  /**
   * `key=[fieldName]` or `key=[f1,f2,…]` — return `data` as an object indexed
   * by field value instead of an array. One field gives a flat index
   * (`{ "<value>": record, … }`); several give a nested index, one level per
   * field in order (`{ "<v1>": { "<v2>": record } }`). Every field must be
   * exposed on the endpoint. Records missing any key value are skipped;
   * duplicate key paths: last record wins.
   */
  keyFields?: string[];
};
