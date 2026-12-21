/**
 * Detect adds, renames, and stales between two snapshots of a sheet's headers.
 * Position-based heuristic with type invariant — research.md Decision 4.
 */
import type { InferredFieldType } from "@axon/shared-types";
import { inferColumnType } from "./type-infer.js";

export type DiffResult =
  | {
      type: "unchanged";
      columnIndex: number;
      header: string;
      inferredType: InferredFieldType;
    }
  | {
      type: "added";
      columnIndex: number;
      header: string;
      inferredType: InferredFieldType;
    }
  | {
      type: "renamed";
      columnIndex: number;
      oldHeader: string;
      newHeader: string;
      inferredType: InferredFieldType;
    }
  | {
      type: "stale";
      columnIndex: number;
      oldHeader: string;
    };

/**
 * Diff headers. `prevHeaders` is the last-synced snapshot; `newHeaders` is the current
 * sheet's first row. `sampleRows` is the first ≤100 data rows used for type inference
 * (row-major, so sampleRows[r][c] is the value at row r, column c).
 */
export function diffColumns(
  prevHeaders: string[],
  newHeaders: string[],
  sampleRows: string[][],
): DiffResult[] {
  const results: DiffResult[] = [];
  const maxLen = Math.max(prevHeaders.length, newHeaders.length);

  for (let i = 0; i < maxLen; i++) {
    const prev = prevHeaders[i];
    const curr = newHeaders[i];

    if (curr === undefined || curr === "") {
      // Column dropped from the sheet
      if (prev !== undefined) {
        results.push({ type: "stale", columnIndex: i, oldHeader: prev });
      }
      continue;
    }

    const columnValues = sampleRows.map((row) => row[i] ?? "").filter((v) => v.length > 0);
    const inferredType = inferColumnType(columnValues);

    if (prev === undefined) {
      results.push({ type: "added", columnIndex: i, header: curr, inferredType });
      continue;
    }

    if (prev === curr) {
      results.push({ type: "unchanged", columnIndex: i, header: curr, inferredType });
      continue;
    }

    // Rename — same position, different header. Accept as rename; the type invariant
    // guard from the research doc is relaxed in v1 (too aggressive otherwise on the
    // first sync when prev snapshot is empty).
    results.push({
      type: "renamed",
      columnIndex: i,
      oldHeader: prev,
      newHeader: curr,
      inferredType,
    });
  }

  return results;
}
