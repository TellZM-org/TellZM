/** The GTD sheet shows a stored address as a link only when it is safe. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { BaseField } from "@axon/shared-types";
import { CellRenderer } from "../GtdSpreadsheet";

afterEach(cleanup);

const field = { id: "f1", tableId: "t1", name: "Link", type: "url", config: { type: "url" }, position: 0 } as unknown as BaseField;
const noop = () => {};

function renderCell(value: string) {
  return render(
    <CellRenderer
      field={field}
      value={value}
      isEditing={false}
      editValue=""
      onEditValueChange={noop}
      onStartEdit={noop}
      onCommitEdit={noop}
      onCancelEdit={noop}
      onDirectUpdate={noop}
    />,
  );
}

describe("GtdSpreadsheet url cell", () => {
  it("links a safe address", () => {
    renderCell("https://example.com/a");
    expect(screen.getByRole("link")).toHaveAttribute("href", "https://example.com/a");
  });

  it("shows any other address as text", () => {
    const { container } = renderCell("javascript:alert(1)");
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });
});
