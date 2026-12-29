/**
 * Pull sync job body.
 *
 * Flow:
 *  1. Load mapping + integration + target BaseTable
 *  2. Get OAuth2 client (triggers token refresh if needed)
 *  3. Read headers + rows from the sheet
 *  4. Diff headers against lastHeadersSnapshot — apply adds, renames, stales
 *  5. Upsert records keyed on keyColumnIndex (last-row-wins on duplicates)
 *  6. Apply onMissing strategy
 *  7. Persist new lastHeadersSnapshot
 *  8. Return SyncRunDetails
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type {
  BaseField,
  FieldType,
  FieldTypeConfig,
  FieldValue,
  InferredFieldType,
  PullMappingConfig,
  SyncRunDetails,
} from "@axon/shared-types";
import { getOAuth2Client } from "./client.js";
import { readTab } from "./google-sheets.service.js";
import { tellIntegrationStopped } from "../integration.service.js";
import { makerRefusal } from "../space/maker-right.service.js";
import { diffColumns, type DiffResult } from "./column-diff.js";

const MAX_SKIP_SAMPLES = 100;

/**
 * Main entry point — called by the worker with a mapping id.
 * Returns SyncRunDetails. Never throws non-error-shaped things; auth errors
 * bubble via a well-typed error the worker can distinguish.
 */
