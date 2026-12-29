/**
 * Allowlist editor + insights section wiring on ApiManagePanel.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import type { DataTableApiDTO, DataTableApiInsights } from "@axon/shared-types";
import { ApiManagePanel } from "../ApiManagePanel";

const updateMutateAsync = vi.fn();

const insightsFixture: DataTableApiInsights = {
  window: "24h",
  from: "2026-09-13T00:00:00.000Z",
  to: "2026-09-14T00:00:00.000Z",
  totals: { total: 3, ok: 2, denied: 0, throttled: 1, not_found: 0 },
  byIp: [{ ip: "1.1.1.1", count: 3, outcomes: { ok: 2, denied: 0, throttled: 1, not_found: 0 } }],
  byUserAgent: [{ userAgent: "TestAgent", count: 3 }],
  byQuery: [{ query: "get[Model=iPhone]&return=[Model]", count: 2 }],
  timeseries: [{ t: "2026-09-13T12:00:00.000Z", ok: 2, denied: 0, throttled: 1 }],
  scanCapped: false,
};

vi.mock("../../../hooks/useDataTableApis", () => ({
  useUpdateDataTableApi: () => ({ mutateAsync: updateMutateAsync, isPending: false }),
  useDeleteDataTableApi: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTakeOverDataTableApi: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePurgeDataTableApiCache: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDataTableApiUsage: () => ({
    isLoading: false,
    data: { requestCount: 0, lastAccessedAt: null, writeCount: 0, lastWriteAt: null, recent: [] },
  }),
  useDataTableApiInsights: () => ({ isLoading: false, isError: false, data: insightsFixture }),
  useDataTableApiKeys: () => ({ isLoading: false, isError: false, data: [] }),
  useIssueApiKey: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRevokeApiKey: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("../../../hooks/useBaseTables", () => ({
  useBaseTable: () => ({ data: undefined }),
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AreaChart: ({ children }: { children: React.ReactNode }) => <div data-testid="insights-chart">{children}</div>,
  Area: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  CartesianGrid: () => null,
  Legend: () => null,
}));

const baseApi: DataTableApiDTO = {
  stopped: null,
  id: "api-1",
  workspaceId: "ws-1",
  tableId: "table-1",
  name: "Contacts feed",
  description: null,
  token: "tok",
  endpointUrl: "https://api.tellzm.com/data-apis/tok/records",
  accessMode: "public",
  exposedFieldIds: ["f1"],
  queryableFieldIds: [],
  status: "active",
  disabledReason: null,
  publicAcknowledged: true,
  maxPageSize: null,
  requestCount: 0,
  lastAccessedAt: null,
  writeOperations: [],
  writableFieldIds: [],
  requiredWritableFieldIds: [],
  anonymousWriteAcknowledged: false,
  dailyWriteQuota: null,
  writeCount: 0,
  lastWriteAt: null,
  cacheTtlSeconds: 600,
  cachePurgedAt: null,
  rateLimitPerMin: null,
  edgeCacheSeconds: null,
  allowlistIps: null,
  createdBy: { id: "user-1", name: "Adam" },
  createdAt: "2026-08-01T00:00:00.000Z",
};

afterEach(() => {
  cleanup();
  updateMutateAsync.mockReset();
});

describe("ApiManagePanel allowlist + insights", () => {
  it("saves allowlist IPs via the update mutation", async () => {
    updateMutateAsync.mockResolvedValue(baseApi);
    render(<ApiManagePanel api={baseApi} currentUserId="user-1" />);

    fireEvent.change(screen.getByLabelText(/Allowed IPs/i), { target: { value: "203.0.113.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Add IP" }));
    fireEvent.click(screen.getByRole("button", { name: "Save allowlist" }));

    expect(updateMutateAsync).toHaveBeenCalledWith({
      id: "api-1",
      data: { allowlistIps: ["203.0.113.5"] },
    });
  });

  it("renders insights totals and chart with mocked data", () => {
    render(<ApiManagePanel api={baseApi} currentUserId="user-1" />);
    expect(screen.getByText("Request insights")).toBeTruthy();
    expect(screen.getByText(/Total/)).toBeTruthy();
    expect(screen.getByTestId("insights-chart")).toBeTruthy();
    expect(screen.getByText("Top IPs")).toBeTruthy();
    expect(screen.getByText("Top user agents")).toBeTruthy();
  });
});
