import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TaskCommentInput } from "../TaskCommentInput";

vi.mock("../../../hooks/useWorkspace", () => ({
  useWorkspaceMembers: () => ({
    data: [
      {
        userId: "m1",
        isActive: true,
        user: { id: "u-alex", name: "Alex Morgan", email: "alex@example.test" },
      },
    ],
  }),
}));

describe("TaskCommentInput @mentions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens a member list on @ and submits a Tiptap body with mention nodes", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<QueryClientProvider client={new QueryClient()}><TaskCommentInput workspaceId="ws-1" onSubmit={onSubmit} /></QueryClientProvider>);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "@al", selectionStart: 3 } });
    fireEvent.mouseDown(await screen.findByRole("option", { name: /Alex Morgan/i }));
    await waitFor(() => expect(field).toHaveValue("@Alex Morgan "));
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const body = onSubmit.mock.calls[0]![0] as Record<string, unknown>;
    expect(body["type"]).toBe("doc");
    const json = JSON.stringify(body);
    expect(json).toContain("u-alex");
    expect(json).toContain("mention");
  });
});
