import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WorkflowUsageMeter } from "../WorkflowUsageMeter";

vi.mock("../../../hooks/useWorkflowUsage", () => ({
  useWorkflowUsage: () => ({
    data: {
      rulesOn: 1,
      rulesAllowance: null,
      runsThisMonth: 3,
      runsAllowance: null,
    },
  }),
}));

function renderMeter() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <WorkflowUsageMeter workspaceId="ws-1" />
    </QueryClientProvider>,
  );
}

describe("WorkflowUsageMeter", () => {
  it("shows the count alone when allowance is unlimited", () => {
    renderMeter();
    expect(screen.getByLabelText("Workflow allowance").textContent).toContain("Turned-on rules: 1");
    expect(screen.getByLabelText("Workflow allowance").textContent).not.toContain("Unlimited");
    expect(screen.getByLabelText("Workflow allowance").textContent).not.toContain("/");
  });
});
