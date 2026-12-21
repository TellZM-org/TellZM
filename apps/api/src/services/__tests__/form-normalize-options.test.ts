// Write-side canonicalization of static option shape. forms_create_from_schema
// may pass options as `{value,label,labelAr}[]`; storing that shape broke the
// public renderer twice. normalizeFieldOptions converts it to `string[]` +
// index-aligned `optionsAr` at the write boundary, and is idempotent.
import { describe, it, expect } from "vitest";
import { normalizeFieldOptions } from "../form.service.js";

describe("normalizeFieldOptions", () => {
  it("converts object-shaped options to string[] + optionsAr", () => {
    const out = normalizeFieldOptions({
      key: "s", type: "select", label: "S",
      options: [
        { value: "Yes", label: "Yes", labelAr: "نعم" },
        { value: "No", label: "No", labelAr: "لا" },
      ],
    } as any);
    expect(out.options).toEqual(["Yes", "No"]);
    expect(out.optionsAr).toEqual(["نعم", "لا"]);
  });

  it("falls back to label when value is missing, and omits optionsAr when no Arabic", () => {
    const out = normalizeFieldOptions({
      key: "s", type: "select", label: "S",
      options: [{ label: "Alpha" }, { label: "Beta" }],
    } as any);
    expect(out.options).toEqual(["Alpha", "Beta"]);
    expect(out.optionsAr).toBeUndefined();
  });

  it("is idempotent for canonical string[] options (unchanged)", () => {
    const field = { key: "s", type: "select", label: "S", options: ["A", "B"], optionsAr: ["أ", "ب"] } as any;
    const out = normalizeFieldOptions(field);
    expect(out).toBe(field); // returns the same reference when nothing to normalize
    expect(out.options).toEqual(["A", "B"]);
    expect(out.optionsAr).toEqual(["أ", "ب"]);
  });

  it("leaves non-option fields alone", () => {
    const field = { key: "t", type: "text", label: "T" } as any;
    expect(normalizeFieldOptions(field)).toBe(field);
  });
});
