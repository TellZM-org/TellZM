import type {
  ArchivalAuditAction,
  ArchiveAuditDetail,
  UnarchiveAuditDetail,
} from "@axon/shared-types";
import { CATEGORY_LABELS, type CategoryKey } from "./archive-categories";

/**
 * Render an audit entry's `detail` JSON as a one-line sentence for the audit
 * table. This is the pure part of the audit page, so it's what's tested —
 * the two rules that matter for a compliance review:
 *
 * - Never hide work left behind: a non-zero `skipped` count is always shown,
 *   never summarized away just because most items reassigned cleanly.
 * - Never let silence read as "nothing happened": an archive with zero
 *   reassignments says so in words, and an un-archive with memberships that
 *   could not be restored says those need manual attention.
 */
export function summarizeAuditDetail(
  action: ArchivalAuditAction,
  detail: ArchiveAuditDetail | UnarchiveAuditDetail,
): string {
  // Narrow structurally instead of casting on `action`: if action and detail
  // ever disagree (e.g. a bad row), a cast would let `detail.categories`
  // throw mid-render with no error boundary on this page. Checking the shape
  // itself means the wrong branch is simply never taken.
  if ("categories" in detail) {
    return summarizeArchive(detail);
  }
  return summarizeUnarchive(detail);
}

function categoryLabel(category: CategoryKey): string {
  return CATEGORY_LABELS[category] ?? category;
}

function summarizeArchive(detail: ArchiveAuditDetail): string {
  const parts: string[] = [];

  if (detail.categories.length === 0) {
    parts.push("Nothing reassigned — everything stayed with the archived user");
  } else {
    for (const c of detail.categories) {
      let piece = `${categoryLabel(c.category)}: ${c.reassigned} reassigned to ${c.toEmail}`;

      // Both facts below are independent and must each survive on their
      // own, but when both apply to the same category they describe the
      // same handoff and are combined into a single parenthetical rather
      // than two adjacent ones ("...(9 skipped...) (recipient may not
      // reach...)"), which used to read as disconnected clauses.
      const notes: string[] = [];
      if (c.skipped > 0) {
        notes.push(`${c.skipped} skipped — left with the archived user`);
      }
      // Rendered whenever the array is non-empty, independent of `skipped`.
      // Today the writer only populates this array when skipped > 0, but
      // that invariant lives in a different module (the archive service)
      // with nothing here enforcing it stays that way — relying on it would
      // let an unreachable-workspace hint silently vanish from the summary
      // the moment the two modules drift, which is exactly the failure mode
      // this page exists to prevent.
      if (c.workspacesRecipientCannotReach.length > 0) {
        notes.push(`recipient may not reach: ${c.workspacesRecipientCannotReach.join(", ")}`);
      }
      if (notes.length > 0) {
        piece += ` (${notes.join("; ")})`;
      }

      parts.push(piece);
    }
    // The stored detail records orphaning by absence — categories the admin
    // never ticked simply don't appear above. Without this clause a partial
    // archive silently hides that: "Tasks: 47 reassigned" alone gives no
    // hint that pages, projects and diagrams stayed with the archived user.
    // Orphaning is the interesting line in a compliance review, so it must
    // be stated, not left for the reader to infer from what's missing.
    // Only rendered when at least one category was actually reassigned —
    // the categories:[] branch above already says everything stayed, and
    // this clause would read oddly stacked on top of that.
    parts.push("any category not listed stayed with the archived user");
  }

  if (detail.workspacesDelisted > 0) {
    parts.push(`${detail.workspacesDelisted} workspace membership(s) delisted`);
  }
  if (detail.companiesDelisted > 0) {
    parts.push(`${detail.companiesDelisted} company membership(s) delisted`);
  }

  return parts.join("; ");
}

function summarizeUnarchive(detail: UnarchiveAuditDetail): string {
  const parts: string[] = [
    `${detail.workspacesRestored} workspace(s) restored`,
    `${detail.companiesRestored} compan${detail.companiesRestored === 1 ? "y" : "ies"} restored`,
  ];

  if (detail.unrestorableMemberships > 0) {
    parts.push(
      `${detail.unrestorableMemberships} membership(s) could not be restored automatically — needs manual restoration`,
    );
  }

  return parts.join("; ");
}
