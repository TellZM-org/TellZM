import { describe, it, expect } from "vitest";
import { buildFilterTree, encodeFilterState, decodeFilterState } from "../useEntryFilters";

const base = { fields: {}, typeIds: [], dates: {}, negate: {} };

describe("buildFilterTree", () => {
  it("returns an empty AND tree when nothing is selected", () => {
    const t = buildFilterTree({ ...base });
    expect(t).toEqual({ op: "and", children: [] });
  });

  it("uses is_any_of for a multi-value field filter, keyed by field id", () => {
    const t = buildFilterTree({ ...base, fields: { st: ["open", "done"] } });
    expect(t.children).toEqual([{ fieldId: "st", op: "is_any_of", value: ["open", "done"] }]);
  });

  it("uses is_none_of when the field is negated", () => {
    const t = buildFilterTree({ ...base, fields: { st: ["done"] }, negate: { st: true } });
    expect(t.children).toEqual([{ fieldId: "st", op: "is_none_of", value: ["done"] }]);
  });

  it("combines two field filters as separate AND children", () => {
    const t = buildFilterTree({ ...base, fields: { st: ["open"], as: ["u1"] } });
    expect(t.children).toHaveLength(2);
    expect(t.children.map((c) => c.fieldId).sort()).toEqual(["as", "st"]);
  });

  it("omits a field whose selection is empty", () => {
    const t = buildFilterTree({ ...base, fields: { st: [], as: ["u1"] } });
    expect(t.children).toEqual([{ fieldId: "as", op: "is_any_of", value: ["u1"] }]);
  });

  it("does NOT put content type in the tree — it is not a table field", () => {
    const t = buildFilterTree({ ...base, typeIds: ["ct1"] });
    expect(t.children).toEqual([]);
  });

  it("emits an in_range leaf for a date field with both bounds", () => {
    const t = buildFilterTree({ ...base, dates: { due: { from: "2026-01-01", to: "2026-02-01" } } });
    expect(t.children).toEqual([
      { fieldId: "due", op: "in_range", value: { from: "2026-01-01", to: "2026-02-01" } },
    ]);
  });

  it("emits an in_range leaf for a single-sided date range", () => {
    const t = buildFilterTree({ ...base, dates: { due: { from: "2026-01-01" } } });
    expect(t.children).toEqual([
      { fieldId: "due", op: "in_range", value: { from: "2026-01-01", to: undefined } },
    ]);
  });

  it("omits a date field with no bounds set", () => {
    const t = buildFilterTree({ ...base, dates: { due: {} } });
    expect(t.children).toEqual([]);
  });

  it("round-trips fields + type through the query string", () => {
    const s = { ...base, fields: { a: ["x", "y"], b: ["z"] }, typeIds: ["ct"] };
    expect(decodeFilterState(encodeFilterState(s))).toEqual(s);
  });

  it("round-trips a negated field selection through the query string", () => {
    const s = { ...base, fields: { st: ["done"] }, negate: { st: true } };
    expect(decodeFilterState(encodeFilterState(s))).toEqual(s);
  });

  it("drops negation with no selection on encode", () => {
    const s = { ...base, negate: { st: true } };
    expect(decodeFilterState(encodeFilterState(s))).toEqual({ ...base });
  });

  it("round-trips date ranges through the query string", () => {
    const s = { ...base, dates: { due: { from: "2026-01-01", to: "2026-02-01" } } };
    expect(decodeFilterState(encodeFilterState(s))).toEqual(s);
  });

  it("decodes an empty query string to empty state", () => {
    expect(decodeFilterState("")).toEqual({ ...base });
  });
});
