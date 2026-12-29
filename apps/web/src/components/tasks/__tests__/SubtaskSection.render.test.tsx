import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { SubtaskSection } from "../SubtaskSection";

const mutate = vi.fn();

vi.mock("../../../hooks/useTasks", () => ({
  useCreateTask: () => ({ mutate, isPending: false }),
}));

describe("SubtaskSection", () => {
  it("creates a subtask with parent id and section", () => {
    render(
      <SubtaskSection
        taskId="parent-1"
        projectId="proj-1"
        parentSectionId="sec-9"
        subtasks={[]}
        onOpenSubtask={() => {}}
      />,
    );
    fireEvent.click(screen.getByText(/Add subtask/i));
    const input = screen.getByPlaceholderText(/Subtask title/i);
    fireEvent.change(input, { target: { value: "Child task" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mutate).toHaveBeenCalledWith({
      title: "Child task",
      status: "todo",
      parentTaskId: "parent-1",
      sectionId: "sec-9",
    });
  });

  it("sends no section for a task that is in none", () => {
    render(<SubtaskSection taskId="parent-2" projectId="proj-1" parentSectionId={null} subtasks={[]} onOpenSubtask={() => {}} />);
    fireEvent.click(screen.getAllByText(/Add subtask/i).at(-1)!);
    const input = screen.getAllByPlaceholderText(/Subtask title/i).at(-1)!;
    fireEvent.change(input, { target: { value: "Free" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mutate).toHaveBeenLastCalledWith({ title: "Free", status: "todo", parentTaskId: "parent-2", sectionId: undefined });
  });
});
