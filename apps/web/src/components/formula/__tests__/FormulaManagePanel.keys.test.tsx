/**
 * Feature 074 T029 — API key section on FormulaManagePanel.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { FormulaApiKeySummary, FormulaDTO } from "@axon/shared-types";
import { FormulaManagePanel } from "../FormulaManagePanel";

const issueMutateAsync = vi.fn();
const revokeMutateAsync = vi.fn();

/** Why the role does not reach the formula, per right; nothing = it does. */
const refused: Record<string, string | undefined> = {};

const activeKeysFixture: FormulaApiKeySummary[] = [
  {
    id: "key-1",
    name: "zapier",
    keyPrefix: "fmr_ab12",
    createdAt: "2026-08-01T00:00:00.000Z",
    lastUsedAt: "2026-08-10T00:00:00.000Z",
  },
  {
    id: "key-2",
    name: null,
    keyPrefix: "fmr_cd34",
    createdAt: "2026-08-05T00:00:00.000Z",
    lastUsedAt: null,
  },
];

vi.mock("../../../hooks/useFormulas", () => ({
  useUpdateFormula: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteFormula: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePublishFormula: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePurgeFormulaCache: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useFormulaVersions: () => ({ isLoading: false, data: [] }),
  useFormulaKeys: () => ({ isLoading: false, isError: false, data: activeKeysFixture }),
  useIssueFormulaKey: () => ({ mutateAsync: issueMutateAsync, isPending: false }),
  useRevokeFormulaKey: () => ({ mutateAsync: revokeMutateAsync, isPending: false }),
}));

vi.mock("../../../hooks/useCapabilities", () => ({
  useReach: (_workspaceId: string, capability: string) => () => refused[capability],
}));

const baseFormula: FormulaDTO = {
  id: "formula-1",
  workspaceId: "ws-1",
  name: "Data counter",
  slug: "data-counter",
  description: null,
  template: "ok",
  endpointUrl: "https://api.tellzm.com/formula-apis/tok/run",
  accessMode: "authenticated",
  status: "published",
  readsPlatformData: true,
  declaredInputs: [],
  dataDependencies: null,
  currentVersion: 1,
  publicAcknowledged: false,
  cacheTtlSeconds: 600,
  cachePurgedAt: null,
  requestCount: 0,
  lastAccessedAt: null,
  createdBy: { id: "user-1", name: "Adam" },
  createdAt: "2026-08-01T00:00:00.000Z",
};

afterEach(() => {
  cleanup();
  issueMutateAsync.mockReset();
  revokeMutateAsync.mockReset();
});

describe("FormulaManagePanel — API keys (feature 074 T029)", () => {
  it("renders active keys with name, prefix, and last-used state", () => {
    render(
      <FormulaManagePanel formula={baseFormula} workspaceId="ws-1" currentUserId="user-1" />,
    );

    expect(screen.getByText("zapier")).toBeInTheDocument();
    expect(screen.getByText(/fmr_ab12/)).toBeInTheDocument();
    expect(screen.getByText("Unnamed key")).toBeInTheDocument();
    expect(screen.getByText(/fmr_cd34/)).toBeInTheDocument();
    expect(screen.getByText(/never used/)).toBeInTheDocument();
  });

  it("issues a named key and shows the one-time secret", async () => {
    issueMutateAsync.mockResolvedValue({
      keyId: "key-3",
      keyPrefix: "fmr_ef56",
      secret: "fmr_ef56_supersecret",
      name: "n8n",
    });

    render(
      <FormulaManagePanel formula={baseFormula} workspaceId="ws-1" currentUserId="user-1" />,
    );

    fireEvent.change(screen.getByPlaceholderText("Key name (optional)"), {
      target: { value: "n8n" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Issue key" }));

    await waitFor(() => expect(issueMutateAsync).toHaveBeenCalledWith({ name: "n8n" }));
    expect(await screen.findByDisplayValue("fmr_ef56_supersecret")).toBeInTheDocument();
  });

  it("revokes a specific key by id", async () => {
    revokeMutateAsync.mockResolvedValue({ keyId: "key-1", revokedAt: "2026-08-20T00:00:00.000Z" });

    render(
      <FormulaManagePanel formula={baseFormula} workspaceId="ws-1" currentUserId="user-1" />,
    );

    const revokeButtons = screen.getAllByRole("button", { name: "Revoke" });
    fireEvent.click(revokeButtons[0]!);

    await waitFor(() =>
      expect(revokeMutateAsync).toHaveBeenCalledWith({ formulaId: "formula-1", keyId: "key-1" }),
    );
  });
});

describe("somebody else's formula", () => {
  afterEach(() => {
    delete refused.edit_formulas;
    delete refused.delete_formulas;
  });

  it("can be read, not changed, published or deleted, and says why", () => {
    refused.edit_formulas = refused.delete_formulas = "Your role allows this only for your own formulas.";
    render(<FormulaManagePanel formula={baseFormula} workspaceId="ws-1" />);
    expect(screen.getByRole("note").textContent).toContain("only for your own formulas");
    expect(screen.queryByRole("button", { name: /Playground|Publish|Delete|Save/ })).toBeNull();
  });
});
