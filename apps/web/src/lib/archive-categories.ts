import { CATEGORY_KEYS, type CategoryKey } from "@axon/shared-types";

/**
 * Categories of "live responsibility" that an admin can hand over when
 * archiving a departing user. `CATEGORY_ORDER` is CATEGORY_KEYS from
 * @axon/shared-types (also used server-side by ArchiveUserSchema and by
 * apps/api/src/services/admin/user-archival.types.ts) — not a second,
 * hand-copied array. A category added or renamed there now fails the build
 * here instead of silently going unlabeled or out of sync, which is exactly
 * the class of bug that let `blockedWorkspaces` ship as a stale field name
 * on the client after the server renamed it.
 *
 * Archiving never deletes anything. Any category the admin does not tick
 * stays exactly where it is, still attributed to the archived user as a
 * former member — see orphanNotice below, which is shown against every
 * unticked row so that outcome is a visible, deliberate choice rather than
 * something that happens by omission.
 */
export const CATEGORY_ORDER = CATEGORY_KEYS;

export type { CategoryKey };

export const CATEGORY_LABELS: Record<CategoryKey, string> = {
  tasks: "Tasks & assignments",
  pages: "Pages",
  diagrams: "Diagrams & whiteboards",
  projects: "Project ownership",
  teams: "Teams led",
  processes: "Processes owned",
  routines: "Routines",
};

/** Shown against every unticked row, so orphaning is a visible choice. */
export function orphanNotice(userName: string): string {
  return `Stays with ${userName}, marked former member`;
}
