import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../lib/api-client";
import { CommentThread } from "../CommentThread";

vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const WORKFLOW_DOC = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Auto comment from workflow" }] }],
};

beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue([
    {
      id: "c-wf",
      body: WORKFLOW_DOC,
      isEdited: false,
      createdAt: "2026-12-16T10:00:00.000Z",
      author: { id: "u-bot", name: "Workflow", email: "wf@example.test", avatarUrl: null },
    },
  ]);
});

afterEach(cleanup);

describe("workflow rich-text comments", () => {
  it("renders document body text instead of an ellipsis placeholder", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <CommentThread taskId="t1" workspaceId="ws-1" activity={[]} currentUserId="u1" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Auto comment from workflow")).toBeInTheDocument();
    expect(screen.queryByText("...")).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit/i })).toBeNull();
  });
});
