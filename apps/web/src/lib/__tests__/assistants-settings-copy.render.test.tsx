// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "acme" }),
}));

vi.mock("../api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: vi.fn(async () => []),
    },
  };
});

import AssistantsSettingsPage from "../../../app/(app)/[workspaceSlug]/settings/assistants/page";

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <AssistantsSettingsPage />
    </QueryClientProvider>,
  );
}

describe("AssistantsSettingsPage workspace scope copy", () => {
  afterEach(() => {
    cleanup();
  });

  it("matches the multi-workspace consent screen instead of claiming a connection only acts inside one workspace", () => {
    renderPage();
    const text = document.body.textContent ?? "";

    expect(text).not.toMatch(/inside one of your workspaces/i);
    expect(text).not.toMatch(/can only act inside that one workspace/i);
    expect(text).not.toMatch(/to connect a second workspace, run the flow again/i);
    expect(text).not.toMatch(/so the assistant can only act inside/i);

    expect(text).toMatch(/workspaces you select/i);
    expect(text).toMatch(/one or more workspaces/i);
  });
});
