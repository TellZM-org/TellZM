// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { normalizeTaskTags } from "../TaskRow";

describe("normalizeTaskTags", () => {
  it("reads nested tag rows from the task list API", () => {
    const tags = normalizeTaskTags([
      { tag: { id: "t1", name: "Urgent", color: "#f00" } },
    ]);
    expect(tags).toEqual([{ id: "t1", name: "Urgent", color: "#f00" }]);
  });
});