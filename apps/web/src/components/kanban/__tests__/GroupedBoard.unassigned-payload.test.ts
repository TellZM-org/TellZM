import { describe, expect, it } from "vitest";

/** Mirrors GroupedBoard handleAddTask assignee branch. */
function assigneeCreatePayload(columnKey: string, title: string) {
  const baseData: {
    title: string;
    assigneeId?: string;
    status?: string;
    sectionId?: string;
  } = { title, status: "todo", sectionId: "s1" };
  if (columnKey !== "_unassigned") baseData.assigneeId = columnKey;
  return baseData;
}

describe("GroupedBoard unassigned column payload", () => {
  it("does not include assigneeId for the unassigned column", () => {
    expect(assigneeCreatePayload("_unassigned", "Task")).toEqual({
      title: "Task",
      status: "todo",
      sectionId: "s1",
    });
  });

  it("includes assigneeId for an assigned column", () => {
    expect(assigneeCreatePayload("user-1", "Task").assigneeId).toBe("user-1");
  });
});