/** Run with:  npx tsx --test apps/web/src/lib/__tests__/unarchive-copy.test.ts */
import test from "node:test";
import assert from "node:assert/strict";
import {
  restoreAccessTitle,
  restoreAccessDescription,
  restoreAccessWarning,
  restoredSummary,
  restoredReminder,
  unrestorableMembershipsNotice,
} from "../unarchive-copy.js";

test("title frames the action as restoring access, never undoing archive", () => {
  const title = restoreAccessTitle("Sara Ahmed");
  assert.ok(title.includes("Sara Ahmed"));
  assert.ok(/restore/i.test(title));
  assert.ok(!/undo/i.test(title));
});

test("description names the user and mentions signing in again", () => {
  const description = restoreAccessDescription("Sara Ahmed");
  assert.ok(description.includes("Sara Ahmed"));
  assert.ok(/sign in again/i.test(description));
});

test("warning states reassigned work stays with the recipient, not undone", () => {
  const warning = restoreAccessWarning("Sara Ahmed");
  assert.ok(/stays with them/i.test(warning));
  assert.ok(/not a full undo/i.test(warning));
  assert.ok(!/delete/i.test(warning));
});

test("warning states assistant / MCP connections stay revoked and must be reconnected", () => {
  const warning = restoreAccessWarning("Sara Ahmed");
  assert.ok(/mcp/i.test(warning));
  assert.ok(/stay\s*revoked/i.test(warning));
  assert.ok(/reconnected/i.test(warning));
});

test("restored summary pluralizes membership counts correctly", () => {
  assert.equal(restoredSummary(1, 0), "1 workspace membership and 0 company memberships restored.");
  assert.equal(restoredSummary(2, 1), "2 workspace memberships and 1 company membership restored.");
  assert.equal(restoredSummary(0, 0), "0 workspace memberships and 0 company memberships restored.");
});

test("post-restore reminder repeats both surprises and never says delete", () => {
  const reminder = restoredReminder();
  assert.ok(/stays with whoever/i.test(reminder));
  assert.ok(/revoked/i.test(reminder));
  assert.ok(!/delete/i.test(reminder));
});

test("unrestorable memberships notice states the count could not be restored automatically and asks for a manual re-add", () => {
  const notice = unrestorableMembershipsNotice(3);
  assert.ok(notice.includes("3"));
  assert.ok(/could not be restored automatically/i.test(notice));
  assert.ok(/re-add/i.test(notice));
  assert.ok(/by hand/i.test(notice));
  assert.ok(!/delete/i.test(notice));
});

test("unrestorable memberships notice pluralizes correctly for a single membership", () => {
  const notice = unrestorableMembershipsNotice(1);
  assert.ok(notice.includes("1 workspace/company membership "));
  assert.ok(!/memberships/i.test(notice));
});
