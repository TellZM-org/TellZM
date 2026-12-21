// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import ReportsPage from "../page";
import NewReportPage from "../new/page";
import { useReportEditorStore } from "../../../../../src/stores/report-editor.store";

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
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
vi.mock("../../../../../src/hooks/useWorkspace", () => ({
  useWorkspaceBySlug: () => ({ data: { id: "w1" } }),
  useMe: () => ({ data: { id: "me" } }),
}));
vi.mock("../../../../../src/hooks/useCapabilities", () => ({
  useMyCapabilities: () => ({
    hasCapability: (c: string) => c === "create_reports",
    mayChange: () => true,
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
    }],
    isLoading: false,
  }),
  useDeleteReport: () => ({ mutate: vi.fn() }),
  useDuplicateReport: () => ({ mutateAsync: vi.fn() }),
  useCreateReport: () => ({ mutateAsync: vi.fn() }),
  useAddWidget: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("../../../../../src/hooks/useReportData", () => ({
  useReportData: () => ({ data: undefined }),
}));
vi.mock("../../../../../src/components/reports/ReportCanvas", () => ({
  ReportCanvas: () => <div data-testid="canvas" />,
}));
vi.mock("../../../../../src/components/reports/WidgetPalette", () => ({
  WidgetPalette: ({ onAddWidget }: { onAddWidget: (t: string) => void }) => (
    <button type="button" onClick={() => onAddWidget("number_tile")}>
      Add widget
    </button>
  ),
}));

afterEach(cleanup);

describe("Reports UI", () => {
  it("labels the card actions menu with the report name", () => {
    render(<ReportsPage />);
    expect(screen.getByRole("button", { name: "Actions for Weekly KPIs" })).toBeTruthy();
  });

  it("shows Untitled Report as the placeholder with an empty value", () => {
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <NewReportPage />
      </QueryClientProvider>,
    );
    const nameInput = screen.getByPlaceholderText("Untitled Report");
    expect((nameInput as HTMLInputElement).value).toBe("");
  });
});