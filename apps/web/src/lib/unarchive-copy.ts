/**
 * Copy for the un-archive ("restore access") confirmation dialog, pulled out
 * of UnarchiveUserDialog.tsx into a pure module — mirroring how
 * archive-categories.ts holds the archive flow's copy — so the two
 * surprising sentences here are asserted by a test instead of only living
 * inside JSX nobody exercises.
 *
 * Those two sentences: work handed to someone else during archiving stays
 * with them (it is not handed back), and assistant / MCP connections stay
 * revoked (they must be reconnected). See
 * __tests__/UnarchiveUserDialog.render.test.tsx for why a render test alone
 * can't catch a wording regression here — renderToString cannot see inside
 * Radix's Portal, so this module plus __tests__/unarchive-copy.test.ts is
 * what actually verifies the words shown to an admin.
 *
 * Frame the action as restoring access, never as undoing the archive — it is
 * not a full undo, and the copy must not imply one.
 */

export function restoreAccessTitle(userName: string): string {
  return `Restore access for ${userName}`;
}

export function restoreAccessDescription(userName: string): string {
  return `${userName} will be able to sign in again, and the workspaces and companies that archiving removed them from will be restored.`;
}

export function restoreAccessWarning(userName: string): string {
  return (
    `This is not a full undo. Work that was handed to someone else while ${userName} was archived ` +
    `stays with them — it is not handed back. And ${userName}'s assistant / MCP connections stay ` +
    `revoked; they must be reconnected separately.`
  );
}

export function restoredSummary(workspacesRestored: number, companiesRestored: number): string {
  const ws = `${workspacesRestored} workspace membership${workspacesRestored === 1 ? "" : "s"}`;
  const co = `${companiesRestored} company membership${companiesRestored === 1 ? "" : "s"}`;
  return `${ws} and ${co} restored.`;
}

export function restoredReminder(): string {
  return "Reassigned work stays with whoever it was handed to, and their assistant / MCP connections are still revoked until reconnected.";
}

/**
 * Shown only when the un-archive response's unrestorableMemberships count is
 * non-zero. Covers a case the restore itself cannot resolve: some of this
 * user's workspace/company memberships are still inactive after the restore
 * ran — either because an admin deliberately deactivated them before
 * archiving, or because they were archived before the archivedAt marker
 * existed and unarchiveUser can only restore marked rows. Either way, the
 * count alone can't tell an admin which, so the copy asks for a manual
 * check rather than implying the restore is complete or guessing at a fix.
 */
export function unrestorableMembershipsNotice(count: number): string {
  const membership = count === 1 ? "membership" : "memberships";
  const pronoun = count === 1 ? "it" : "them";
  return (
    `${count} workspace/company ${membership} could not be restored automatically. ` +
    `An admin needs to review and re-add ${pronoun} by hand if access should return.`
  );
}
