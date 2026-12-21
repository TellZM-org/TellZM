import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BaseField, ProjectedRecord } from "@axon/shared-types";
import { RecordDetailDrawer } from "../RecordDetailDrawer";

const apiGet = vi.hoisted(() => vi.fn());

vi.mock("../../../lib/api-client", async (orig) => ({
  ...(await orig<object>()),
  api: { get: apiGet, post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("../CellEditor", () => ({
  CellEditor: ({ value }: { value: unknown }) => <span data-testid="cell-value">{String(value ?? "—")}</span>,
}));
vi.mock("../InverseLinkList", () => ({ InverseLinkList: () => null }));

const fields: BaseField[] = [
  {
    id: "f-total",
    tableId: "t1",
    name: "Total",
    type: "number",
    config: { type: "number" },
    position: 0,
    isPrimary: false,
    deletedAt: null,
  },
  {
    id: "f-kind",
    tableId: "t1",
    name: "Kind",
    type: "select",
    config: { type: "select", options: [{ id: "herb", label: "Herb", color: "#34D399" }, { id: "tree", label: "Tree", color: "#60A5FA" }] },
    position: 1,
    isPrimary: false,
    deletedAt: null,
  },
];

const record = {
  id: "rec-1",
  sourceRef: { kind: "custom", id: "rec-1" },
  values: { "f-total": 3, "f-kind": "tree" },
  isReadOnly: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
} satisfies ProjectedRecord;

beforeEach(() => {
  apiGet.mockReset();
  apiGet.mockResolvedValue({
    items: [{
      id: "a1",
      verb: "record.field_updated",
      createdAt: new Date().toISOString(),
      actor: { name: "Jordan Lee" },
      fieldChanges: [{ fieldId: "f-kind", fieldName: "Kind", from: "herb", to: "tree" }],
    }],
    nextCursor: null,
  });
});

afterEach(cleanup);

describe("RecordDetailDrawer", () => {
  it("shows computed formula values and plain-language activity", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecordDetailDrawer
          record={record}
          fields={fields}
          workspaceSlug="main"
          workspaceId="ws-1"
          onClose={() => undefined}
          onPatch={() => undefined}
        />
      </QueryClientProvider>,
    );
    const totalCell = screen.getByText("Total").closest("div")!.parentElement!;
    expect(within(totalCell).getByTestId("cell-value")).toHaveTextContent("3");
    fireEvent.click(screen.getByRole("button", { name: /Activity/i }));
    await waitFor(() => expect(screen.getByText("Jordan Lee")).toBeTruthy());
    expect(screen.getByText(/changed/)).toBeTruthy();
    expect(screen.getByText("Kind")).toBeTruthy();
    expect(screen.getByText("Tree")).toBeTruthy();
    expect(screen.queryByText("record.field_updated")).toBeNull();
  });
});