export async function runPull(
  prisma: PrismaClient,
  mappingId: string,
): Promise<SyncRunDetails> {
  const startedAt = new Date();

  const mapping = await prisma.integrationMapping.findUnique({
    where: { id: mappingId },
    include: { integration: true },
  });
  if (!mapping) {
    return finishWithError(startedAt, "error", "Mapping not found");
  }
  if (mapping.direction !== "INBOUND") {
    return finishWithError(startedAt, "error", "Not a pull mapping");
  }
  const config = mapping.config as unknown as PullMappingConfig;
  if (config.kind !== "pull") {
    return finishWithError(startedAt, "error", "Config kind mismatch");
  }

  const table = await prisma.baseTable.findUnique({
    where: { id: config.targetBaseTableId },
    include: { fields: { where: { deletedAt: null } } },
  });
  if (!table) {
    return finishWithError(startedAt, "error", "Target BaseTable not found");
  }
  const refusal = await makerRefusal(prisma, { tableId: table.id, makerId: mapping.integration.createdById, write: { kind: "structure" } });
  if (refusal) {
    await tellIntegrationStopped(prisma, mapping.integration, table.id, refusal.message);
    return finishWithError(startedAt, "error", refusal.message);
  }

  // Get authenticated client (will refresh token if needed)
  let oauth2Client;
  try {
    oauth2Client = await getOAuth2Client(prisma, mapping.integrationId);
  } catch (e) {
    return finishWithError(
      startedAt,
      "auth_error",
      e instanceof Error ? e.message : "Auth failed",
    );
  }

  // Read the sheet
  let sheetData: { headers: string[]; rows: string[][] };
  try {
    sheetData = await readTab(
      oauth2Client,
      config.spreadsheetId,
      config.sheetTitleSnapshot,
      config.maxRows,
    );
  } catch (e) {
    const err = e as { code?: number; name?: string; message?: string };
    if (err.name === "RateLimitedError") {
      return finishWithError(startedAt, "rate_limited", "Google API rate limit");
    }
    if (err.code === 401 || err.code === 403) {
      return finishWithError(startedAt, "auth_error", err.message ?? "Auth failed");
    }
    return finishWithError(
      startedAt,
      "transient_error",
      err.message ?? "Sheet read failed",
    );
  }

  const { headers, rows } = sheetData;

  // Diff columns against last snapshot
  const prevHeaders = config.lastHeadersSnapshot ?? [];
  const diffs = diffColumns(prevHeaders, headers, rows.slice(0, 100));

  // Apply schema changes
  const schemaChanges: NonNullable<SyncRunDetails["schemaChanges"]> = [];
  const columnMapByIndex = new Map(config.columnMap.map((c) => [c.columnIndex, c]));
  const liveFields = new Map(table.fields.map((f) => [f.id, f as unknown as BaseField]));

  for (const diff of diffs) {
    if (diff.type === "added") {
      const mapped = columnMapByIndex.get(diff.columnIndex);
      if (mapped) {
        // Already mapped (user explicitly added this column in the wizard) — skip
        continue;
      }
      // Auto-create a matching BaseField
      const position = (await prisma.baseField.aggregate({
        where: { tableId: table.id, deletedAt: null },
        _max: { position: true },
      }))._max.position ?? -1;
      const created = await prisma.baseField.create({
        data: {
          tableId: table.id,
          name: diff.header || `Column ${diff.columnIndex + 1}`,
          type: inferredToFieldType(diff.inferredType),
          config: buildFieldConfig(diff.inferredType) as unknown as object,
          position: position + 1,
          isPrimary: false,
        },
      });
      liveFields.set(created.id, created as unknown as BaseField);
      columnMapByIndex.set(diff.columnIndex, {
        columnIndex: diff.columnIndex,
        baseFieldId: created.id,
        lastHeader: diff.header,
      });
      schemaChanges.push({
        type: "field_added",
        baseFieldId: created.id,
        columnIndex: diff.columnIndex,
        inferredType: diff.inferredType,
      });
    } else if (diff.type === "renamed") {
      const mapped = columnMapByIndex.get(diff.columnIndex);
      if (!mapped) continue;
      const field = liveFields.get(mapped.baseFieldId);
      if (!field) continue;
      await prisma.baseField.update({
        where: { id: mapped.baseFieldId },
        data: { name: diff.newHeader || field.name },
      });
      mapped.lastHeader = diff.newHeader;
      schemaChanges.push({
        type: "field_renamed",
        baseFieldId: mapped.baseFieldId,
        fromName: diff.oldHeader,
        toName: diff.newHeader,
      });
    } else if (diff.type === "stale") {
      const mapped = columnMapByIndex.get(diff.columnIndex);
      if (!mapped) continue;
      await prisma.baseField.update({
        where: { id: mapped.baseFieldId },
        data: { isStale: true },
      });
      schemaChanges.push({
        type: "field_marked_stale",
        baseFieldId: mapped.baseFieldId,
        columnIndex: diff.columnIndex,
      });
    }
  }

  // Upsert records keyed on keyColumnIndex (last-row-wins — FR-006b)
  const skipSamples: NonNullable<SyncRunDetails["skipSamples"]> = [];
  const keyToLastRow = new Map<string, { rowIndex: number; row: string[] }>();
  let rowsSkipped = 0;

  rows.forEach((row, rowIndex) => {
    const key = (row[config.keyColumnIndex] ?? "").toString().trim();
    if (key === "") {
      rowsSkipped++;
      if (skipSamples.length < MAX_SKIP_SAMPLES) {
        skipSamples.push({ rowIndex: rowIndex + 2, reason: "empty_key" });
      }
      return;
    }
    if (keyToLastRow.has(key)) {
      // earlier occurrence becomes a skip sample
      const prev = keyToLastRow.get(key)!;
      rowsSkipped++;
      if (skipSamples.length < MAX_SKIP_SAMPLES) {
        skipSamples.push({
          rowIndex: prev.rowIndex + 2,
          key,
          reason: "duplicate_key",
        });
      }
    }
    keyToLastRow.set(key, { rowIndex, row });
  });

  // Find existing records matching any key in the sheet
  const keyFieldMap = columnMapByIndex.get(config.keyColumnIndex);
  if (!keyFieldMap) {
    return finishWithError(startedAt, "error", "Key column is not mapped to a BaseField");
  }
  const keyFieldId = keyFieldMap.baseFieldId;

  const allKeys = Array.from(keyToLastRow.keys());
  const existingRecords = await findRecordsByKey(prisma, table.id, keyFieldId, allKeys);
  const existingByKey = new Map(
    existingRecords.map((r) => {
      const val = (r.values as Record<string, FieldValue>)[keyFieldId];
      return [typeof val === "string" ? val : String(val ?? ""), r];
    }),
  );

  let rowsUpserted = 0;
  let rowsUnchanged = 0;

  // Build upsert operations
  const upsertOps: Array<
    | { kind: "update"; id: string; values: Record<string, FieldValue> }
    | { kind: "create"; values: Record<string, FieldValue> }
  > = [];
  for (const [key, { row }] of keyToLastRow) {
    const values = rowToValues(row, config.columnMap, liveFields);
    if (Object.keys(values).length === 0) continue;
    const existing = existingByKey.get(key);
    if (existing) {
      const existingValues = (existing.values ?? {}) as Record<string, FieldValue>;
      const same = Object.entries(values).every(
        ([k, v]) => JSON.stringify(existingValues[k] ?? null) === JSON.stringify(v ?? null),
      );
      if (same) {
        rowsUnchanged++;
        continue;
      }
      upsertOps.push({ kind: "update", id: existing.id, values });
    } else {
      upsertOps.push({ kind: "create", values });
    }
  }

  // Execute upserts in batches of 100
  for (let i = 0; i < upsertOps.length; i += 100) {
    const batch = upsertOps.slice(i, i + 100);
    await prisma.$transaction(
      batch.map((op) => {
        if (op.kind === "update") {
          const row = existingRecords.find((r) => r.id === op.id);
          const merged = {
            ...((row?.values ?? {}) as Record<string, FieldValue>),
            ...op.values,
          };
          return prisma.baseRecord.update({
            where: { id: op.id },
            data: { values: merged as unknown as object },
          });
        }
        return prisma.baseRecord.create({
          data: {
            tableId: table.id,
            values: op.values as unknown as object,
            createdById: mapping.integration.createdById,
          },
        });
      }),
    );
    rowsUpserted += batch.length;
  }

  // Apply onMissing strategy
  let rowsSoftDeleted = 0;
  if (config.onMissing === "soft_delete") {
    const existingAllKeys = new Set(allKeys);
    const allTableRecords = await prisma.baseRecord.findMany({
      where: { tableId: table.id, deletedAt: null },
      select: { id: true, values: true },
    });
    const toDelete: string[] = [];
    for (const r of allTableRecords) {
      const val = (r.values as Record<string, FieldValue>)[keyFieldId];
      const key = typeof val === "string" ? val : String(val ?? "");
      if (!existingAllKeys.has(key)) {
        toDelete.push(r.id);
      }
    }
    if (toDelete.length > 0) {
      await prisma.baseRecord.updateMany({
        where: { id: { in: toDelete } },
        data: { deletedAt: new Date() },
      });
      rowsSoftDeleted = toDelete.length;
    }
  }

  // Persist new lastHeadersSnapshot + lastSyncAt
  const newConfig: PullMappingConfig = {
    ...config,
    lastHeadersSnapshot: headers,
    columnMap: Array.from(columnMapByIndex.values()).sort(
      (a, b) => a.columnIndex - b.columnIndex,
    ),
  };
  await prisma.integrationMapping.update({
    where: { id: mappingId },
    data: { config: newConfig as unknown as object, lastSyncAt: new Date() },
  });

  const finishedAt = new Date();
  const status: SyncRunDetails["status"] =
    rowsSkipped > 0 && upsertOps.length > 0 ? "partial" : rowsSkipped > 0 ? "partial" : "ok";

  return {
    status,
    direction: "pull",
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    rowsRead: rows.length,
    rowsUpserted,
    rowsUnchanged,
    rowsSoftDeleted,
    rowsSkipped,
    skipSamples: skipSamples.length > 0 ? skipSamples : undefined,
    schemaChanges: schemaChanges.length > 0 ? schemaChanges : undefined,
  };
}

