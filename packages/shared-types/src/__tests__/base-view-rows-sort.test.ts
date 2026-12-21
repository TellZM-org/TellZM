import { describe, expect, it } from "vitest";
import { sortRecords } from "../base-view-rows.js";

describe("sortRecords __createdAt", () => {
  const records = [
    { values: {}, createdAt: "2026-01-03T00:00:00Z" },
    { values: {}, createdAt: "2026-01-01T00:00:00Z" },
    { values: {}, createdAt: "2026-01-02T00:00:00Z" },
  ];

  it("sorts oldest first when ascending", () => {
    const sorted = sortRecords(records, [{ fieldId: "__createdAt", direction: "asc" }], []);
    expect(sorted.map((r) => r.createdAt)).toEqual([
      "2026-01-01T00:00:00Z",
      "2026-01-02T00:00:00Z",
      "2026-01-03T00:00:00Z",
    ]);
  });

  it("sorts newest first when descending", () => {
    const sorted = sortRecords(records, [{ fieldId: "__createdAt", direction: "desc" }], []);
    expect(sorted.map((r) => r.createdAt)).toEqual([
      "2026-01-03T00:00:00Z",
      "2026-01-02T00:00:00Z",
      "2026-01-01T00:00:00Z",
    ]);
  });
});