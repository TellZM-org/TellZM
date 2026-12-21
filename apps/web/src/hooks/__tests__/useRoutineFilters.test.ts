/**
 * Run with:  npx tsx --test apps/web/src/hooks/__tests__/useRoutineFilters.test.ts
 * Uses node:test so apps/web needs no test-runner dependency.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeRoutineFilters,
  encodeRoutineFilters,
  unknownFilterValues,
} from "../useRoutineFilters.js";
import { EMPTY_ROUTINE_FILTERS } from "../../components/routines/routineFilterState.js";

test("a filter selection round-trips through the URL", () => {
  const state = {
    search: "weekly",
    status: ["paused"],
    frequency: ["DAILY", "WEEKLY"],
    priority: ["HIGH"],
    participants: ["u1", "u2"],
    runOutcome: ["missed", "skipped"],
    due: "today",
  };
  assert.deepEqual(decodeRoutineFilters("?" + encodeRoutineFilters(state)), state);
});

test("an empty selection encodes to nothing and decodes back to empty", () => {
  assert.equal(encodeRoutineFilters(EMPTY_ROUTINE_FILTERS), "");
  assert.deepEqual(decodeRoutineFilters(""), EMPTY_ROUTINE_FILTERS);
});

test("an absent parameter means unfiltered, not excluded", () => {
  // A bare /routines must be the full list.
  const decoded = decodeRoutineFilters("?q=x");
  assert.deepEqual(decoded.frequency, []);
  assert.deepEqual(decoded.status, []);
  assert.equal(decoded.due, "");
});

test("repeated keys decode as multiple values (OR within a dimension)", () => {
  const d = decodeRoutineFilters("?freq=DAILY&freq=WEEKLY");
  assert.deepEqual(d.frequency, ["DAILY", "WEEKLY"]);
});

test("unrelated query parameters survive a filter change", () => {
  // The page carries other state; a filter write must not drop it.
  const qs = encodeRoutineFilters({ ...EMPTY_ROUTINE_FILTERS, due: "today" }, "?tab=list&x=1");
  const p = new URLSearchParams(qs);
  assert.equal(p.get("tab"), "list");
  assert.equal(p.get("x"), "1");
  assert.equal(p.get("due"), "today");
});

test("a stale owned parameter is replaced, not duplicated", () => {
  const qs = encodeRoutineFilters({ ...EMPTY_ROUTINE_FILTERS, due: "week" }, "?due=today");
  assert.deepEqual(new URLSearchParams(qs).getAll("due"), ["week"]);
});

test("garbage values are rejected rather than trusted", () => {
  const d = decodeRoutineFilters("?due=whenever&status=deleted&run=exploded");
  assert.equal(d.due, "");
  assert.deepEqual(d.status, []);
  assert.deepEqual(d.runOutcome, []);
});

test("whitespace-only search does not survive encoding", () => {
  assert.equal(encodeRoutineFilters({ ...EMPTY_ROUTINE_FILTERS, search: "   " }), "");
});

test("a participant that no longer exists is reported, not silently dropped", () => {
  // FR-013. Silently ignoring it returns an unfiltered list that looks filtered.
  const state = { ...EMPTY_ROUTINE_FILTERS, participants: ["gone", "u1"] };
  assert.deepEqual(unknownFilterValues(state, { participantIds: ["u1"] }), ["gone"]);
  assert.deepEqual(unknownFilterValues(state, { participantIds: ["u1", "gone"] }), []);
});
