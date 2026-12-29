/**
 * Feature 070 — multi-key UI on ApiManagePanel.
 *
 * Verifies the three behaviors this feature adds on top of the old
 * session-only single-key section: (1) active keys load from
 * `useDataTableApiKeys` and render as a list (name/prefix/created/last
 * used), (2) issuing a key calls `useIssueApiKey` with the typed name and
 * shows the returned secret exactly once, (3) revoking a specific key calls
 * `useRevokeApiKey` with that key's id (not a single ambient "current key").
 *
 * All React Query hooks are mocked directly — this is a behavior test of
 * ApiManagePanel's rendering/wiring, not an integration test of the query
 * cache or the HTTP layer.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { DataTableApiDTO, DataTableApiKeySummary } from "@axon/shared-types";
import { ApiManagePanel } from "../ApiManagePanel";

const issueMutateAsync = vi.fn();
const revokeMutateAsync = vi.fn();

const activeKeysFixture: DataTableApiKeySummary[] = [
  { id: "key-1", name: "zapier", keyPrefix: "dtk_ab12", createdAt: "2026-08-01T00:00:00.000Z", lastUsedAt: "2026-08-10T00:00:00.000Z" },
  { id: "key-2", name: null, keyPrefix: "dtk_cd34", createdAt: "2026-08-05T00:00:00.000Z", lastUsedAt: null },
];

vi.mock("../../../hooks/useDataTableApis", () => ({
  useUpdateDataTableApi: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteDataTableApi: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTakeOverDataTableApi: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePurgeDataTableApiCache: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDataTableApiUsage: () => ({
    isLoading: false,
    data: { requestCount: 0, lastAccessedAt: null, writeCount: 0, lastWriteAt: null, recent: [] },
  }),
  useDataTableApiInsights: () => ({ isLoading: false, isError: false, data: null }),
  useDataTableApiKeys: () => ({ isLoading: false, isError: false, data: activeKeysFixture }),
  useIssueApiKey: () => ({ mutateAsync: issueMutateAsync, isPending: false }),
  useRevokeApiKey: () => ({ mutateAsync: revokeMutateAsync, isPending: false }),
}));

// EditApiModal (rendered but closed) pulls in useBaseTable — stub it so this
// test doesn't need a real table/HTTP layer.
vi.mock("../../../hooks/useBaseTables", () => ({
  useBaseTable: () => ({ data: undefined }),
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AreaChart: () => null,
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
  endpointUrl: "https://api.tellzm.com/d/tok",
  accessMode: "authenticated",
  exposedFieldIds: ["f1"],
  queryableFieldIds: [],
  status: "active",
  disabledReason: null,
  publicAcknowledged: false,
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
  issueMutateAsync.mockReset();
  revokeMutateAsync.mockReset();
});

describe("ApiManagePanel — multi-key UI (feature 070)", () => {
  it("renders every active key with its name, prefix, and last-used state", () => {
    render(<ApiManagePanel api={baseApi} currentUserId="user-1" />);

    expect(screen.getByText("zapier")).toBeInTheDocument();
    expect(screen.getByText(/dtk_ab12/)).toBeInTheDocument();
    expect(screen.getByText("Unnamed key")).toBeInTheDocument();
    expect(screen.getByText(/dtk_cd34/)).toBeInTheDocument();
    expect(screen.getByText(/never used/)).toBeInTheDocument();
  });

  it("issues an additional named key and shows the one-time secret", async () => {
    issueMutateAsync.mockResolvedValue({
      keyId: "key-3",
      keyPrefix: "dtk_ef56",
      secret: "dtk_ef56_supersecret",
      name: "n8n",
    });

    render(<ApiManagePanel api={baseApi} currentUserId="user-1" />);

    fireEvent.change(screen.getByPlaceholderText("Key name (optional)"), {
      target: { value: "n8n" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Issue key" }));

    await waitFor(() => expect(issueMutateAsync).toHaveBeenCalledWith({ name: "n8n" }));
    expect(await screen.findByDisplayValue("dtk_ef56_supersecret")).toBeInTheDocument();
  });

  it("revokes a specific key by id, leaving the others untouched", async () => {
    revokeMutateAsync.mockResolvedValue({ keyId: "key-1", revokedAt: "2026-08-20T00:00:00.000Z" });

    render(<ApiManagePanel api={baseApi} currentUserId="user-1" />);

    const revokeButtons = screen.getAllByRole("button", { name: "Revoke" });
    fireEvent.click(revokeButtons[0]!);

    await waitFor(() =>
      expect(revokeMutateAsync).toHaveBeenCalledWith({ apiId: "api-1", keyId: "key-1" }),
    );
  });
});
