/**
 * Run with:  npx tsx --test apps/web/src/components/routines/__tests__/routineDates.test.ts
 * Uses node:test so apps/web needs no test-runner dependency.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { dayKeyIn, isOverdueIn, isTodayIn, isWithinWeekIn } from "../routineDates.js";

test("the same instant is a different calendar day in different zones", () => {
  // 22:00 UTC on 2 Aug is already 01:00 on 3 Aug in Riyadh (+03).
  // This is the assertion that would have caught the live three-hour offset:
  // every workspace holds the unset "UTC" default while routines run on
  // Asia/Riyadh, so "today" computed in the wrong zone is a whole day out for
  // three hours of every day.
  const at = new Date("2026-08-02T22:00:00Z");
  assert.equal(dayKeyIn("UTC", at), "2026-08-02");
  assert.equal(dayKeyIn("Asia/Riyadh", at), "2026-08-03");
});

test("day keys are ISO-ordered so they compare as strings", () => {
  const early = dayKeyIn("UTC", new Date("2026-01-02T00:00:00Z"));
  const late = dayKeyIn("UTC", new Date("2026-11-30T00:00:00Z"));
  assert.ok(early < late, `${early} should sort before ${late}`);
  assert.match(early, /^\d{4}-\d{2}-\d{2}$/);
});

test("an unknown timezone degrades to UTC rather than throwing", () => {
  // A bad stored value must not take the page down; an approximate filter beats
  // an absent one.
  const at = new Date("2026-08-02T22:00:00Z");
  assert.equal(dayKeyIn("Not/AZone", at), "2026-08-02");
});

test("today is today, and neither overdue nor absent", () => {
  const now = new Date().toISOString();
  assert.equal(isTodayIn("UTC", now), true);
  assert.equal(isOverdueIn("UTC", now), false);
});

test("overdue compares by calendar day, not by instant", () => {
  // A routine due earlier TODAY is not overdue — it is due today. Comparing
  // instants would flip it to overdue the moment its time passed, which is not
  // what "overdue" means on a daily list.
  const earlierToday = new Date(Date.now() - 60 * 1000).toISOString();
  assert.equal(isOverdueIn("UTC", earlierToday), false);

  const yesterday = new Date(Date.now() - 36 * 3600 * 1000).toISOString();
  assert.equal(isOverdueIn("UTC", yesterday), true);
});

test("this week includes today and the next seven days, excluding the past", () => {
  const inThree = new Date(Date.now() + 3 * 86400000).toISOString();
  const inThirty = new Date(Date.now() + 30 * 86400000).toISOString();
  const yesterday = new Date(Date.now() - 36 * 3600 * 1000).toISOString();
  assert.equal(isWithinWeekIn("UTC", inThree), true);
  assert.equal(isWithinWeekIn("UTC", inThirty), false);
  assert.equal(isWithinWeekIn("UTC", yesterday), false);
});

test("a null or unparseable date is never today, overdue, or this week", () => {
  for (const bad of [null, "", "not-a-date"]) {
    assert.equal(isTodayIn("UTC", bad), false, `isTodayIn(${bad})`);
    assert.equal(isOverdueIn("UTC", bad), false, `isOverdueIn(${bad})`);
    assert.equal(isWithinWeekIn("UTC", bad), false, `isWithinWeekIn(${bad})`);
  }
});
