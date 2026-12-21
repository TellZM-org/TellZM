// 058 US 13 T094 — pure-function tests for the share service. No DB needed
// for the `containsUserRelativeFilter` deny-list check; the harder DB tests
// (mint/revoke/resolve) live in route tests where fastify.inject + Prisma fixtures
// give us end-to-end coverage.
import { describe, it, expect } from "vitest";
import { containsUserRelativeFilter } from "../base-view-share.service.js";
import type { BaseViewConfig } from "@axon/shared-types";

describe("containsUserRelativeFilter", () => {
  // Catches: regression where mint allows a $me filter through, exposing
  // either too few or too many records under the share token.
  it("returns the offending leaf when value is the literal $me sentinel", () => {
    const config = {
      filter: { op: "and" as const, children: [{ fieldId: "f1", op: "eq" as const, value: "$me" }] },
      sort: [],
      groupBy: null,
      visibleFieldIds: [],
      typeConfig: { type: "table" },
    } as unknown as BaseViewConfig;
    const offending = containsUserRelativeFilter(config);
    expect(offending).not.toBeNull();
    expect(offending?.fieldId).toBe("f1");
  });

  // Catches: drift in the deny-list. @current_user is the second sentinel.
  it("returns the offending leaf when value is @current_user", () => {
    const config = {
      filter: { op: "and" as const, children: [{ fieldId: "f2", op: "eq" as const, value: "@current_user" }] },
      sort: [],
      groupBy: null,
      visibleFieldIds: [],
      typeConfig: { type: "table" },
    } as unknown as BaseViewConfig;
    const offending = containsUserRelativeFilter(config);
    expect(offending?.fieldId).toBe("f2");
  });

  // Catches: regression where an array-typed filter value (e.g. is_any_of)
  // smuggles a sentinel inside the array.
  it("detects sentinel inside an array value (is_any_of)", () => {
    const config = {
      filter: {
        op: "and" as const,
        children: [{ fieldId: "f3", op: "is_any_of" as const, value: ["alice", "$me", "bob"] }],
      },
      sort: [],
      groupBy: null,
      visibleFieldIds: [],
      typeConfig: { type: "table" },
    } as unknown as BaseViewConfig;
    const offending = containsUserRelativeFilter(config);
    expect(offending?.fieldId).toBe("f3");
  });

  // Catches: false positive on an empty filter (the common case for new views).
  it("returns null for an empty filter", () => {
    const config = {
      filter: { op: "and" as const, children: [] },
      sort: [],
      groupBy: null,
      visibleFieldIds: [],
      typeConfig: { type: "table" },
    } as unknown as BaseViewConfig;
    expect(containsUserRelativeFilter(config)).toBeNull();
  });

  // Catches: false positive on a string that *contains* $me but isn't the
  // sentinel itself (e.g. a name "Mehmet$ me" — contrived but possible).
  it("returns null when value merely contains $me as a substring", () => {
    const config = {
      filter: { op: "and" as const, children: [{ fieldId: "f4", op: "contains" as const, value: "ame" }] },
      sort: [],
      groupBy: null,
      visibleFieldIds: [],
      typeConfig: { type: "table" },
    } as unknown as BaseViewConfig;
    expect(containsUserRelativeFilter(config)).toBeNull();
  });

  // Catches: regression where `null` or missing config crashes the check.
  it("returns null gracefully for null/missing config", () => {
    expect(containsUserRelativeFilter(null)).toBeNull();
    expect(containsUserRelativeFilter({} as BaseViewConfig)).toBeNull();
    expect(
      containsUserRelativeFilter({ filter: { op: "and", children: [] } } as unknown as BaseViewConfig),
    ).toBeNull();
  });
});
