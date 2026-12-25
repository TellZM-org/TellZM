// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import TableViewPage from "../page";
import { ApiError } from "../../../../../../../src/lib/api-client";
import { routeParams } from "../../../../../../../src/__tests__/route-params";

const tableState = { error: null as Error | null };
const viewState = { isLoading: false, isError: true as boolean, data: undefined as undefined };

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("../../../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
vi.mock("../../../../../../../src/hooks/useWorkspace", () => ({
  useWorkspaces: () => ({ data: [{ id: "ws1", slug: "main" }] }),
  useMe: () => ({ data: { id: "u1" } }),
  useMemberNames: () => ({}),
  useWorkspaceMembers: () => ({ data: [] }),
}));
vi.mock("../../../../../../../src/hooks/useBaseTables", () => ({
  useBaseTable: () => ({
    error: tableState.error,
    data: tableState.error ? undefined : {
      id: "t1",
      name: "People",
      fields: [],
      workspaceId: "ws1",
      assignedToCompanyId: null,
    },
    isLoading: false,
  }),
  useBaseTables: () => ({ data: [] }),
  useBaseRecords: () => ({ data: { items: [] } }),
  useCreateBaseField: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useDeleteBaseField: () => ({ mutate: vi.fn() }),
  useUpdateBaseField: () => ({ mutate: vi.fn() }),
  useCreateBaseRecord: () => ({ mutate: vi.fn() }),
  usePatchBaseRecord: () => ({ mutate: vi.fn() }),
  useDeleteBaseRecord: () => ({ mutate: vi.fn() }),
  useBulkBaseRecords: () => ({ mutateAsync: vi.fn() }),
  useUpdateBaseTable: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("../../../../../../../src/hooks/useBaseViews", () => ({
  useBaseView: () => viewState,
  useBaseViews: () => ({ data: [] }),
  useCreateBaseView: () => ({ mutateAsync: vi.fn() }),
  useUpdateBaseView: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useDeleteBaseView: () => ({ mutate: vi.fn() }),
  useDuplicateBaseView: () => ({ mutate: vi.fn() }),
}));

function wrap(ui: ReactNode) {
  const qc = new QueryClient();
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  viewState.isError = true;
  viewState.isLoading = false;
  tableState.error = null;
});

describe("Table view page — private view", () => {
  it("shows a message instead of an endless spinner when the view request fails", () => {
    wrap(
      <TableViewPage params={routeParams({ workspaceSlug: "main", tableId: "t1", viewId: "v-private" })} />,
    );
    expect(screen.getByText("This view is not available to you.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to table" })).toHaveAttribute(
      "href",
      "/main/data/t1",
    );
  });

  it("says that the table is not available when it is closed to the person", () => {
    tableState.error = new ApiError("NOT_FOUND", "Not found", 404);
    wrap(<TableViewPage params={routeParams({ workspaceSlug: "main", tableId: "t1", viewId: "v1" })} />);
    expect(screen.getByRole("alert")).toHaveTextContent("This table is not available");
    expect(screen.queryByRole("link", { name: "Back to table" })).toBeNull();
  });
});