// ─── helpers ────────────────────────────────────────────────

function finishWithError(
  startedAt: Date,
  status: SyncRunDetails["status"],
  errorMessage: string,
): SyncRunDetails {
  const finishedAt = new Date();
  return {
    status,
    direction: "pull",
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    rowsRead: 0,
    rowsUpserted: 0,
    rowsUnchanged: 0,
    rowsSkipped: 0,
    errorMessage,
  };
}

function inferredToFieldType(inferred: InferredFieldType): FieldType {
  return inferred;
}

function buildFieldConfig(inferred: InferredFieldType): FieldTypeConfig {
  switch (inferred) {
    case "text":
      return { type: "text" };
    case "long_text":
      return { type: "long_text" };
    case "number":
      return { type: "number" };
    case "date":
      return { type: "date" };
    case "datetime":
      return { type: "datetime" };
    case "checkbox":
      return { type: "checkbox" };
  }
}

function rowToValues(
  row: string[],
  columnMap: PullMappingConfig["columnMap"],
  liveFields: Map<string, BaseField>,
): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  for (const mapping of columnMap) {
    const field = liveFields.get(mapping.baseFieldId);
    if (!field || field.deletedAt || field.isStale) continue;
    const cell = row[mapping.columnIndex];
    if (cell === undefined || cell === null || cell === "") {
      continue;
    }
    const coerced = coerceCell(String(cell), field.type);
    if (coerced !== null) values[field.id] = coerced;
  }
  return values;
}

function coerceCell(raw: string, type: FieldType): FieldValue {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  switch (type) {
    case "text":
    case "long_text":
      return trimmed;
    case "number": {
      const n = Number(trimmed);
      return Number.isFinite(n) ? n : null;
    }
    case "checkbox": {
      const low = trimmed.toLowerCase();
      if (["true", "yes", "1"].includes(low)) return true;
      if (["false", "no", "0"].includes(low)) return false;
      return null;
    }
    case "date":
    case "datetime": {
      const ts = Date.parse(trimmed);
      return Number.isNaN(ts) ? null : new Date(ts).toISOString();
    }
    default:
      return trimmed;
  }
}

async function findRecordsByKey(
  prisma: PrismaClient,
  tableId: string,
  keyFieldId: string,
  keys: string[],
): Promise<Array<{ id: string; values: unknown }>> {
  if (keys.length === 0) return [];
  const records = await prisma.baseRecord.findMany({
    where: {
      tableId,
      deletedAt: null,
      OR: keys.map((k) => ({
        values: {
          path: [keyFieldId],
          equals: k,
        } as Prisma.JsonFilter,
      })),
    },
    select: { id: true, values: true },
  });
  return records;
}

// Prevent unused import warning for types
const _unused: unknown = (null as unknown) as FieldTypeConfig;
void _unused;
