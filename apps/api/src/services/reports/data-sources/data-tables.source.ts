import type { PrismaClient } from "@prisma/client";
import type {
  WidgetConfig,
  NumberTileEnhanced,
  BarChartData,
  LineChartData,
  DataTableData,
  FieldType,
} from "@axon/shared-types";
import type { MetricOptions } from "./projects.source.js";
import { tableOpens } from "../../base/table-access.js";

// ─── Helpers ──────────────────────────────────────────────────

function getDateRange(config: WidgetConfig): { gte?: Date; lte?: Date } {
  if (config.timeRange.from && config.timeRange.to) {
    return { gte: new Date(config.timeRange.from), lte: new Date(config.timeRange.to) };
  }
  const presetDays: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90, "365d": 365 };
  const days = presetDays[config.timeRange.preset ?? "30d"];
  if (!days) return {};
  return { gte: new Date(Date.now() - days * 86400000) };
}

function getPeriods(config: WidgetConfig) {
  const range = getDateRange(config);
  if (!range.gte) return { current: null, previous: null, days: 0 };
  const lte = range.lte ?? new Date();
  const ms = lte.getTime() - range.gte.getTime();
  const days = Math.max(1, Math.ceil(ms / 86400000));
  return {
    current: { gte: range.gte, lte },
    previous: { gte: new Date(range.gte.getTime() - ms), lte: new Date(range.gte.getTime() - 1) },
    days,
  };
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number" && isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v))) return Number(v);
  return null;
}

