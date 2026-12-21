/** Base table cells show a stored address as a link only when it is safe. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { BaseField } from "@axon/shared-types";
import { CellEditor } from "../CellEditor";
import { MediaCell } from "../MediaCell";

afterEach(cleanup);

function wrap(children: ReactNode) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

const urlField = { id: "f1", tableId: "t1", name: "Site", type: "url", config: { type: "url" }, position: 0 } as unknown as BaseField;

describe("CellEditor url cell", () => {
  it("links a safe address", () => {
    render(wrap(<CellEditor field={urlField} value="https://example.com/a" readOnly onCommit={() => {}} />));
    expect(screen.getByRole("link", { name: "https://example.com/a" })).toHaveAttribute("href", "https://example.com/a");
  });

  it("shows any other address as text", () => {
    const { container } = render(wrap(<CellEditor field={urlField} value="javascript:alert(1)" readOnly onCommit={() => {}} />));
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });
});

describe("MediaCell", () => {
  it("links a safe file and does not link any other", () => {
    const value = [
      { attachmentId: "a1", url: "https://cdn.example.com/a.pdf", filename: "a.pdf", sizeBytes: 10 },
      { attachmentId: "a2", url: "javascript:alert(1)", filename: "b.pdf", sizeBytes: 10 },
    ];
    const { container } = render(<MediaCell value={value} workspaceId={undefined} readOnly onCommit={() => {}} />);
    expect(container.querySelector('a[href="https://cdn.example.com/a.pdf"]')).not.toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.getByText("b.pdf")).toBeInTheDocument();
  });
});
