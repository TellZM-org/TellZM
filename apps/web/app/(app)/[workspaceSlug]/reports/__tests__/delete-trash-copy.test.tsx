import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import ReportsPage from "../page";

const deleteMut = vi.fn();

vi.mock("@radix-ui/react-dropdown-menu", () => ({
  Root: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Trigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  Portal: ({ children }: { children: ReactNode }) => <>{children}</>,
  Content: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Item: ({ children, onClick }: { children: ReactNode; onClick?: (e: { preventDefault: () => void }) => void }) => (
    <button type="button" onClick={() => onClick?.({ preventDefault: () => undefined })}>
      {children}
    </button>
  ),
  Separator: () => <hr />,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "main" }),
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/main/reports",
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
vi.mock("../../../../../src/hooks/useWorkspace", () => ({
  useWorkspaceBySlug: () => ({ data: { id: "w1" } }),
  useMe: () => ({ data: { id: "me" } }),
}));
// The role: create_reports as set per test, manage_reports of scope "own".
const rights = { create: true };
vi.mock("../../../../../src/hooks/useCapabilities", () => ({
  useMyCapabilities: () => ({
    hasCapability: (c: string) => c === "create_reports" && rights.create,
    mayChange: (_c: string, maker: string | null | undefined, me: string | undefined) => maker === me,
  }),
}));
vi.mock("../../../../../src/hooks/useReports", () => ({
  useReports: () => ({
    data: [{
      id: "r1",
      name: "Weekly KPIs",
      updatedAt: "2026-01-01T00:00:00Z",
      _count: { widgets: 1 },
      createdBy: { id: "me", name: "Alex", email: "alex@example.com" },
    }, {
      id: "r2",
      name: "Team numbers",
      updatedAt: "2026-01-01T00:00:00Z",
      _count: { widgets: 2 },
      createdBy: { id: "colleague", name: "Sam", email: "sam@example.com" },
    }],
  }),
  useDeleteReport: () => ({ mutate: deleteMut }),
  useDuplicateReport: () => ({ mutateAsync: vi.fn() }),
}));

beforeEach(() => {
  deleteMut.mockReset();
  rights.create = true;
});

afterEach(() => cleanup());

describe("report delete copy", () => {
  it("mentions trash recovery instead of permanent loss", () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReportsPage />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText("Delete"));
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringMatching(/moves to Trash, where you can restore it for 30 days/i),
    );
    expect(deleteMut).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("offers Delete only on reports the person may change, and New report only with the right to create", () => {
    const { rerender } = render(
      <QueryClientProvider client={new QueryClient()}>
        <ReportsPage />
      </QueryClientProvider>,
    );
    expect(screen.getAllByText("Delete")).toHaveLength(1);
    expect(screen.getByText("New report")).toBeTruthy();
    rights.create = false;
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ReportsPage />
      </QueryClientProvider>,
    );
    expect(screen.queryByText("New report")).toBeNull();
    expect(screen.queryByText("Duplicate")).toBeNull();
  });
});
