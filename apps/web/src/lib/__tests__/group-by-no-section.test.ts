// @vitest-environment node
import { describe, it, expect } from "vitest";
import { getGroupByConfig, groupTasksByField, NO_SECTION_GROUP_KEY } from "../group-by";

describe("group-by no-section column", () => {
  it("groups tasks without a section under No section", () => {
    const config = getGroupByConfig("section", [{ id: "s1", name: "A", color: null }], [], []);
    const groups = groupTasksByField(
      [
        { id: "t1", sectionId: "s1", title: "In section" },
        { id: "t2", sectionId: null, title: "Loose" },
      ],
      config,
    );
    expect(groups.get(NO_SECTION_GROUP_KEY)?.map((t) => t.id)).toEqual(["t2"]);
    expect(config.columns.find((c) => c.key === NO_SECTION_GROUP_KEY)?.label).toBe("No section");
  });
});