/**
 * Run with:  npx tsx --test apps/web/src/components/routines/__tests__/applyRoutineFilters.test.ts
 * Uses node:test so apps/web needs no test-runner dependency.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { RoutineListDTO } from "@axon/shared-types";
import { applyRoutineFilters, NEEDS_ATTENTION_OUTCOMES } from "../applyRoutineFilters.js";
import { EMPTY_ROUTINE_FILTERS, type RoutineFilterState } from "../routineFilterState.js";

const TZ = "Asia/Riyadh";

function iso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86400000).toISOString();
}

function routine(p: Partial<RoutineListDTO> & { name: string }): RoutineListDTO {
  return {
    id: p.name,
    isActive: true,
    frequency: "DAILY",
    priority: "NONE",
    nextRunAt: null,
    participants: [],
    participantCount: 0,
    taskCount: 0,
    lastRun: null,
    ...p,
  } as unknown as RoutineListDTO;
}

const f = (over: Partial<RoutineFilterState> = {}): RoutineFilterState => ({
  ...EMPTY_ROUTINE_FILTERS,
  ...over,
});

const run = (rs: RoutineListDTO[], s: RoutineFilterState = f()) =>
  applyRoutineFilters(rs, s, { timeZone: TZ });

const names = (rs: RoutineListDTO[]) => rs.map((r) => r.name);

// ─── combination semantics (T012) ───────────────────────────────────────────

test("an empty dimension is inert — it excludes nothing", () => {
  const rs = [routine({ name: "a" }), routine({ name: "b" })];
  assert.equal(run(rs).total, 2);
});

test("clearing every filter returns the full list, not an empty one", () => {
  const rs = [routine({ name: "a", isActive: false }), routine({ name: "b" })];
  assert.equal(run(rs, EMPTY_ROUTINE_FILTERS).total, 2);
});

test("different dimensions intersect (AND)", () => {
  const rs = [
    routine({ name: "match", frequency: "DAILY", priority: "HIGH" }),
    routine({ name: "wrongFreq", frequency: "WEEKLY", priority: "HIGH" }),
    routine({ name: "wrongPri", frequency: "DAILY", priority: "LOW" }),
  ];
  const out = run(rs, f({ frequency: ["DAILY"], priority: ["HIGH"] }));
  assert.deepEqual(names(out.items), ["match"]);
});

test("values within one dimension union (OR)", () => {
  const rs = [
    routine({ name: "d", frequency: "DAILY" }),
    routine({ name: "w", frequency: "WEEKLY" }),
    routine({ name: "m", frequency: "MONTHLY" }),
  ];
  const out = run(rs, f({ frequency: ["DAILY", "WEEKLY"] }));
  assert.deepEqual(names(out.items).sort(), ["d", "w"]);
});

test("paused routines sort last, filtered or not", () => {
  const rs = [
    routine({ name: "paused", isActive: false }),
    routine({ name: "active" }),
  ];
  assert.deepEqual(names(run(rs).items), ["active", "paused"]);
  // ...and still last when a filter is applied.
  const filtered = run(rs, f({ frequency: ["DAILY"] }));
  assert.deepEqual(names(filtered.items), ["active", "paused"]);
});

test("paused routines are never hidden by default", () => {
  // An earlier draft hid them on arrival. That was reversed: an invisible
  // default filter makes a routine look deleted with no way to tell why.
  const rs = [routine({ name: "paused", isActive: false })];
  assert.equal(run(rs).total, 1);
});

test("the total is the count of matches, not of what is displayed", () => {
  const rs = Array.from({ length: 25 }, (_, i) => routine({ name: `r${i}` }));
  assert.equal(run(rs).total, 25);
});

// ─── US1: participants (T018) ───────────────────────────────────────────────

test("participant filter matches any selected participant", () => {
  const rs = [
    routine({ name: "mine", participants: [{ userId: "u1", name: "A" }] }),
    routine({ name: "theirs", participants: [{ userId: "u2", name: "B" }] }),
  ];
  assert.deepEqual(names(run(rs, f({ participants: ["u1"] })).items), ["mine"]);
});

test("participation is what counts, not authorship", () => {
  // The spec is explicit: "Mine" means the user takes part, not that they
  // created it. A creator who does not participate is excluded.
  const rs = [routine({ name: "createdNotJoined", participants: [] })];
  assert.equal(run(rs, f({ participants: ["u1"] })).total, 0);
});

test("an empty participant set is inert", () => {
  const rs = [routine({ name: "a", participants: [] })];
  assert.equal(run(rs, f({ participants: [] })).total, 1);
});

// ─── US2: run outcomes (T024) ───────────────────────────────────────────────

const withRun = (name: string, status: string, next: string | null = null) =>
  routine({ name, nextRunAt: next, lastRun: { status, completedAt: null } as never });

test("each run outcome is selectable on its own", () => {
  const rs = [
    withRun("done", "COMPLETED"),
    withRun("missed", "MISSED"),
    withRun("skipped", "SKIPPED"),
    withRun("running", "IN_PROGRESS"),
    routine({ name: "never" }),
  ];
  assert.deepEqual(names(run(rs, f({ runOutcome: ["completed"] })).items), ["done"]);
  assert.deepEqual(names(run(rs, f({ runOutcome: ["missed"] })).items), ["missed"]);
  assert.deepEqual(names(run(rs, f({ runOutcome: ["never_run"] })).items), ["never"]);
});

test("needs-attention covers missed, skipped and overdue-pending", () => {
  const rs = [
    withRun("missed", "MISSED"),
    withRun("skipped", "SKIPPED"),
    withRun("overduePending", "PENDING", iso(-2)),
  ];
  const out = run(rs, f({ runOutcome: NEEDS_ATTENTION_OUTCOMES }));
  assert.deepEqual(names(out.items).sort(), ["missed", "overduePending", "skipped"]);
});

test("in-progress is NOT needing attention — work in flight is not failure", () => {
  const rs = [withRun("running", "IN_PROGRESS")];
  assert.equal(run(rs, f({ runOutcome: NEEDS_ATTENTION_OUTCOMES })).total, 0);
});

test("a never-run routine is NOT needing attention", () => {
  const rs = [routine({ name: "never" })];
  assert.equal(run(rs, f({ runOutcome: NEEDS_ATTENTION_OUTCOMES })).total, 0);
});

test("a pending run that is not yet due is NOT needing attention", () => {
  // The distinction that makes the filter trustworthy: pending-and-upcoming is
  // normal; pending-past-due is the failure the sweeper has not stamped yet.
  const rs = [withRun("upcoming", "PENDING", iso(+2))];
  assert.equal(run(rs, f({ runOutcome: NEEDS_ATTENTION_OUTCOMES })).total, 0);
});

test("a completed run is NOT needing attention", () => {
  const rs = [withRun("done", "COMPLETED")];
  assert.equal(run(rs, f({ runOutcome: NEEDS_ATTENTION_OUTCOMES })).total, 0);
});

// ─── US3: due dates (T032) ──────────────────────────────────────────────────

test("due filters select overdue, today and this week", () => {
  const rs = [
    routine({ name: "past", nextRunAt: iso(-3) }),
    routine({ name: "today", nextRunAt: new Date().toISOString() }),
    routine({ name: "soon", nextRunAt: iso(+3) }),
    routine({ name: "far", nextRunAt: iso(+30) }),
  ];
  assert.deepEqual(names(run(rs, f({ due: "overdue" })).items), ["past"]);
  assert.deepEqual(names(run(rs, f({ due: "today" })).items), ["today"]);
  assert.deepEqual(names(run(rs, f({ due: "week" })).items).sort(), ["soon", "today"]);
});

test("a routine with no next run is excluded from due filters, not crashed on", () => {
  const rs = [routine({ name: "none", nextRunAt: null })];
  assert.equal(run(rs, f({ due: "today" })).total, 0);
  assert.equal(run(rs, f({ due: "overdue" })).total, 0);
});

// ─── US4: search (T035) ─────────────────────────────────────────────────────

test("name search ignores case and matches a substring", () => {
  const rs = [routine({ name: "Weekly Review" }), routine({ name: "Standup" })];
  assert.deepEqual(names(run(rs, f({ search: "weekly" })).items), ["Weekly Review"]);
  assert.deepEqual(names(run(rs, f({ search: "REVIEW" })).items), ["Weekly Review"]);
});

test("search composes with a filter rather than replacing it", () => {
  const rs = [
    routine({ name: "Weekly Review", priority: "HIGH" }),
    routine({ name: "Weekly Cleanup", priority: "LOW" }),
  ];
  const out = run(rs, f({ search: "weekly", priority: ["HIGH"] }));
  assert.deepEqual(names(out.items), ["Weekly Review"]);
});

test("whitespace-only search is inert", () => {
  const rs = [routine({ name: "a" })];
  assert.equal(run(rs, f({ search: "   " })).total, 1);
});
