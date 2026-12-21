// 058 US 4 — serialise a view's filtered + sorted + visible records to CSV.
// Uses papaparse (already installed) for RFC 4180 escaping.
import Papa from "papaparse";
import type { BaseField, ProjectedRecord } from "@axon/shared-types";
import { csvText, formatFieldDisplayText, type FieldDisplayContext } from "@axon/shared-types";
import { api } from "../../../lib/api-client";

/**
 * Optional lookup table for relation field cell rendering. Keyed by
 * `<fieldId>:<targetRecordId>` → human-readable label (typically the target
 * table's primary field value). When present, relation cells render the
 * label(s) instead of the raw record id(s).
 */
export type RelationLabelLookup = Record<string, string>;

export function recordsToCsv(
  fields: BaseField[],
  records: ProjectedRecord[],
  relationLabels?: RelationLabelLookup,
  userLabels?: Record<string, string>,
): string {
  const ctx: FieldDisplayContext = {
    ...(relationLabels ? { relationLabels } : {}),
    ...(userLabels ? { userLabels } : {}),
  };
  const header = fields.map((f) => f.name);
  const rows = records.map((r) =>
    fields.map((f) => formatFieldDisplayText(r.values[f.id], f, ctx)),
  );
  return Papa.unparse([header, ...rows].map((row) => row.map(csvText)));
}

export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Walk the records' relation fields, fetch each target table's records once,
 * and build a `<relationFieldId>:<targetId> → label` map keyed on the target
 * table's primary-field value. Records that can't be resolved (target table
 * grew past 5,000 rows, or the target was hard-deleted) fall back to the raw
 * id at render time.
 *
 * Skips many_to_many relations — those values live in BaseRecordLink, not in
 * the source record's values JSON.
 */
export async function buildRelationLabelLookup(
  fields: BaseField[],
  records: ProjectedRecord[],
): Promise<RelationLabelLookup> {
  const out: RelationLabelLookup = {};
  const relFields = fields.filter((f) => f.type === "relation");
  if (relFields.length === 0) return out;

  // For each target table, collect the union of referenced ids across every
  // relation field that points at it so we make one fetch per target table.
  const idsByTarget = new Map<
    string,
    { fieldIds: string[]; ids: Set<string> }
  >();
  for (const rf of relFields) {
    const cfg = rf.config as { type: "relation"; targetTableId?: string; cardinality?: string };
    if (!cfg.targetTableId || cfg.cardinality === "many_to_many") continue;
    const slot = idsByTarget.get(cfg.targetTableId) ?? { fieldIds: [], ids: new Set<string>() };
    slot.fieldIds.push(rf.id);
    for (const r of records) {
      const v = r.values[rf.id];
      if (typeof v === "string") slot.ids.add(v);
      else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") slot.ids.add(x);
    }
    idsByTarget.set(cfg.targetTableId, slot);
  }

  for (const [targetTableId, slot] of idsByTarget) {
    if (slot.ids.size === 0) continue;
    try {
      const table = await api.get<{ primaryFieldId: string | null }>(
        `/base-tables/${targetTableId}`,
      );
      const primaryFieldId = table.primaryFieldId;
      if (!primaryFieldId) continue;
      const page = await api.get<{
        items: Array<{ id: string; values: Record<string, unknown> }>;
      }>(`/base-tables/${targetTableId}/records?limit=5000`);
      const labelById = new Map<string, string>();
      for (const r of page.items) {
        if (!slot.ids.has(r.id)) continue;
        const raw = r.values?.[primaryFieldId];
        if (raw !== null && raw !== undefined && raw !== "") {
          labelById.set(r.id, String(raw));
        }
      }
      for (const fid of slot.fieldIds) {
        for (const [id, label] of labelById) out[`${fid}:${id}`] = label;
      }
    } catch {
      // Best-effort — if a target fetch fails, raw ids will surface for that table.
    }
  }
  return out;
}
