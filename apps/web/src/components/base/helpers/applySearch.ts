// 058 US 2 — client-side quick search. Matches against rendered text +
// per-record source metadata per research.md Decision 2.
import type { BaseField, FieldDisplayContext, ProjectedRecord } from "@axon/shared-types";
import { formatFieldDisplayText } from "@axon/shared-types";

const MAX_VISIBLE = 500;

export function applySearch(
  records: ProjectedRecord[],
  query: string,
  visibleFields: BaseField[],
  labels?: FieldDisplayContext,
): { records: ProjectedRecord[]; truncated: number } {
  const q = query.trim().toLowerCase();
  if (!q) return { records, truncated: 0 };

  const matches: ProjectedRecord[] = [];
  for (const r of records) {
    const hay = buildSearchableText(r, visibleFields, labels).toLowerCase();
    if (hay.includes(q)) {
      matches.push(r);
      if (matches.length >= MAX_VISIBLE) {
        // Count remaining to surface "+N more"
        let extra = 0;
        for (let i = records.indexOf(r) + 1; i < records.length; i++) {
          if (buildSearchableText(records[i]!, visibleFields, labels).toLowerCase().includes(q)) extra++;
        }
        return { records: matches, truncated: extra };
      }
    }
  }
  return { records: matches, truncated: 0 };
}

function buildSearchableText(record: ProjectedRecord, fields: BaseField[], labels?: FieldDisplayContext): string {
  const parts: string[] = [];
  for (const f of fields) {
    parts.push(formatFieldDisplayText(record.values[f.id], f, labels));
  }
  if (record.sourceEntityName) parts.push(record.sourceEntityName);
  if (record.sourceType) parts.push(record.sourceType);
  return parts.join(" ");
}

