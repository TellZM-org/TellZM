import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { AddTaskInlineGrouped } from "../AddTaskInlineGrouped";
import { ApiError } from "../../../lib/api-client";

const h = vi.hoisted(() => ({ toast: vi.fn(), openTask: vi.fn(), reject: null as null | ((e: unknown) => void) }));
vi.mock("../../../hooks/useTasks", () => ({
  useCreateTask: () => ({
    mutateAsync: () => new Promise((_resolve, reject) => { h.reject = reject; }),
  }),
}));
vi.mock("../../../hooks/useTaskPanel", () => ({ useTaskPanel: () => ({ openTask: h.openTask }) }));
vi.mock("../../ui/Toast", () => ({ useToast: () => ({ toast: h.toast }) }));

afterEach(cleanup);

function Board() {
  const [open, setOpen] = useState(true);
  return open ? (
    <AddTaskInlineGrouped
      projectId="p1"
      columnKey="_unassigned"
      groupBy="assignee"
      onAdd={(_c, title) => ({ title })}
      onClose={() => setOpen(false)}
    />
  ) : <p>closed</p>;
}

describe("adding a card on a grouped board", () => {
  it("shows the server's reason when the add is refused, although the field has closed", async () => {
    render(<Board />);
    const input = screen.getByPlaceholderText("Task title...");
    fireEvent.change(input, { target: { value: "x".repeat(529) } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("closed")).toBeTruthy();
    await act(async () => {
      h.reject?.(new ApiError("VALIDATION_ERROR", "Title is too long (500 characters at most)", 400));
    });
    expect(h.toast).toHaveBeenCalledWith("error", "Title is too long (500 characters at most)");
  });
});
