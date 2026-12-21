/**
 * Run with:
 *   npx tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/src/lib/__tests__/archival-audit-summary.test.ts
 * Uses node:test so apps/web needs no test-runner dependency.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { summarizeAuditDetail } from "../archival-audit-summary.js";

test("archive summary names each recipient and count", () => {
  const s = summarizeAuditDetail("ARCHIVE", {
    categories: [
      { category: "tasks", toUserId: "u1", toEmail: "mona@co", reassigned: 47, skipped: 9,
        workspacesRecipientCannotReach: ["Marketing"] },
    ],
    workspacesDelisted: 4,
    companiesDelisted: 1,
  });
  assert.ok(s.includes("47"));
  assert.ok(s.includes("mona@co"));
  assert.ok(s.includes("9"), "must surface skipped items, not hide them");
});

test("unreachable workspaces surface even when nothing was skipped", () => {
  // The archive writer today only populates workspacesRecipientCannotReach
  // when skipped > 0, but that's an invariant enforced in a different
  // module (apps/api) with nothing here keeping the two in step. The
  // summary must not rely on it: if a category ever ships with skipped: 0
  // and a non-empty unreachable list, the hint still has to render, not
  // vanish because it lived inside a `skipped > 0` branch.
  const s = summarizeAuditDetail("ARCHIVE", {
    categories: [
      { category: "tasks", toUserId: "u1", toEmail: "mona@co", reassigned: 47, skipped: 0,
        workspacesRecipientCannotReach: ["Marketing"] },
    ],
    workspacesDelisted: 0,
    companiesDelisted: 0,
  });
  assert.ok(s.includes("47"));
  assert.ok(s.includes("mona@co"));
  assert.ok(s.includes("Marketing"), "unreachable workspace must not vanish when skipped is 0");
});

test("archive with no reassignments says everything stayed", () => {
  const s = summarizeAuditDetail("ARCHIVE", {
    categories: [], workspacesDelisted: 2, companiesDelisted: 0,
  });
  assert.match(s, /nothing reassigned|stayed/i);
});

test("partial archive names orphaned categories as orphaned, not by omission", () => {
  // Sara archived with only `tasks` ticked: pages, projects, diagrams stayed
  // with her but the stored detail has no list of what she held — it can
  // only record orphaning by absence. The summary must say so explicitly
  // rather than let the reader infer it from the categories that are missing.
  const s = summarizeAuditDetail("ARCHIVE", {
    categories: [
      { category: "tasks", toUserId: "u1", toEmail: "mona@co", reassigned: 47, skipped: 0,
        workspacesRecipientCannotReach: [] },
    ],
    workspacesDelisted: 0,
    companiesDelisted: 0,
  });
  assert.match(
    s,
    /any category not listed.*stayed with the archived user/i,
    "a partial archive must call out orphaned categories explicitly",
  );
});

test("nothing-reassigned archive does not also carry the orphan clause", () => {
  // The categories:[] case already has its own sentence ("Nothing
  // reassigned — everything stayed with the archived user"); appending the
  // partial-archive orphan clause on top of that would read oddly ("nothing
  // reassigned... any category not listed stayed...").
  const s = summarizeAuditDetail("ARCHIVE", {
    categories: [], workspacesDelisted: 0, companiesDelisted: 0,
  });
  assert.doesNotMatch(s, /any category not listed/i);
});

test("skipped and unreachable-workspaces combine into one parenthetical, not two adjacent ones", () => {
  // Lifting the unreachable-workspaces clause out of the `skipped > 0`
  // branch left two adjacent parentheticals: "...to mona@co (9 skipped —
  // left with the archived user) (recipient may not reach: Marketing)".
  // Both facts must still appear independently, but joined into a single
  // parenthetical when both are present.
  const s = summarizeAuditDetail("ARCHIVE", {
    categories: [
      { category: "tasks", toUserId: "u1", toEmail: "mona@co", reassigned: 47, skipped: 9,
        workspacesRecipientCannotReach: ["Marketing"] },
    ],
    workspacesDelisted: 4,
    companiesDelisted: 1,
  });
  assert.match(
    s,
    /\(9 skipped — left with the archived user; recipient may not reach: Marketing\)/,
    "both facts must be joined into a single parenthetical",
  );
  assert.doesNotMatch(s, /\)\s*\(/, "must not render as two adjacent parentheticals");
});

test("un-archive summary reports restored counts", () => {
  const s = summarizeAuditDetail("UNARCHIVE", {
    workspacesRestored: 4, companiesRestored: 1, unrestorableMemberships: 0,
  });
  assert.ok(s.includes("4"));
});

test("un-archive surfaces memberships that could not be restored", () => {
  const s = summarizeAuditDetail("UNARCHIVE", {
    workspacesRestored: 0, companiesRestored: 0, unrestorableMemberships: 3,
  });
  assert.match(s, /3/);
  assert.match(s, /could not|not restored|manual/i);
});
