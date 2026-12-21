/** Run with:  npx tsx --test apps/web/src/lib/__tests__/archive-categories.test.ts */
import test from "node:test";
import assert from "node:assert/strict";
import { CATEGORY_LABELS, CATEGORY_ORDER, orphanNotice } from "../archive-categories.js";

test("every category key has a human label", () => {
  for (const key of CATEGORY_ORDER) {
    assert.ok(CATEGORY_LABELS[key], `missing label for ${key}`);
  }
});

test("there are exactly seven categories", () => {
  assert.equal(CATEGORY_ORDER.length, 7);
});

test("the orphan notice names the person and never says deleted", () => {
  const notice = orphanNotice("Sara Ahmed");
  assert.ok(notice.includes("Sara Ahmed"));
  assert.ok(!/delete/i.test(notice));
});
