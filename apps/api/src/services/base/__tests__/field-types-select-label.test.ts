import { describe, expect, it } from "vitest";
import type { BaseField } from "@axon/shared-types";
import { validateValue } from "../field-types.js";

const herbField: BaseField = {
  id: "taste",
  tableId: "tbl",
  name: "Taste",
  type: "select",
  config: {
    type: "select",
    options: [{ id: "id_herb", label: "Herb", color: "#34D399" }],
  },
  position: 0,
  isPrimary: false,
  deletedAt: null,
};

describe("select field values on write", () => {
  it("accepts a unique option label and stores the internal id", () => {
    const r = validateValue(herbField, "Herb");
    expect(r).toEqual({ ok: true, coerced: "id_herb" });
  });

  it("prefers the id when both id and label could match", () => {
    const r = validateValue(herbField, "id_herb");
    expect(r).toEqual({ ok: true, coerced: "id_herb" });
  });

  it("rejects an unknown token", () => {
    const r = validateValue(herbField, "Mystery");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain("unknown option");
  });
});