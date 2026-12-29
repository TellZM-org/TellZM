import type { PrismaClient } from "@prisma/client";
import type { FilterTree, FormulaDataDependency } from "@axon/shared-types";
import { canAccessTable } from "../data-table-api/data-table-api.service.js";
import { listRecords } from "../base/base-record.service.js";

/** Tunable data-read caps (research D3/D6). */
export const FORMULA_DATA_ACCESS_CONFIG = {
  maxLookups: 10,
  maxTotalRows: 1000,
  defaultLookupLimit: 100,
} as const;

function isFilterTree(value: unknown): value is FilterTree {
  if (!value || typeof value !== "object") return false;
  const v = value as { op?: unknown; children?: unknown };
  return v.op === "and" && Array.isArray(v.children);
}

function projectRecordValues(
  values: Record<string, unknown>,
  fieldIds: string[] | undefined,
): Record<string, unknown> {
  if (!fieldIds || fieldIds.length === 0) return values;
  const projected: Record<string, unknown> = Object.create(null);
  for (const fieldId of fieldIds) {
    if (fieldId in values) projected[fieldId] = values[fieldId];
  }
  return projected;
}

export type ResolveDataResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: "FORBIDDEN"; message: string };

/**
 * Resolve declared data dependencies as the caller, read-only and bounded.
 * Missing/inaccessible dependencies resolve to empty arrays — never throw, never leak.
 */
export async function resolveDataDependencies(
  prisma: PrismaClient,
  callerUserId: string,
  dataDependencies: FormulaDataDependency[] | null | undefined,
  options?: { failClosed?: boolean },
): Promise<Record<string, unknown>> {
  const result = await resolveDataDependenciesResult(
    prisma,
    callerUserId,
    dataDependencies,
    options,
  );
  if (!result.ok) {
    return Object.create(null);
  }
  return result.data;
}

/** The tables among the declared ones that this person may not open. */
export async function closedTables(
  prisma: PrismaClient,
  callerUserId: string,
  dataDependencies: FormulaDataDependency[] | null | undefined,
): Promise<ReadonlySet<string>> {
  const lookups = (dataDependencies ?? []).slice(0, FORMULA_DATA_ACCESS_CONFIG.maxLookups);
  const tableIds = [...new Set(lookups.map((dep) => dep.tableId))];
  const opens = await Promise.all(tableIds.map((tableId) => canAccessTable(prisma, callerUserId, tableId)));
  return new Set(tableIds.filter((_, index) => !opens[index]));
}

/**
 * Caller-scoped data resolution with optional fail-closed semantics (API path).
 * When `failClosed` is true, the first inaccessible lookup returns FORBIDDEN.
 */
export async function resolveDataDependenciesResult(
  prisma: PrismaClient,
  callerUserId: string,
  dataDependencies: FormulaDataDependency[] | null | undefined,
  options?: { failClosed?: boolean; /** Asked already with `closedTables`. */ closed?: ReadonlySet<string> },
): Promise<ResolveDataResult> {
  const resolved: Record<string, unknown> = Object.create(null);
  if (!dataDependencies || dataDependencies.length === 0) {
    return { ok: true, data: resolved };
  }

  const failClosed = options?.failClosed === true;
  const lookups = dataDependencies.slice(0, FORMULA_DATA_ACCESS_CONFIG.maxLookups);
  const closed = options?.closed ?? (await closedTables(prisma, callerUserId, lookups));
  let totalRows = 0;

  for (const dep of lookups) {
    if (closed.has(dep.tableId)) {
      if (failClosed) {
        return {
          ok: false,
          error: "FORBIDDEN",
          message: "Caller does not have access to required platform data",
        };
      }
      resolved[dep.alias] = [];
      continue;
    }

    const remaining = FORMULA_DATA_ACCESS_CONFIG.maxTotalRows - totalRows;
    if (remaining <= 0) {
      resolved[dep.alias] = [];
      continue;
    }

    const perLookupLimit = Math.min(
      dep.limit ?? FORMULA_DATA_ACCESS_CONFIG.defaultLookupLimit,
      remaining,
      500,
    );

    const filter = isFilterTree(dep.filter) ? dep.filter : undefined;
    const result = await listRecords(
      prisma,
      { kind: "custom", id: dep.tableId },
      { filter, limit: perLookupLimit },
    );

    if ("error" in result) {
      resolved[dep.alias] = [];
      continue;
    }

    const rows = result.data.items.map((item) => ({
      id: item.id,
      values: projectRecordValues(item.values as Record<string, unknown>, dep.fieldIds),
    }));

    totalRows += rows.length;
    resolved[dep.alias] = rows;
  }

  return { ok: true, data: resolved };
}
