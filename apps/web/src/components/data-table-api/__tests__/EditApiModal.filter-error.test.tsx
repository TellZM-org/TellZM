import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DataTableApiDTO } from "@axon/shared-types";
import { EditApiModal } from "../EditApiModal";
import { ApiError } from "../../../lib/api-client";

vi.mock("../../../hooks/useBaseTables", () => ({
  useBaseTable: () => ({ data: { fields: [{ id: "f1", name: "Title", type: "text", config: { type: "text" } }] } }),
}));

vi.mock("../../../hooks/useDataTableApis", () => ({
  useUpdateDataTableApi: () => ({
    mutateAsync: vi.fn().mockRejectedValue(
      new ApiError("VALIDATION_ERROR", "Invalid request body", 400, { fieldErrors: ["rowFilter"] }),
    ),
    isPending: false,
  }),
}));

const api: DataTableApiDTO = {
  stopped: null,
  id: "a1",
  workspaceId: "ws1",
  tableId: "t1",
  name: "Read",
  token: "tok",
  endpointUrl: "https://api.example/read/tok",
  accessMode: "authenticated",
  exposedFieldIds: ["f1"],
  queryableFieldIds: ["f1"],
  writeOperations: [],
  writableFieldIds: [],
  requiredWritableFieldIds: [],
  status: "active",
  publicAcknowledged: false,
  anonymousWriteAcknowledged: false,
  requestCount: 0,
  dailyWriteQuota: null,
  writeCount: 0,
  lastWriteAt: null,
  cacheTtlSeconds: 0,
  rateLimitPerMin: null,
  edgeCacheSeconds: null,
  allowlistIps: null,
  createdBy: { id: "u1", name: "Owner" },
  createdAt: "",
};

describe("EditApiModal filter errors", () => {
  it("appends validation details from the server", async () => {
    render(<EditApiModal open api={api} onOpenChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Save/i }));
    await waitFor(() =>
      expect(screen.getByText(/Invalid request body/)).toBeInTheDocument(),
    );
    expect(screen.getByText(/fieldErrors/)).toBeInTheDocument();
  });
});
