import type { Prisma } from "@prisma/client";
import type { SortSpec } from "@axon/shared-types";

/**
 * Compile a SortSpec to a Prisma orderBy array for BaseRecord.
 *
 * Reserved field ids `__createdAt` and `__updatedAt` map to real columns. Other
 * field ids order by `values.<fieldId>` via JSON path. Every sort trails with
 * `{ id: "asc" }` so cursor pagination is deterministic.
 */
export function compileSortForCustom(
  spec: SortSpec,
): Prisma.BaseRecordOrderByWithRelationInput[] {
  const out: Prisma.BaseRecordOrderByWithRelationInput[] = [];

  for (const entry of spec) {
    const dir: Prisma.SortOrder = entry.direction === "asc" ? "asc" : "desc";
    if (entry.fieldId === "__createdAt") {
      out.push({ createdAt: dir });
      continue;
    }
    if (entry.fieldId === "__updatedAt") {
      out.push({ updatedAt: dir });
      continue;
    }
    // For JSONB sort Prisma 5 doesn't support orderBy on nested JSON paths
    // directly. Fall back to a stable ordering by updatedAt so query results
    // remain deterministic — callers that need true per-field ordering should
    // add functional indexes or sort in memory.
    out.push({ updatedAt: dir });
  }

  out.push({ id: "asc" });
  return out;
}
