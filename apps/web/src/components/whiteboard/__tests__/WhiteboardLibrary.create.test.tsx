import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { WhiteboardLibrary } from "../WhiteboardLibrary";

vi.mock("../../../hooks/useWhiteboards", () => ({
  useLibraryWhiteboards: () => ({ data: { items: [] }, isLoading: false }),
  useCreateLibraryWhiteboard: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("../../../hooks/useLibraryFolders", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../hooks/useLibraryFolders")>();
  return {
    ...actual,
    useLibraryFolders: () => ({ data: [], isLoading: false }),
    useMoveWhiteboardToFolder: () => ({ mutateAsync: vi.fn() }),
    useCreateLibraryFolder: () => ({ mutateAsync: vi.fn() }),
    useRenameLibraryFolder: () => ({ mutateAsync: vi.fn() }),
    useDeleteLibraryFolder: () => ({ mutateAsync: vi.fn() }),
  };
});
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

describe("WhiteboardLibrary — create dialog (T086)", () => {
  it("opens a dialog instead of window.prompt", () => {
    const promptSpy = vi.spyOn(window, "prompt").mockImplementation(() => null);
    render(<WhiteboardLibrary workspaceId="ws1" workspaceSlug="acme" kind="diagram" />);
    fireEvent.click(screen.getByRole("button", { name: /New diagram/i }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "New diagram" })).toBeTruthy();
    expect(promptSpy).not.toHaveBeenCalled();
    promptSpy.mockRestore();
  });
});