// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { AppSummary } from "@axon/shared-types";
import { AppHomeDashboard } from "../AppHomeDashboard";

vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../hooks/useAppBuilder", () => ({
  useAppBuilder: () => ({
    data: {
      components: [
        { id: "c1", kind: "FORM", label: "F1", primitiveId: "form-1" },
        { id: "c2", kind: "PROJECT", label: "P1", primitiveId: "proj-1" },
      ],
    },
  }),
}));
vi.mock("../../../hooks/useAppInstances", () => ({
  useAppInstances: () => ({ data: { items: [] }, isLoading: false }),
  useCreateInstance: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const appFixture: AppSummary = {
  id: "a1",
  workspaceId: "ws1",
  slug: "my-app",
  name: "My App",
  description: null,
  icon: null,
  color: "#7C6FF7",
  createdById: "u1",
  editScope: "CREATOR_ONLY",
  useScope: "MEMBERS",
  primaryActionComponentId: null,
  designVersion: 1,
  templateId: null,
  pinnedSortOrder: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
  deletedById: null,
  createdByName: "Ada",
  componentCount: 2,
  instanceCount: 0,
  canEdit: true,
};

describe("AppHomeDashboard", () => {
  it("renders component links without hook-order crash when multiple components exist", () => {
    render(<AppHomeDashboard workspaceSlug="acme" app={appFixture} />);
    expect(screen.getByText("F1")).toBeInTheDocument();
    expect(screen.getByText("P1")).toBeInTheDocument();
  });
});