function asDate(v: unknown): Date | null {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === "string") {
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === "number") {
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function asLabel(v: unknown): string {
  if (v === null || v === undefined || v === "") return "(empty)";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Fields whose values are chosen from a list, calculated with, or ids; the rest is text that people typed. */
const FIXED_LABEL_FIELDS: ReadonlySet<string> = new Set<FieldType>([
  "number", "date", "datetime", "checkbox", "select", "multi_select", "user", "relation",
]);

const SYSTEM_FIELD_CREATED = "__createdAt";
const SYSTEM_FIELD_UPDATED = "__updatedAt";

function isSystemDateField(fieldId: string | undefined): fieldId is "__createdAt" | "__updatedAt" {
  return fieldId === SYSTEM_FIELD_CREATED || fieldId === SYSTEM_FIELD_UPDATED;
}

/**
 * Resolves the chosen date dimension for the widget.
 * Returns either a Prisma where fragment (system fields) or a value-extractor for
 * custom date/datetime fields living in the JSON `values` blob.
 */
function resolveDateDimension(
  config: WidgetConfig,
  fieldById: Map<string, { id: string; type: string }>,
): {
  kind: "prisma";
  column: "createdAt" | "updatedAt";
} | {
  kind: "values";
  fieldId: string;
} {
  const id = config.dataTableDateFieldId;
  if (!id || id === SYSTEM_FIELD_CREATED) return { kind: "prisma", column: "createdAt" };
  if (id === SYSTEM_FIELD_UPDATED) return { kind: "prisma", column: "updatedAt" };
  const field = fieldById.get(id);
  if (!field || (field.type !== "date" && field.type !== "datetime")) {
    return { kind: "prisma", column: "createdAt" };
  }
  return { kind: "values", fieldId: id };
}

/**
 * Helper: pick the canonical date for a record according to the chosen dimension.
 */
function pickDate(
  dimension: { kind: "prisma"; column: "createdAt" | "updatedAt" } | { kind: "values"; fieldId: string },
  rec: { createdAt: Date; updatedAt: Date; values?: unknown },
): Date | null {
  if (dimension.kind === "prisma") {
    return dimension.column === "updatedAt" ? rec.updatedAt : rec.createdAt;
  }
  const v = (rec.values as Record<string, unknown> | null)?.[dimension.fieldId];
  return asDate(v);
}

/**
 * Build the Prisma where time-filter for system-field dimensions; for custom fields
 * we don't filter in SQL — caller must post-filter.
 */
function timeWhere(
  dimension: ReturnType<typeof resolveDateDimension>,
  range: { gte?: Date; lte?: Date },
): Record<string, unknown> {
  if (!range.gte) return {};
  if (dimension.kind === "prisma") {
    return { [dimension.column]: range };
  }
  return {};
}

/**
 * Filter an in-memory list of records by the time range using the dimension's value.
 * No-op when dimension is system (records were already filtered in SQL).
 */
function postFilterByDimension<T extends { createdAt: Date; updatedAt: Date; values?: unknown }>(
  records: T[],
  dimension: ReturnType<typeof resolveDateDimension>,
  range: { gte?: Date; lte?: Date },
): T[] {
  if (!range.gte) return records;
  if (dimension.kind === "prisma") return records;
  return records.filter((r) => {
    const d = pickDate(dimension, r);
    if (!d) return false;
    if (range.gte && d < range.gte) return false;
    if (range.lte && d > range.lte) return false;
    return true;
  });
}

// ─── Main entry ───────────────────────────────────────────────

export async function queryDataTableMetric(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  config: WidgetConfig,
  options: MetricOptions = {},
): Promise<unknown> {
  const tableId = config.dataTableId;
  if (!tableId) throw new Error("dataTableId is required for data_tables source");

  const table = await prisma.baseTable.findFirst({
    where: { id: tableId, workspaceId, deletedAt: null },
    include: {
      fields: {
        where: { deletedAt: null },
        orderBy: { position: "asc" },
      },
    },
  });
  if (!table || !(await tableOpens(prisma, userId, table.id))) throw new Error("Data table not found");

  const fields = table.fields;
  const fieldById = new Map(fields.map((f) => [f.id, { id: f.id, type: f.type }]));

  const dateRange = getDateRange(config);
  const dimension = resolveDateDimension(config, fieldById);
  const dateFilter = timeWhere(dimension, dateRange);
  const dimensionLabel =
    dimension.kind === "prisma"
      ? dimension.column === "updatedAt" ? "updated" : "created"
      : (table.fields.find((f) => f.id === dimension.fieldId)?.name ?? "date");

  switch (config.metric) {
    case "record_count": {
      const baseWhere = { tableId, deletedAt: null, ...dateFilter };
      // A collected date cannot be filtered in SQL, so the records are read, once for all periods below.
      const all = dimension.kind === "prisma" ? [] : await prisma.baseRecord.findMany({
        where: { tableId, deletedAt: null },
        select: { createdAt: true, updatedAt: true, values: true },
      });
      const value = dimension.kind === "prisma"
        ? await prisma.baseRecord.count({ where: baseWhere })
        : postFilterByDimension(all, dimension, dateRange).length;

      const { current, previous, days } = getPeriods(config);
      const sparkline: number[] = [];
      if (current && !options.withoutTrendLine) {
        const step = Math.max(1, Math.ceil(days / 30));
        let cursor = new Date(current.gte);
        while (cursor <= current.lte && sparkline.length < 30) {
          const dayEnd = new Date(Math.min(cursor.getTime() + step * 86400000 - 1, current.lte.getTime()));
          if (dimension.kind === "prisma") {
            sparkline.push(
              await prisma.baseRecord.count({
                where: { tableId, deletedAt: null, [dimension.column]: { gte: cursor, lte: dayEnd } },
              }),
            );
          } else {
            sparkline.push(postFilterByDimension(all, dimension, { gte: cursor, lte: dayEnd }).length);
          }
          cursor = new Date(dayEnd.getTime() + 1);
        }
      }
      let previousValue: number | null = null;
      if (previous) {
        if (dimension.kind === "prisma") {
          previousValue = await prisma.baseRecord.count({
            where: { tableId, deletedAt: null, [dimension.column]: previous },
          });
        } else {
          previousValue = postFilterByDimension(all, dimension, previous).length;
        }
      }
      let delta: number | null = null;
      let deltaPercent: number | null = null;
      let direction: "up" | "down" | "flat" | "new" = "flat";
      if (previousValue !== null) {
        delta = value - previousValue;
        if (previousValue === 0) direction = value > 0 ? "new" : "flat";
        else {
          deltaPercent = Math.round((delta / previousValue) * 100);
          direction = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
        }
      }
      const tile: NumberTileEnhanced = {
        value,
        label: `${table.name} records (${dimensionLabel})`,
        sparkline,
        previousValue,
        delta,
        deltaPercent,
        direction,
      };
      return tile;
    }

    case "records_by_field": {
      const groupFieldId = config.dataTableGroupFieldId;
      if (!groupFieldId) throw new Error("dataTableGroupFieldId is required");

      const records = postFilterByDimension(
        await prisma.baseRecord.findMany({
          where: { tableId, deletedAt: null, ...dateFilter },
          select: { createdAt: true, updatedAt: true, values: true },
        }),
        dimension,
        dateRange,
      );

      // System date fields → bucket by granularity
      if (isSystemDateField(groupFieldId)) {
        const granularity = config.groupGranularity ?? "day";
        const counts = new Map<string, number>();
        for (const r of records) {
          const d = groupFieldId === SYSTEM_FIELD_UPDATED ? r.updatedAt : r.createdAt;
          const key = bucketKey(d, granularity);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const series = Array.from(counts.entries())
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([label, value]) => ({ label, value }))
          .slice(-30);
        const out: BarChartData = { series };
        return out;
      }

      const groupField = fieldById.get(groupFieldId);
      if (!groupField) throw new Error("Group field not found on this table");
      if (!FIXED_LABEL_FIELDS.has(groupField.type)) options.onTypedLabels?.();

      const counts = new Map<string, number>();
      for (const r of records) {
        const v = (r.values as Record<string, unknown> | null)?.[groupFieldId];
        const key = asLabel(v);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const series = Array.from(counts.entries())
        .map(([label, value]) => ({ label, value }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 25);
      const out: BarChartData = { series };
      return out;
    }

    case "records_over_time": {
      const records = postFilterByDimension(
        await prisma.baseRecord.findMany({
          where: { tableId, deletedAt: null, ...dateFilter },
          select: { createdAt: true, updatedAt: true, values: true },
          orderBy: { createdAt: "asc" },
        }),
        dimension,
        dateRange,
      );
      const granularity = config.groupGranularity ?? "day";
      const buckets = new Map<string, number>();
      for (const r of records) {
        const d = pickDate(dimension, r) ?? r.createdAt;
        const key = bucketKey(d, granularity);
        buckets.set(key, (buckets.get(key) ?? 0) + 1);
      }
      const data = Array.from(buckets.entries())
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([x, y]) => ({ x, y }));
      const out: LineChartData = {
        series: [{ name: `${table.name} (${dimensionLabel})`, data }],
      };
      if (config.targetLine !== undefined) out.targetLine = config.targetLine;
      return out;
    }

    case "value_aggregate": {
      const fieldId = config.dataTableValueFieldId;
      if (!fieldId) throw new Error("dataTableValueFieldId is required");
      const field = fieldById.get(fieldId);
      if (!field) throw new Error("Value field not found on this table");
      const agg = config.dataTableValueAggregation ?? "sum";

      const records = postFilterByDimension(
        await prisma.baseRecord.findMany({
          where: { tableId, deletedAt: null, ...dateFilter },
          select: { createdAt: true, updatedAt: true, values: true },
        }),
        dimension,
        dateRange,
      );

      const values: number[] = [];
      for (const r of records) {
        const raw = (r.values as Record<string, unknown> | null)?.[fieldId];
        const n = asNumber(raw);
        if (n !== null) values.push(n);
      }

      let value = 0;
      if (agg === "count") value = values.length;
      else if (values.length === 0) value = 0;
      else if (agg === "sum") value = values.reduce((a, b) => a + b, 0);
      else if (agg === "avg") value = values.reduce((a, b) => a + b, 0) / values.length;
      else if (agg === "min") value = Math.min(...values);
      else if (agg === "max") value = Math.max(...values);

      value = Math.round(value * 100) / 100;
      const fieldLabel = table.fields.find((f) => f.id === fieldId)?.name ?? "value";
      const tile: NumberTileEnhanced = {
        value,
        label: `${fieldLabel} (${agg})`,
        sparkline: [],
        previousValue: null,
        delta: null,
        deltaPercent: null,
        direction: "flat",
      };
      return tile;
    }

    case "records_table": {
      const visibleFields = fields.slice(0, 8);
      const records = postFilterByDimension(
        await prisma.baseRecord.findMany({
          where: { tableId, deletedAt: null, ...dateFilter },
          orderBy: { createdAt: "desc" },
          take: dimension.kind === "prisma" ? 100 : 1000,
          select: { id: true, values: true, createdAt: true, updatedAt: true },
        }),
        dimension,
        dateRange,
      ).slice(0, 100);
      const columns = [
        ...visibleFields.map((f) => ({ key: f.id, label: f.name })),
        { key: SYSTEM_FIELD_CREATED, label: "Created at" },
        { key: SYSTEM_FIELD_UPDATED, label: "Updated at" },
      ];
      const rows = records.map((r) => {
        const row: Record<string, unknown> = {
          id: r.id,
          [SYSTEM_FIELD_CREATED]: r.createdAt.toISOString(),
          [SYSTEM_FIELD_UPDATED]: r.updatedAt.toISOString(),
        };
        const vals = (r.values as Record<string, unknown> | null) ?? {};
        for (const f of visibleFields) row[f.id] = vals[f.id] ?? null;
        return row;
      });
      const out: DataTableData = { columns, rows };
      return out;
    }

    default:
      throw new Error(`Unsupported metric for data_tables: ${config.metric}`);
  }
}

function bucketKey(d: Date, granularity: "day" | "week" | "month"): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  if (granularity === "month") return `${y}-${m}`;
  if (granularity === "week") {
    const dow = d.getUTCDay();
    const monday = new Date(d);
    monday.setUTCDate(d.getUTCDate() - ((dow + 6) % 7));
    const wm = String(monday.getUTCMonth() + 1).padStart(2, "0");
    const wd = String(monday.getUTCDate()).padStart(2, "0");
    return `${monday.getUTCFullYear()}-${wm}-${wd}`;
  }
  return `${y}-${m}-${day}`;
}
