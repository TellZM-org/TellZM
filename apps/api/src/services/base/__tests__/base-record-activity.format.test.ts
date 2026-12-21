import { describe, expect, it } from "vitest";
import { buildChangesMeta } from "../base-record-activity.service.js";

describe("buildChangesMeta", () => {
  it("returns no keys when values are unchanged", () => {
    const meta = buildChangesMeta({ a: 1 }, { a: 1 });
    expect(Object.keys(meta.changes as object)).toHaveLength(0);
  });
});