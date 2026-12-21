import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FormsPage from "../page";

const mutate = vi.fn();

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "main" }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("../../../../../src/hooks/useWorkspace", () => ({
  useWorkspaceBySlug: () => ({ data: { id: "w1" } }),
  useMe: () => ({ data: { id: "me" } }),
}));
// delete_forms of scope "own": only what I made.
vi.mock("../../../../../src/hooks/useCapabilities", () => ({
  useMyCapabilities: () => ({
    hasCapability: () => true,
    mayChange: (_c: string, maker: string | null | undefined, me: string | undefined) => maker === me,
  }),
}));
vi.mock("../../../../../src/hooks/useForms", () => ({
  useForms: () => ({
    data: [
      { id: "f1", name: "Signup", tableName: "signup_rows", submissionCount: 2, linkCount: 1, updatedAt: "", createdById: "me" },
      { id: "f2", name: "Survey", tableName: "survey_rows", submissionCount: 0, linkCount: 0, updatedAt: "", createdById: "colleague" },
    ],
  }),
  useCreateForm: () => ({ mutateAsync: vi.fn() }),
  useDeleteForm: () => ({ mutate: mutate }),
}));

beforeEach(() => {
  mutate.mockReset();
});

afterEach(() => cleanup());

describe("forms list delete", () => {
  it("asks before delete and uses a delete button outside the row link", () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FormsPage />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Signup")).toBeTruthy();
    const deleteBtn = screen.getByRole("button", { name: "Delete form Signup" });
    fireEvent.click(deleteBtn);
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringContaining('Delete "Signup"?'),
    );
    expect(confirmSpy.mock.calls[0]![0]).toContain("The program offers no way to bring the form back");
    expect(mutate).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("offers the bin only on forms the person may delete", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FormsPage />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Delete form Signup" })).toBeTruthy();
    expect(screen.getByText("Survey")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete form Survey" })).toBeNull();
  });
});
