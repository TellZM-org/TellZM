import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeleteTableSection } from "../DeleteTableSection";

const mutateAsync = vi.fn();
const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));
vi.mock("../../../hooks/useBaseTables", () => ({
  useDeleteBaseTable: () => ({ mutateAsync, isPending: false }),
}));

beforeEach(() => {
  mutateAsync.mockReset().mockResolvedValue(undefined);
  push.mockReset();
});

afterEach(() => cleanup());

describe("DeleteTableSection", () => {
  it("soft-deletes after confirm and returns to the data list", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const onClose = vi.fn();
    render(
      <DeleteTableSection
        workspaceId="w1"
        workspaceSlug="main"
        companySlug=""
        tableId="tbl1"
        tableName="Inventory"
        recordCount={12}
        canDelete
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete table" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith("tbl1"));
    expect(onClose).toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/main/data");
  });
});