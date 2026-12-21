/**
 * Archiving never deletes. These categories describe *live responsibilities*
 * only — who does the work now. Authorship (createdById / authorId / creatorId)
 * is deliberately absent and must never be added here: reassigning it would
 * make the record lie about who did what.
 *
 * The actual definitions live in @axon/shared-types (packages/shared-types/src/admin.ts)
 * so the API and the web client share one source instead of hand-mirroring —
 * see the comment on CATEGORY_KEYS there for why that matters. This file
 * re-exports them under their original names so nothing else in apps/api
 * needs to change its imports.
 */
export {
  CATEGORY_KEYS,
  type CategoryKey,
  type Holdings,
  type CategoryOutcome,
  type ArchiveResult,
  type UnarchiveResult,
} from "@axon/shared-types";
